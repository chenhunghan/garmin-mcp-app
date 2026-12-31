import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  GarminApiError,
  GarminAuthError,
  GarminTokenExpiredError,
  GarminUnconfirmedError,
  type GarminClient,
  type GarminCourse,
} from "garmin-connect";
import { SignInRequiredError, type ServerDeps } from "../deps.js";
import { signedIn } from "./data.js";

/**
 * Course tools (saved routes for watch navigation). Plain text results, no
 * app view: there is no courses view, and the useful output is the course ID
 * plus what the user still has to do in the Garmin Connect app.
 */

const MAX_NAME_LENGTH = 128;
const MAX_DESCRIPTION_LENGTH = 512;
export const MAX_GPX_LENGTH = 5_000_000;
/** Garmin `rulePK` for a private course (1 is public). */
const RULE_PRIVATE = 2;
/**
 * Garmin `sourceTypeId` for a course saved from an imported track: 3 in the
 * course-save template other Garmin clients send (garminconnect-js, whose
 * course round-trip was live-verified by that project; Moje Rute fills the
 * same value). The import record carries it as null, and the save rejects a
 * null sourceTypeId (live-verified here 2026-12-31: 400
 * "'createCourse.arg3.sourceTypeId' must not be null"), so the save payload
 * must supply it. What the enum values mean is Garmin's, unverified here.
 */
const SOURCE_TYPE_IMPORTED_TRACK = 3;

export const COURSE_ACTIVITY_TYPES = [
  "running",
  "trail_running",
  "hiking",
  "walking",
  "cycling",
] as const;
export type CourseActivityType = (typeof COURSE_ACTIVITY_TYPES)[number];

export interface CreateCourseArgs {
  gpx: string;
  name?: string;
  activityType?: CourseActivityType;
  description?: string;
}

/** The slice of GarminClient course creation needs, so tests can fake it. */
export interface CourseClient {
  getActivityTypes(): Promise<unknown>;
  importCourseGpx(gpxText: string): Promise<GarminCourse>;
  createCourse(course: Record<string, unknown>): Promise<GarminCourse>;
  getCourses(): Promise<unknown>;
  deleteCourse(courseId: number): Promise<unknown>;
}

/**
 * GPX scanning is a linear, indexOf-based tag walk — no regex over the
 * document, so adversarial input (megabytes of unclosed tags, comments or
 * CDATA) cannot backtrack. Tags longer than MAX_TAG_LENGTH are scanned
 * quote-aware to their end but discarded, so a huge tag cannot smuggle
 * counted points in through a quoted attribute value either.
 */
const MAX_TAG_LENGTH = 4096;
/** Recorded instead of a lat/lon value over 64 characters (see scanGpx). */
const TOO_LONG_COORDINATE = "\u0000too-long";
/** Element-stack cap: real GPX nests a handful deep; this bounds memory. */
const MAX_DEPTH = 1024;
/** How far a close tag searches for its open tag (malformed nesting). */
const MAX_CLOSE_SEARCH = 32;

type GpxToken =
  | { type: "text"; text: string; cdata: boolean }
  | {
      /** An open/self-closing tag over MAX_TAG_LENGTH, scanned but dropped. */
      type: "discarded";
      local: string;
      /** lat/lon as scanned, so a discarded <trkpt> can still be validated. */
      attrs: Map<string, string>;
      start: number;
      end: number;
    }
  | {
      type: "open" | "selfclose" | "close";
      /** Local name, namespace prefix stripped (`gpx:trkpt` -> `trkpt`). */
      local: string;
      /** Only lat/lon are recorded, and only when quoted (XML requires it). */
      attrs: Map<string, string>;
      /** Span of the raw tag in the source: `start` at `<`, `end` past `>`. */
      start: number;
      end: number;
    };

function isNameStart(c: string): boolean {
  // XML names are Unicode; approximating NameStartChar with "any non-ASCII"
  // keeps a prefixed tag like <ü:trkseg> scanning as the segment it is,
  // instead of silently uncounted text.
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c >= "\u0080";
}

function isNameChar(c: string): boolean {
  return isNameStart(c) || (c >= "0" && c <= "9") || c === "-" || c === ".";
}

function isSpace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/**
 * Parse an XML name at `start` (allowing one namespace prefix). Returns the
 * local name and the index just past it, or null when there is no name.
 */
function parseName(xml: string, start: number): { local: string; end: number } | null {
  let i = start;
  if (i >= xml.length || !isNameStart(xml[i]!)) return null;
  while (i < xml.length && isNameChar(xml[i]!)) i++;
  if (xml[i] === ":") {
    const localStart = i + 1;
    if (localStart >= xml.length || !isNameStart(xml[localStart]!)) return null;
    i = localStart;
    while (i < xml.length && isNameChar(xml[i]!)) i++;
    return { local: xml.slice(localStart, i), end: i };
  }
  return { local: xml.slice(start, i), end: i };
}

/**
 * Walk the document once, yielding text/CDATA and tag tokens. Comments,
 * processing instructions and declarations are skipped (their contents are
 * never tags); CDATA is literal text. An unclosed comment/CDATA/PI consumes
 * the rest of the input in a single search, and a `<` inside a tag (outside
 * quotes) restarts parsing at that `<`, so every character is scanned a
 * bounded number of times.
 */
function* scanGpx(xml: string): Generator<GpxToken> {
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      yield { type: "text", text: xml.slice(i), cdata: false };
      return;
    }
    if (lt > i) {
      yield { type: "text", text: xml.slice(i, lt), cdata: false };
      i = lt;
      continue;
    }
    // At a "<".
    if (xml.startsWith("<!--", i)) {
      const end = xml.indexOf("-->", i + 4);
      if (end === -1) return; // unclosed comment: the rest is comment
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", i)) {
      const end = xml.indexOf("]]>", i + 9);
      if (end === -1) {
        yield { type: "text", text: xml.slice(i + 9), cdata: true };
        return;
      }
      yield { type: "text", text: xml.slice(i + 9, end), cdata: true };
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", i)) {
      const end = xml.indexOf("?>", i + 2);
      if (end === -1) return;
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!", i)) {
      // Declaration / DOCTYPE: skip to ">", quote-aware (a quoted ">" or
      // "<trkpt ...>" inside it is declaration text, never a tag), and
      // restarting at an inner "<" outside quotes (e.g. an ENTITY inside a
      // DOCTYPE subset) so scanning stays linear.
      let j = i + 2;
      let quote: string | null = null;
      while (j < n) {
        const c = xml[j]!;
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === ">" || c === "<") {
          break;
        }
        j++;
      }
      if (j >= n) return;
      i = xml[j] === ">" ? j + 1 : j;
      continue;
    }
    if (xml.startsWith("</", i)) {
      const name = parseName(xml, i + 2);
      if (!name) {
        yield { type: "text", text: "<", cdata: false };
        i++;
        continue;
      }
      let j = name.end;
      while (j < n && isSpace(xml[j]!)) j++;
      if (xml[j] === ">" && j - i <= MAX_TAG_LENGTH) {
        yield { type: "close", local: name.local, attrs: new Map(), start: i, end: j + 1 };
        i = j + 1;
      } else if (j >= n) {
        return;
      } else {
        // Malformed or over-long close tag: not a tag, move past the "<".
        yield { type: "text", text: "<", cdata: false };
        i++;
      }
      continue;
    }
    const name = parseName(xml, i + 1);
    const after = name ? xml[name.end] : undefined;
    if (!name || (after !== undefined && !isSpace(after) && after !== "/" && after !== ">")) {
      yield { type: "text", text: "<", cdata: false };
      i++;
      continue;
    }
    // Open / self-closing tag: parse attributes quote-aware to ">" or "/>".
    const attrs = new Map<string, string>();
    let j = name.end;
    let kind: "open" | "selfclose" | null = null;
    let restart = -1;
    while (j < n) {
      while (j < n && isSpace(xml[j]!)) j++;
      if (j >= n) break;
      const c = xml[j]!;
      if (c === ">") {
        kind = "open";
        j++;
        break;
      }
      if (c === "/" && xml[j + 1] === ">") {
        kind = "selfclose";
        j += 2;
        break;
      }
      if (c === "<") {
        restart = j; // bogus unclosed tag; the inner "<" starts fresh
        break;
      }
      if (c === '"' || c === "'") {
        // Stray quoted string: skip it so a ">" inside cannot end the tag.
        const close = xml.indexOf(c, j + 1);
        if (close === -1) {
          j = n;
          break;
        }
        j = close + 1;
        continue;
      }
      const attr = parseName(xml, j);
      if (!attr) {
        j++; // stray character ("/", "=", ...): skip it, always progressing
        continue;
      }
      // Attribute name boundary is exact: only a raw `lat`/`lon` counts,
      // never `data-lat` or a prefixed name. parseName strips a prefix for
      // elements, so recover the raw name to tell `g:lat` from `lat`.
      const rawAttr = xml.slice(j, attr.end);
      j = attr.end;
      while (j < n && isSpace(xml[j]!)) j++;
      if (xml[j] !== "=") continue; // valueless attribute
      j++;
      while (j < n && isSpace(xml[j]!)) j++;
      const quote = xml[j];
      if (quote === '"' || quote === "'") {
        const close = xml.indexOf(quote, j + 1);
        if (close === -1) {
          j = n;
          break;
        }
        if ((rawAttr === "lat" || rawAttr === "lon") && !attrs.has(rawAttr)) {
          // First occurrence wins; an over-long value is recorded as a
          // sentinel so it still wins over a later duplicate, fails
          // validation, and can be named as too long in the error.
          attrs.set(rawAttr, close - j - 1 <= 64 ? xml.slice(j + 1, close) : TOO_LONG_COORDINATE);
        }
        j = close + 1;
      } else {
        // Unquoted value (not XML): consume it, but do not record it.
        while (j < n && !isSpace(xml[j]!) && xml[j] !== ">" && xml[j] !== "/" && xml[j] !== "<") {
          j++;
        }
      }
    }
    if (restart !== -1) {
      i = restart;
      continue;
    }
    if (kind === null) return; // EOF inside a tag: nothing more to find
    if (j - i <= MAX_TAG_LENGTH) {
      yield { type: kind, local: name.local, attrs, start: i, end: j };
    } else {
      // Over-long tags are discarded, but were scanned quote-aware to their
      // real end above, so their contents cannot be mistaken for tags. The
      // local name still surfaces: a discarded <trkseg> is a segment Garmin
      // would see, and silently uncounting it would truncate the course.
      yield { type: "discarded", local: name.local, attrs, start: i, end: j };
    }
    i = j;
  }
}

/** Length in Unicode code points, so an astral character counts once. */
function codePointLength(s: string): number {
  return [...s].length;
}

/** Collapse internal whitespace runs (newlines/indentation) to one space. */
function normalizeName(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function decodeXmlEntities(s: string): string {
  // Single pass: `&amp;lt;` decodes to `&lt;`, never to `<`.
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (match, entity: string) => {
    switch (entity) {
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "amp":
        return "&";
      default: {
        const codePoint = entity.startsWith("#x")
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
        if (
          !Number.isFinite(codePoint) ||
          codePoint <= 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return match;
        }
        return String.fromCodePoint(codePoint);
      }
    }
  });
}

/**
 * A coordinate attribute: a plain decimal number within range, as GPX
 * (XML Schema decimal) writes it. Whitespace, hex, exponent notation
 * (`1.8e2`), `Infinity`, trailing junk and out-of-range values are all
 * rejected — `Number()` alone would accept several of those.
 */
function validCoordinate(value: string | undefined, min: number, max: number): boolean {
  if (!value || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max;
}

/**
 * The GPX text as it is sent to Garmin: UTF-8 bytes (the import Blob), so
 * an XML declaration naming another encoding is rewritten to UTF-8 —
 * otherwise Garmin's parser would decode the bytes as that encoding and
 * mangle or reject names. Only the declaration at the very start counts;
 * the rest of the document is untouched.
 */
export function normalizeGpxEncoding(gpx: string): string {
  return gpx.replace(
    /^(\uFEFF?<\?xml\s[^?>]{0,200}?encoding\s*=\s*)(["'])[^"']*\2/,
    (_match, prefix: string, quote: string) => `${prefix}${quote}UTF-8${quote}`,
  );
}

interface TrackSegmentSpan {
  /** Whole `<trkseg>…</trkseg>` element (or the self-closing tag). */
  elementStart: number;
  elementEnd: number;
  /** Inner XML between the tags; empty for a self-closing segment. */
  contentStart: number;
  contentEnd: number;
  selfClosing: boolean;
  /** The matching `</trkseg>` was seen (always true when self-closing). */
  closed: boolean;
  track: TrackSpan;
}

interface TrackSpan {
  elementStart: number;
  /** Past the `<trk …>` open tag. */
  openEnd: number;
  /** Past `</trk>`; undefined while the track is still open. */
  elementEnd?: number;
}

/** Namespace declarations (`xmlns`, `xmlns:x`) in a raw open tag. */
function namespaceDeclarations(rawTag: string): Map<string, { attr: string; uri: string }> {
  const declarations = new Map<string, { attr: string; uri: string }>();
  for (const match of rawTag.matchAll(
    /\s(xmlns(?::([^\s=/>]+))?\s*=\s*(?:"([^"]*)"|'([^']*)'))/g,
  )) {
    declarations.set(match[2] ?? "", { attr: match[1]!, uri: match[3] ?? match[4] ?? "" });
  }
  return declarations;
}

/**
 * The GPX with every track segment merged into the first one.
 *
 * Garmin's course import keeps only the first `<trkseg>` and silently drops
 * the rest (live-verified 2026-12-31: a 95-point track in 3 segments saved
 * as its 1,572 m first segment, no warning; the same points in one segment
 * saved as 5,320 m). A paused recording is exactly a multi-segment GPX, so
 * the segments are concatenated — points in document order, each point's
 * raw XML (ele/time children included) untouched — before import, and the
 * caller reports the merge. Segments in later `<trk>` elements merge the
 * same way; those tracks are then removed whole. Everything outside the
 * top-level tracks (metadata, waypoints, routes, extensions) is preserved
 * verbatim, including any `<trk>` nested inside it: only a `<trk>` directly
 * under `<gpx>` (or at the root of a fragment) is a track Garmin imports,
 * and only its direct `<trkseg>` children are segments.
 *
 * A GPX with at most one segment is returned unchanged. A GPX whose
 * segments cannot be merged confidently — unclosed track/segment nesting, a
 * `<trk>`/`<trkseg>` tag too long for the scanner to count, namespace
 * declarations that would not survive the transplant — is rejected instead
 * of sent: sending it would silently truncate or corrupt the course.
 */
export function mergeTrackSegments(gpx: string): {
  gpx: string;
  segments: number;
  /** Top-level tracks the segments came from (for the result note). */
  tracks: number;
} {
  const segments: TrackSegmentSpan[] = [];
  const tracks: TrackSpan[] = [];
  let malformed = false;
  let unscannedSegment = false;
  interface Frame {
    local: string;
    track?: TrackSpan;
    segment?: TrackSegmentSpan;
  }
  const stack: Frame[] = [];
  const cannotMerge = (reason: string): Error =>
    new Error(
      `GPX has ${segments.length} track segment(s), but they cannot be merged safely ` +
        `(${reason}), and Garmin's import would keep only the first segment. Merge the ` +
        "segments into one well-formed <trkseg> and retry. Nothing was sent to Garmin.",
    );

  for (const token of scanGpx(gpx)) {
    if (token.type === "text") continue;
    if (token.type === "discarded") {
      // A track/segment tag too long to scan, in a position Garmin would
      // import from: it may hold points this merge cannot see, so merging
      // (or passing through) could silently drop them.
      const parent = stack[stack.length - 1];
      if (
        (token.local === "trkseg" && parent?.track) ||
        (token.local === "trk" && (!parent || parent.local === "gpx"))
      ) {
        unscannedSegment = true;
      }
      continue;
    }
    if (token.type === "close") {
      // Pop to the matching open tag, bounded like parseGpx. Frames popped
      // above the match were never closed; if one is a track or segment its
      // span is unknown, so merging cannot be done safely.
      let matched = false;
      for (let k = stack.length - 1; k >= 0 && k >= stack.length - MAX_CLOSE_SEARCH; k--) {
        if (stack[k]!.local === token.local) {
          for (let m = stack.length - 1; m > k; m--) {
            if (stack[m]!.track || stack[m]!.segment) malformed = true;
          }
          const frame = stack[k]!;
          if (frame.track) frame.track.elementEnd = token.end;
          if (frame.segment) {
            frame.segment.contentEnd = token.start;
            frame.segment.elementEnd = token.end;
            frame.segment.closed = true;
          }
          stack.length = k;
          matched = true;
          break;
        }
      }
      if (!matched && (token.local === "trk" || token.local === "trkseg")) malformed = true;
      continue;
    }
    // open / selfclose
    const parent = stack[stack.length - 1];
    const frame: Frame = { local: token.local };
    if (token.local === "trk" && (!parent || parent.local === "gpx")) {
      const track: TrackSpan = {
        elementStart: token.start,
        openEnd: token.end,
        ...(token.type === "selfclose" ? { elementEnd: token.end } : {}),
      };
      tracks.push(track);
      frame.track = track;
    } else if (token.local === "trkseg" && parent?.track) {
      const segment: TrackSegmentSpan = {
        elementStart: token.start,
        elementEnd: token.end,
        contentStart: token.end,
        contentEnd: token.end,
        selfClosing: token.type === "selfclose",
        closed: token.type === "selfclose",
        track: parent.track,
      };
      segments.push(segment);
      frame.segment = segment;
    }
    if (token.type === "open") {
      if (stack.length < MAX_DEPTH) {
        stack.push(frame);
      } else if (frame.track || frame.segment) {
        malformed = true;
      }
    }
  }
  if (unscannedSegment) {
    throw cannotMerge("a <trk> or <trkseg> tag is too long to scan");
  }
  if (segments.length <= 1) return { gpx, segments: segments.length, tracks: segments.length };
  if (
    malformed ||
    segments.some((s) => !s.closed) ||
    tracks.some((t) => t.elementEnd === undefined)
  ) {
    throw cannotMerge("unclosed or malformed <trk>/<trkseg> nesting");
  }

  const target = segments[0]!;
  const otherTracks = tracks.filter((t) => t !== target.track);
  // Namespace declarations on the tags being removed would be lost when
  // their points move into the target segment, leaving prefixed points
  // undeclared. Carry them onto the target segment's open tag; a
  // declaration that conflicts with what the target segment already has in
  // scope cannot be carried, so reject instead of emitting invalid XML.
  const targetOpenTag = gpx.slice(target.elementStart, target.contentStart);
  const targetDeclarations = namespaceDeclarations(targetOpenTag);
  const targetContent = gpx.slice(target.contentStart, target.contentEnd);
  const carried = new Map<string, { attr: string; uri: string }>();
  const removedTags = [
    ...segments.slice(1).map((s) => gpx.slice(s.elementStart, s.contentStart)),
    ...otherTracks.map((t) => gpx.slice(t.elementStart, t.openEnd)),
  ];
  for (const rawTag of removedTags) {
    for (const [prefix, declaration] of namespaceDeclarations(rawTag)) {
      const existing = carried.get(prefix);
      if (existing && existing.uri !== declaration.uri) {
        throw cannotMerge("conflicting namespace declarations on the merged segments");
      }
      carried.set(prefix, declaration);
    }
  }
  const carryAttrs: string[] = [];
  for (const [prefix, declaration] of carried) {
    const onTarget = targetDeclarations.get(prefix);
    if (onTarget) {
      if (onTarget.uri !== declaration.uri) {
        throw cannotMerge("conflicting namespace declarations on the merged segments");
      }
      continue;
    }
    if (prefix === "" && targetContent.trim() !== "") {
      // A default-namespace redeclaration carried onto the target segment
      // would also renamespace the target's own points.
      throw cannotMerge("a default-namespace redeclaration on a merged segment");
    }
    if (
      prefix !== "" &&
      (targetContent.includes(`<${prefix}:`) || targetContent.includes(` ${prefix}:`))
    ) {
      // The target's points already use this prefix under an ancestor
      // declaration this scan cannot see; shadowing it could renamespace
      // them.
      throw cannotMerge("conflicting namespace declarations on the merged segments");
    }
    carryAttrs.push(` ${declaration.attr}`);
  }

  const mergedContent = segments.map((s) => gpx.slice(s.contentStart, s.contentEnd)).join("");
  const rawName = /^<([^\s/>]+)/.exec(targetOpenTag)![1]!;
  const newOpenTag = target.selfClosing
    ? `${targetOpenTag.slice(0, -2).trimEnd()}${carryAttrs.join("")}>`
    : `${targetOpenTag.slice(0, -1)}${carryAttrs.join("")}>`;
  // Counted tracks are siblings under <gpx> and segments are siblings
  // within a track, so these spans are disjoint by construction; the check
  // below is a guard, and the result is built in one pass.
  const edits: Array<{ start: number; end: number; replacement: string }> = [
    {
      start: target.elementStart,
      end: target.selfClosing ? target.elementEnd : target.contentEnd,
      replacement: newOpenTag + mergedContent + (target.selfClosing ? `</${rawName}>` : ""),
    },
    ...segments
      .slice(1)
      .filter((s) => s.track === target.track)
      .map((s) => ({ start: s.elementStart, end: s.elementEnd, replacement: "" })),
    ...otherTracks.map((t) => ({ start: t.elementStart, end: t.elementEnd!, replacement: "" })),
  ];
  edits.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) {
      throw cannotMerge("unclosed or malformed <trk>/<trkseg> nesting");
    }
    parts.push(gpx.slice(cursor, edit.start), edit.replacement);
    cursor = edit.end;
  }
  parts.push(gpx.slice(cursor));
  return {
    gpx: parts.join(""),
    segments: segments.length,
    tracks: new Set(segments.map((s) => s.track)).size,
  };
}

interface ParsedGpx {
  /** `<trkpt>` elements with a valid lat/lon pair. */
  trackPoints: number;
  /** `<rtept>` elements with a valid lat/lon pair (for the route hint). */
  routePoints: number;
  /**
   * The first in-context `<trkpt>` whose lat/lon is missing, non-numeric or
   * out of range, with its 1-based position among in-context track points.
   * Garmin rejects the whole course for one such point (live-verified
   * 2026-12-31: lat=91 saved nothing and the 400 carried a raw DTO dump),
   * so validation names it instead of sending the GPX.
   */
  invalidTrackPoint?: { index: number; lat?: string; lon?: string };
  name?: string;
}

/**
 * One pass collecting point counts and the course name. Name precedence:
 * a direct `<name>` in any `<trk>` before that track's `<trkseg>`, then a
 * direct `<name>` in `<metadata>`, then a top-level name before any
 * waypoint/route/track. Nested names (author, extensions, waypoint, ...)
 * are never used, because only a name whose parent is exactly the scope
 * element qualifies.
 */
function parseGpx(gpx: string): ParsedGpx {
  let trackPoints = 0;
  let routePoints = 0;
  let trackPointIndex = 0;
  let invalidTrackPoint: ParsedGpx["invalidTrackPoint"];
  const names: Record<"trk" | "metadata" | "fallback", string | undefined> = {
    trk: undefined,
    metadata: undefined,
    fallback: undefined,
  };
  const stack: Array<{ local: string; seenTrkseg: boolean }> = [];
  let seenContainer = false; // any wpt/rte/trk, for the fallback scope
  let capturing: { slot: keyof typeof names; depth: number; parts: string[] } | null = null;

  for (const token of scanGpx(gpx)) {
    if (token.type === "discarded" && token.local !== "trkpt") continue;
    if (token.type === "text") {
      if (capturing) {
        capturing.parts.push(token.cdata ? token.text : decodeXmlEntities(token.text));
      }
      continue;
    }
    if (token.type === "close") {
      if (capturing && token.local === "name") {
        capturing.depth--;
        if (capturing.depth === 0) {
          const name = normalizeName(capturing.parts.join(""));
          if (name) names[capturing.slot] = name;
          capturing = null;
        }
      }
      // Pop to the matching open tag, searching only a bounded depth so
      // adversarial nesting cannot make close tags quadratic.
      for (let k = stack.length - 1; k >= 0 && k >= stack.length - MAX_CLOSE_SEARCH; k--) {
        if (stack[k]!.local === token.local) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    // open / selfclose
    const parent = stack[stack.length - 1];
    if (token.local === "wpt" || token.local === "rte" || token.local === "trk") {
      seenContainer = true;
    }
    if (token.local === "trkseg" && parent?.local === "trk") {
      parent.seenTrkseg = true;
    }
    // Points count only in their GPX context: a <trkpt> under
    // <trk>/<trkseg>, a <rtept> under <rte>. A stray point element
    // elsewhere (extensions, a waypoint, the top level) is not a track
    // Garmin would import, so counting it would pass validation for a
    // GPX with no usable track.
    const grandparent = stack[stack.length - 2];
    const inContext =
      token.local === "trkpt"
        ? parent?.local === "trkseg" && grandparent?.local === "trk"
        : token.local === "rtept"
          ? parent?.local === "rte"
          : false;
    if (inContext) {
      const lat = token.attrs.get("lat");
      const lon = token.attrs.get("lon");
      const valid = validCoordinate(lat, -90, 90) && validCoordinate(lon, -180, 180);
      if (token.local === "trkpt") {
        trackPointIndex++;
        if (valid) {
          trackPoints++;
        } else if (!invalidTrackPoint) {
          invalidTrackPoint = { index: trackPointIndex, lat, lon };
        }
      } else if (valid) {
        routePoints++;
      }
    }
    if (token.local === "name" && token.type === "open") {
      if (capturing) {
        capturing.depth++;
      } else {
        const slot =
          parent?.local === "trk" && !parent.seenTrkseg && !names.trk
            ? "trk"
            : parent?.local === "metadata" && !names.metadata
              ? "metadata"
              : (!parent || parent.local === "gpx") && !seenContainer && !names.fallback
                ? "fallback"
                : null;
        if (slot) capturing = { slot, depth: 1, parts: [] };
      }
    }
    if (token.type === "open" && stack.length < MAX_DEPTH) {
      stack.push({ local: token.local, seenTrkseg: false });
    }
  }
  return {
    trackPoints,
    routePoints,
    ...(invalidTrackPoint ? { invalidTrackPoint } : {}),
    name: names.trk ?? names.metadata ?? names.fallback,
  };
}

/**
 * The GPX course name: a direct `<name>` in a `<trk>` (before its
 * `<trkseg>`), else the `<metadata>` name, else a top-level name before any
 * waypoint / route / track. Waypoint, route, author and extensions names
 * are never used.
 */
export function gpxName(gpx: string): string | undefined {
  return parseGpx(gpx).name;
}

/**
 * Validate before any Garmin request and resolve the course name and trimmed
 * description. Throws with a message the agent can act on.
 */
export function validateCreateCourse(args: CreateCourseArgs): {
  name: string;
  description?: string;
} {
  if (args.gpx.length > MAX_GPX_LENGTH) {
    throw new Error(
      `GPX is ${args.gpx.length} characters; the limit is ${MAX_GPX_LENGTH} characters. ` +
        "Simplify the track (fewer points) and retry. Nothing was sent to Garmin.",
    );
  }
  const parsed = parseGpx(args.gpx);
  const invalid = parsed.invalidTrackPoint;
  if (invalid) {
    // One bad point makes Garmin reject the whole course with a raw DTO
    // dump in the error; name the point here instead. The raw attribute
    // values are truncated so a huge value cannot bloat the message.
    const show = (value: string | undefined): string => {
      if (value === undefined) return "(missing)";
      if (value === "") return "(empty)";
      if (value === TOO_LONG_COORDINATE) return "(too long)";
      const trimmed = value.length > 24 ? `${value.slice(0, 24)}…` : value;
      // Quote values with whitespace/control characters so the problem
      // (e.g. a leading space) is visible and the message stays one line.
      const needsQuoting = [...trimmed].some((c) => {
        const code = c.charCodeAt(0);
        return code <= 32 || code === 127;
      });
      return needsQuoting ? JSON.stringify(trimmed) : trimmed;
    };
    throw new Error(
      `Track point ${invalid.index} has invalid coordinates ` +
        `(lat=${show(invalid.lat)}, lon=${show(invalid.lon)}); ` +
        "lat must be a number -90..90 and lon a number -180..180. Nothing was sent to Garmin.",
    );
  }
  const points = parsed.trackPoints;
  if (points < 2) {
    const routePoints = parsed.routePoints;
    throw new Error(
      `GPX has ${points} track point(s); a course needs at least 2 <trkpt> points with valid lat/lon attributes.` +
        (routePoints > 0
          ? ` It has ${routePoints} route point(s) (<rtept>) instead: convert the route to a track first.`
          : "") +
        " Nothing was sent to Garmin.",
    );
  }
  const description = args.description?.trim() || undefined;
  if (description !== undefined && codePointLength(description) > MAX_DESCRIPTION_LENGTH) {
    throw new Error(
      `Description is ${codePointLength(description)} characters; Garmin rejects over ${MAX_DESCRIPTION_LENGTH}. Nothing was sent to Garmin.`,
    );
  }
  const name = (args.name ? normalizeName(args.name) : "") || parsed.name;
  if (!name) {
    throw new Error(
      "No course name: pass `name`, or include a <name> in the GPX track or metadata. Nothing was sent to Garmin.",
    );
  }
  if (codePointLength(name) > MAX_NAME_LENGTH) {
    throw new Error(
      `Course name is ${codePointLength(name)} characters; Garmin rejects over ${MAX_NAME_LENGTH}. Pass a shorter \`name\`. Nothing was sent to Garmin.`,
    );
  }
  return { name, ...(description !== undefined ? { description } : {}) };
}

const NOTHING_SAVED_SIGN_IN = "Nothing was saved; safe to retry after sign-in.";

/**
 * Preserve an auth error's class (plainResult keys the sign-in response off
 * it) while attaching the retry context its message would otherwise lose.
 */
function authErrorWithNothingSaved(err: GarminAuthError | GarminTokenExpiredError): Error {
  if (err.message.includes("Nothing was saved")) return err;
  const message = `${err.message} ${NOTHING_SAVED_SIGN_IN}`;
  return err instanceof GarminTokenExpiredError
    ? new GarminTokenExpiredError(message)
    : new GarminAuthError(message);
}

function isAuthError(err: unknown): err is GarminAuthError | GarminTokenExpiredError {
  return err instanceof GarminAuthError || err instanceof GarminTokenExpiredError;
}

/** A positive safe-integer ID, as a number or a decimal string. */
function validId(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Garmin activity-type ID for a typeKey, from Garmin's own catalogue
 * (`getActivityTypes`) rather than a hardcoded table.
 */
export async function resolveActivityTypeId(
  client: Pick<CourseClient, "getActivityTypes">,
  activityType: CourseActivityType,
): Promise<number> {
  return (await resolveActivityType(client, activityType)).id;
}

/**
 * As resolveActivityTypeId, plus the catalogue's ID-to-typeKey map, so the
 * save response's activity type can be reported and checked against what
 * was requested.
 */
async function resolveActivityType(
  client: Pick<CourseClient, "getActivityTypes">,
  activityType: CourseActivityType,
): Promise<{ id: number; typeKeyById: Map<number, string> }> {
  let types: unknown;
  try {
    types = await client.getActivityTypes();
  } catch (err) {
    if (isAuthError(err)) throw authErrorWithNothingSaved(err);
    throw new Error(
      `Looking up Garmin's activity-type catalogue failed before import, nothing saved ` +
        `(${err instanceof Error ? err.message : String(err)}).`,
    );
  }
  const typeKeyById = new Map<number, string>();
  let found: number | undefined;
  if (Array.isArray(types)) {
    for (const t of types as unknown[]) {
      if (!t || typeof t !== "object") continue;
      const { typeId, typeKey, isHidden } = t as {
        typeId?: unknown;
        typeKey?: unknown;
        isHidden?: unknown;
      };
      const id = validId(typeId);
      if (id === undefined || typeof typeKey !== "string" || !typeKey) continue;
      if (!typeKeyById.has(id)) typeKeyById.set(id, typeKey);
      if (found === undefined && typeKey === activityType && isHidden !== true) found = id;
    }
  }
  if (found === undefined) {
    throw new Error(
      `Garmin's activity-type catalogue has no "${activityType}"; cannot create the course. Nothing was saved.`,
    );
  }
  return { id: found, typeKeyById };
}

/** A geo point Garmin can use: numeric latitude/longitude within range. */
function isGeoPoint(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { latitude, longitude } = value as { latitude?: unknown; longitude?: unknown };
  return (
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/**
 * The save payload: the parsed import record with name, activity type and
 * privacy overlaid — the same record Garmin's web editor posts back on save,
 * so fields Garmin computed (geoPoints, distance, elevation) pass through.
 * Conflicting keys the import record may carry under other names are dropped
 * so they cannot override the overlay; owner/profile IDs stay, as the save
 * may require them. The deleted-key list is best-effort — Garmin could carry
 * privacy under a name not listed here — so privacy ultimately rests on the
 * `rulePK` overlay below, the field the save itself honours. Description is set only when given (trimmed, non-empty):
 * an imported description is removed rather than saved as surprise text.
 *
 * The import record leaves `sourceTypeId` and `startPoint` null, and the
 * save rejects both as null (live-verified 2026-12-31), so both are
 * overlaid unconditionally with the values other Garmin clients' save
 * template sends: `sourceTypeId` 3 and `startPoint` the first geo point
 * (cloned). `coordinateSystem` is likewise overlaid as WGS84, the template
 * value and the system GPX coordinates are in. Overlaying rather than
 * keeping an imported value means an import record that one day populates
 * these with different semantics cannot send unverified values to the save.
 * Throws when the first geo point is unusable, since no startPoint could
 * be built from it.
 */
export function buildCoursePayload(
  imported: GarminCourse,
  name: string,
  activityTypeId: number,
  description?: string,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...imported };
  delete payload.activityType;
  delete payload.name;
  delete payload.privacy;
  delete payload.allowedPrivacyList;
  delete payload.privacyType;
  delete payload.privacyRule;
  const trimmed = description?.trim();
  if (trimmed) {
    payload.description = trimmed;
  } else {
    delete payload.description;
  }
  // Shallow-clone the point arrays so mutating the payload cannot mutate
  // the import record (and vice versa).
  if (Array.isArray(payload.geoPoints)) payload.geoPoints = [...payload.geoPoints];
  if (Array.isArray(payload.coursePoints)) payload.coursePoints = [...payload.coursePoints];
  payload.courseId = null;
  payload.courseName = name;
  payload.activityTypePk = activityTypeId;
  payload.rulePK = RULE_PRIVATE;
  const first = Array.isArray(payload.geoPoints) ? payload.geoPoints[0] : undefined;
  if (!isGeoPoint(first)) {
    throw new Error("Garmin could not parse the GPX into a course track. Nothing was saved.");
  }
  payload.sourceTypeId = SOURCE_TYPE_IMPORTED_TRACK;
  // Clone, so mutating the payload's startPoint cannot mutate geoPoints.
  payload.startPoint = { ...first };
  payload.coordinateSystem = "WGS84";
  return payload;
}

/**
 * What Garmin's save response says about privacy and activity type, checked
 * against what was requested (`rulePK` private, the resolved activity-type
 * ID). The field names are Garmin's web client's, unverified against a live
 * save: if Garmin ignores them, the course could be public or the wrong
 * type while the request looked right, so a mismatch is reported loudly
 * and an absent field is "not confirmed", never asserted as requested.
 */
function verifyCreatedCourse(
  created: GarminCourse,
  activityType: CourseActivityType,
  activityTypeId: number,
  typeKeyById: Map<number, string>,
): {
  privacy: string;
  reportedActivityType: string | number | null;
  warnings: string[];
  unconfirmed: string[];
} {
  const warnings: string[] = [];
  const unconfirmed: string[] = [];

  // Privacy: rulePK is the field the save sends; privacyRule, privacy and
  // privacyType are the names other Garmin records carry it under.
  let privacy: string | undefined;
  const privacyRule =
    created.privacyRule &&
    typeof created.privacyRule === "object" &&
    !Array.isArray(created.privacyRule)
      ? (created.privacyRule as { typeId?: unknown; typeKey?: unknown })
      : undefined;
  const rulePk = validId(created.rulePK) ?? validId(privacyRule?.typeId);
  const privacyRuleKey =
    typeof privacyRule?.typeKey === "string" && privacyRule.typeKey.trim()
      ? privacyRule.typeKey.trim().toLowerCase()
      : undefined;
  if (privacyRuleKey !== undefined) {
    privacy =
      privacyRuleKey !== "private"
        ? privacyRuleKey
        : rulePk === undefined || rulePk === RULE_PRIVATE
          ? "private"
          : `not private (rulePK ${rulePk})`;
  } else if (rulePk !== undefined) {
    privacy = rulePk === RULE_PRIVATE ? "private" : `not private (rulePK ${rulePk})`;
  } else {
    for (const key of ["privacy", "privacyType"] as const) {
      const value = created[key];
      if (typeof value === "string" && value.trim()) {
        privacy = value.trim().toLowerCase();
        break;
      }
    }
  }
  if (privacy === undefined) {
    privacy = "not-confirmed";
    unconfirmed.push("private");
  } else if (privacy !== "private") {
    warnings.push(
      `WARNING: Garmin reports this course as ${privacy}, not private, although private was ` +
        "requested. Tell the user at once: the route (which may start at home) may be visible " +
        "to others until they set it to private in the Garmin Connect app or delete it.",
    );
  }

  // Activity type: activityTypePk, or an embedded activityType key/ID.
  const reportedPk =
    validId(created.activityTypePk) ??
    (created.activityType && typeof created.activityType === "object"
      ? validId((created.activityType as { typeId?: unknown }).typeId)
      : validId(created.activityType));
  const embeddedKey =
    typeof created.activityType === "string" && created.activityType.trim()
      ? created.activityType.trim()
      : created.activityType && typeof created.activityType === "object"
        ? typeof (created.activityType as { typeKey?: unknown }).typeKey === "string" &&
          ((created.activityType as { typeKey: string }).typeKey as string).trim()
          ? ((created.activityType as { typeKey: string }).typeKey as string).trim()
          : undefined
        : undefined;
  const reportedActivityType: string | number | null =
    embeddedKey ?? (reportedPk !== undefined ? (typeKeyById.get(reportedPk) ?? reportedPk) : null);
  if (reportedActivityType === null) {
    unconfirmed.push(activityType);
  } else if (
    (embeddedKey !== undefined && embeddedKey !== activityType) ||
    (reportedPk !== undefined && reportedPk !== activityTypeId)
  ) {
    warnings.push(
      `WARNING: Garmin reports this course's activity type as ${reportedActivityType}, not ` +
        `${activityType} as requested. Tell the user; they can change it in the Garmin ` +
        "Connect app or delete the course and retry.",
    );
  }

  return { privacy, reportedActivityType, warnings, unconfirmed };
}

export async function createCourseFromGpx(client: CourseClient, args: CreateCourseArgs) {
  const { name, description } = validateCreateCourse(args);
  const activityType = args.activityType ?? "trail_running";
  // Before any Garmin request: a malformed multi-segment GPX is rejected
  // here, and a well-formed one is merged so import cannot truncate it.
  const merged = mergeTrackSegments(normalizeGpxEncoding(args.gpx));
  const { id: activityTypeId, typeKeyById } = await resolveActivityType(client, activityType);

  let imported: GarminCourse;
  try {
    imported = await client.importCourseGpx(merged.gpx);
  } catch (err) {
    // The import step alone persists nothing, so any failure here —
    // including an auth failure — definitively saved nothing.
    if (isAuthError(err)) throw authErrorWithNothingSaved(err);
    // connectapi calls a 5xx/lost answer to a change "Garmin didn't
    // confirm this change (...)"; for the import step that phrasing would
    // contradict the nothing-saved fact below, so keep only its reason.
    const detail =
      err instanceof GarminUnconfirmedError
        ? err.message.replace(/^Garmin didn't confirm this change \((.*)\)\.$/s, "$1")
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(
      `Importing the GPX into Garmin failed (${detail}). ` +
        "Nothing was saved: the import step alone does not persist anything, so retrying is safe.",
    );
  }
  if (
    !imported ||
    !Array.isArray(imported.geoPoints) ||
    imported.geoPoints.length < 2 ||
    // The save needs the first point as startPoint; without a usable one
    // Garmin would reject the save, so fail here with the clearer message.
    !isGeoPoint(imported.geoPoints[0])
  ) {
    throw new Error("Garmin could not parse the GPX into a course track. Nothing was saved.");
  }

  let created: GarminCourse;
  try {
    created = await client.createCourse(
      buildCoursePayload(imported, name, activityTypeId, description),
    );
  } catch (err) {
    // An auth rejection means the save was not processed (connectapi only
    // surfaces it after a refresh retry is also rejected), so it is
    // definitive — but preserve the class for the sign-in handling.
    if (isAuthError(err)) throw authErrorWithNothingSaved(err);
    const detail = err instanceof Error ? err.message : String(err);
    // Only a definitive 4xx rejection proves Garmin did not save. Timeout
    // (408), too-early (425), rate limiting (429), network failures, 5xx
    // and anything unknown may have saved before failing, so claiming
    // "nothing saved" could cause a duplicate.
    const definitiveRejection =
      err instanceof GarminApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      ![408, 425, 429].includes(err.status);
    if (definitiveRejection) {
      throw new Error(
        `Garmin parsed the GPX but saving the course failed (${detail}). ` +
          "Nothing was saved: the import step alone does not persist anything, so retrying is safe.",
      );
    }
    throw new Error(
      `Garmin parsed the GPX but saving the course failed (${detail}). ` +
        "The outcome is unknown: the course may already have been saved. " +
        "Check list-courses before retrying to avoid creating a duplicate.",
    );
  }

  const createdId =
    created && typeof created === "object" && !Array.isArray(created)
      ? validId(created.courseId)
      : undefined;
  if (createdId === undefined) {
    throw new Error(
      "Garmin's save response did not include a valid courseId, so the outcome is unknown: " +
        "the course may already have been saved. Check list-courses before retrying to avoid creating a duplicate.",
    );
  }

  const distanceMeter =
    nonNegative(created.distanceMeter) ?? nonNegative(imported.distanceMeter) ?? null;
  const elevationGainMeter =
    typeof created.elevationGainMeter === "number" && Number.isFinite(created.elevationGainMeter)
      ? created.elevationGainMeter
      : typeof imported.elevationGainMeter === "number" &&
          Number.isFinite(imported.elevationGainMeter)
        ? imported.elevationGainMeter
        : undefined;

  const { privacy, reportedActivityType, warnings, unconfirmed } = verifyCreatedCourse(
    created,
    activityType,
    activityTypeId,
    typeKeyById,
  );
  const confirmation =
    warnings.length === 0 && unconfirmed.length === 0
      ? `Garmin confirmed it as a private ${activityType} course. `
      : unconfirmed.length > 0
        ? `Private and ${activityType} were requested, but Garmin's response did not confirm ` +
          `${unconfirmed.join(" or ")}: tell the user to check the course in the Garmin ` +
          "Connect app (and set it to private if it is not) before sharing it. "
        : "";

  return {
    courseId: createdId,
    name:
      typeof created.courseName === "string" && created.courseName.trim()
        ? created.courseName
        : name,
    // What Garmin reported, not what was requested; null when its response
    // carried no activity type. requestedActivityType is what was asked for.
    activityType: reportedActivityType,
    requestedActivityType: activityType,
    // "private" only when Garmin's response confirms it; otherwise the
    // reported value, or "not-confirmed".
    privacy,
    distanceMeter,
    ...(elevationGainMeter !== undefined ? { elevationGainMeter } : {}),
    note:
      `Saved to Garmin Connect. ${confirmation}${warnings.join(" ")}${warnings.length ? " " : ""}` +
      (merged.segments > 1
        ? `The GPX had ${
            merged.tracks > 1
              ? `${merged.tracks} tracks` +
                (merged.segments > merged.tracks ? ` (${merged.segments} segments)` : "")
              : `${merged.segments} track segments`
          }, merged into one track before import so Garmin would not drop the later segments. `
        : "") +
      "It is not on the watch yet: " +
      "the user sends it from the Garmin Connect app (Training & Planning > Courses > " +
      "this course > Send to Device), then syncs the watch.",
  };
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** One saved course, trimmed to what an agent needs to pick or report it. */
export function shapeCourse(raw: unknown, typeKeyById?: Map<number, string>) {
  const c =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const embedded = c.activityType;
  const embeddedKey =
    typeof embedded === "string" && embedded.trim()
      ? embedded
      : embedded && typeof embedded === "object" && !Array.isArray(embedded)
        ? typeof (embedded as { typeKey?: unknown }).typeKey === "string" &&
          ((embedded as { typeKey: string }).typeKey as string).trim()
          ? ((embedded as { typeKey: string }).typeKey as string)
          : undefined
        : undefined;
  const pk = validId(c.activityTypePk);
  const activityType: string | number | null =
    embeddedKey ?? (pk !== undefined ? (typeKeyById?.get(pk) ?? pk) : (validId(embedded) ?? null));
  let createdDate: string | number | null = null;
  for (const key of ["createDate", "createdDate", "createdDateFormatted", "creationDate"]) {
    const value = c[key];
    if ((typeof value === "string" && value.trim()) || numeric(value) !== undefined) {
      createdDate = value as string | number;
      break;
    }
  }
  return {
    courseId: validId(c.courseId) ?? null,
    name: typeof c.courseName === "string" && c.courseName.trim() ? c.courseName.trim() : null,
    distanceMeter: nonNegative(c.distanceMeter) ?? nonNegative(c.distanceInMeters) ?? null,
    activityType,
    createdDate,
  };
}

export async function listCourses(client: CourseClient) {
  const [raw, types] = await Promise.allSettled([client.getCourses(), client.getActivityTypes()]);
  if (raw.status === "rejected") throw raw.reason;
  const typeKeyById = new Map<number, string>();
  if (types.status === "fulfilled" && Array.isArray(types.value)) {
    for (const t of types.value as unknown[]) {
      if (!t || typeof t !== "object") continue;
      const { typeId, typeKey } = t as { typeId?: unknown; typeKey?: unknown };
      const id = validId(typeId);
      if (id !== undefined && typeof typeKey === "string" && typeKey) {
        typeKeyById.set(id, typeKey);
      }
    }
  }
  const envelope: unknown = raw.value;
  let courses: unknown[];
  if (Array.isArray(envelope)) {
    courses = envelope;
  } else if (
    envelope &&
    typeof envelope === "object" &&
    Array.isArray((envelope as { coursesForUser?: unknown }).coursesForUser)
  ) {
    courses = (envelope as { coursesForUser: unknown[] }).coursesForUser;
  } else {
    throw new Error(
      "Garmin returned an unexpected courses response shape (expected an array or " +
        "{ coursesForUser: [...] }); cannot list courses.",
    );
  }
  // A non-object entry means the shape is not what we think it is; fail
  // loudly instead of silently dropping a course the user may act on.
  if (courses.some((c) => !c || typeof c !== "object" || Array.isArray(c))) {
    throw new Error(
      "Garmin returned an unexpected courses response shape (a course entry was not an " +
        "object); cannot list courses.",
    );
  }
  return courses.map((c) => shapeCourse(c, typeKeyById));
}

const NOTHING_DELETED_SIGN_IN = "Nothing was deleted; safe to retry after sign-in.";

/**
 * Delete one saved course, wording each failure by what it proves:
 * an auth rejection and a definitive 4xx prove nothing was deleted; a 404
 * proves Garmin has no such course now (it may have been deleted by this
 * very call — on Workers, fetch retries a DELETE whose connection broke,
 * and the retry meets the already-deleted course); anything else (5xx,
 * 408/425/429, network, unconfirmed) leaves the outcome unknown.
 */
export async function deleteCourse(client: CourseClient, courseId: number) {
  try {
    await client.deleteCourse(courseId);
  } catch (err) {
    if (isAuthError(err)) {
      // Preserve the class for the sign-in handling, context attached once.
      if (err.message.includes("Nothing was deleted")) throw err;
      const message = `${err.message} ${NOTHING_DELETED_SIGN_IN}`;
      throw err instanceof GarminTokenExpiredError
        ? new GarminTokenExpiredError(message)
        : new GarminAuthError(message);
    }
    const detail = err instanceof Error ? err.message : String(err);
    if (err instanceof GarminApiError && err.status === 404) {
      throw new Error(
        `${detail.trim()}. Garmin has no course with this ID: already deleted, or ID wrong — ` +
          "check list-courses.",
      );
    }
    const definitiveRejection =
      err instanceof GarminApiError &&
      err.status >= 400 &&
      err.status < 500 &&
      ![408, 425, 429].includes(err.status);
    if (definitiveRejection) {
      throw new Error(`Deleting the course failed (${detail}). Nothing was deleted.`);
    }
    throw new Error(
      `Deleting the course failed (${detail}). The outcome is unknown: ` +
        "the course may already have been deleted. Check list-courses before retrying.",
    );
  }
  return { deleted: true, courseId };
}

/** Same auth handling as the insight tools: no UI, so point at sign-in. */
async function plainResult(
  deps: ServerDeps,
  fn: (client: GarminClient) => Promise<unknown>,
  signInContext?: string,
) {
  try {
    // signedIn resumes from saved tokens on every call and pins the work to
    // one account; auth failures come back as SignInRequiredError.
    const data = await signedIn(deps, fn);
    return { content: [{ type: "text" as const, text: JSON.stringify(data ?? null) }] };
  } catch (err) {
    if (err instanceof SignInRequiredError) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            // signedIn replaces the auth error with the sign-in answer, so
            // the context is attached here — exactly once, even if the
            // sign-in answer somehow already carries it.
            text:
              err.message +
              (signInContext && !err.message.includes(signInContext) ? ` ${signInContext}` : ""),
          },
        ],
      };
    }
    return {
      isError: true,
      content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
    };
  }
}

export const createCourseInputSchema = z.object({
  gpx: z
    .string()
    .max(MAX_GPX_LENGTH, `GPX is too large; the limit is ${MAX_GPX_LENGTH} characters`)
    .describe(
      `GPX XML text with at least 2 <trkpt> track points (max ${MAX_GPX_LENGTH} characters)`,
    ),
  // No tight zod .max on name/description: lengths are checked after trimming
  // in validateCreateCourse, so padding alone must not reject them here. The
  // generous raw cap only bounds the cost of measuring huge strings.
  name: z
    .string()
    .max(8192)
    .optional()
    .describe("Course name (max 128 characters); defaults to the GPX track/metadata <name>"),
  activityType: z
    .enum(COURSE_ACTIVITY_TYPES)
    .optional()
    .describe("Course activity type (default trail_running)"),
  description: z
    .string()
    .max(8192)
    .optional()
    .describe("Optional description shown on the course page (max 512 characters)"),
});

export const deleteCourseInputSchema = z.object({
  // A positive safe integer, or its decimal string form. No coercion:
  // true, [42], "0x2A", "1e3" and "42.0" must not become a course ID.
  courseId: z
    .union([
      z
        .number()
        .int()
        .positive()
        .refine((n) => Number.isSafeInteger(n), "courseId must be a safe integer"),
      z
        .string()
        .regex(/^\d+$/, "courseId must be a positive integer")
        .transform((s) => Number(s))
        .refine(
          (n) => Number.isSafeInteger(n) && n > 0,
          "courseId must be a positive safe integer",
        ),
    ])
    .describe("Garmin course ID (from list-courses)"),
});

export function registerCourseTools(server: McpServer, deps: ServerDeps) {
  server.registerTool(
    "create-course-from-gpx",
    {
      title: "Create Course from GPX",
      description:
        "Save a GPX track as a course (route) in Garmin Connect, requesting private visibility, so the user can send it to their watch and follow it with breadcrumb navigation. " +
        "Pass the GPX XML text itself in `gpx` (not a file path), at most 5,000,000 characters, with at least 2 <trkpt> track points (under <trk>/<trkseg>) with valid lat/lon. " +
        "Route points (<rtept>) do not count toward the track: a GPX with fewer than 2 track points is rejected (convert the route to a track first). " +
        "A GPX whose track points span several <trkseg> segments or tracks (a paused recording) is merged into a single track before import (later tracks are removed), because Garmin's import keeps only the first segment; the result note says when this happened. " +
        "The course name defaults to the GPX track/metadata <name>; name max 128 characters, description max 512 — all checked before anything is sent. " +
        "activityType defaults to trail_running. " +
        'The result reports what Garmin confirmed: `privacy` is "private" only when Garmin\'s response confirms it, and `activityType` is the type Garmin reported (null when it reported none), with `requestedActivityType` for what was asked. ' +
        "If the note warns the course is not private or the type differs, or says private/type were not confirmed, tell the user at once and have them check the course in the Garmin Connect app. " +
        "This only saves the course to the account: it is not on the watch until the user sends it from the Garmin Connect app (Training & Planning > Courses > this course > Send to Device) and syncs, so tell them that step. " +
        "Check list-courses first if the same route may already be saved, to avoid duplicates.",
      inputSchema: createCourseInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (args) =>
      plainResult(deps, (client) => createCourseFromGpx(client, args), NOTHING_SAVED_SIGN_IN),
  );

  server.registerTool(
    "list-courses",
    {
      title: "List Courses",
      description:
        "List the user's saved Garmin Connect courses (routes): courseId, name, distance in meters, activity type, and created date. " +
        "Any of these fields can be null when Garmin does not provide a usable value. " +
        "activityType is usually a type key like trail_running, but can be a numeric Garmin activity-type ID when it cannot be resolved. " +
        "Whether Garmin's list is complete (no pagination) is unverified, so a course missing here may still exist in Garmin Connect; do not treat absence as proof it was deleted or never saved. " +
        "Use it to find a course by name, check whether a route is already saved before creating it again, or get the courseId delete-course needs.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    () => plainResult(deps, (client) => listCourses(client)),
  );

  server.registerTool(
    "delete-course",
    {
      title: "Delete Course",
      description:
        "Permanently delete a saved course from Garmin Connect by courseId (from list-courses). " +
        "This is irreversible — there is no undo — so confirm with the user before calling it. " +
        "Deleting here does not remove a copy already sent to the watch; that is deleted on the watch itself.",
      inputSchema: deleteCourseInputSchema,
      annotations: { destructiveHint: true },
    },
    ({ courseId }) =>
      plainResult(deps, (client) => deleteCourse(client, courseId), NOTHING_DELETED_SIGN_IN),
  );
}
