import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  GarminApiError,
  GarminAuthError,
  GarminTokenExpiredError,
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
/** Element-stack cap: real GPX nests a handful deep; this bounds memory. */
const MAX_DEPTH = 1024;
/** How far a close tag searches for its open tag (malformed nesting). */
const MAX_CLOSE_SEARCH = 32;

type GpxToken =
  | { type: "text"; text: string; cdata: boolean }
  | {
      type: "open" | "selfclose" | "close";
      /** Local name, namespace prefix stripped (`gpx:trkpt` -> `trkpt`). */
      local: string;
      /** Only lat/lon are recorded, and only when quoted (XML requires it). */
      attrs: Map<string, string>;
    };

function isNameStart(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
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
      // Declaration / DOCTYPE: skip to ">", restarting at an inner "<"
      // (e.g. an ENTITY inside a DOCTYPE subset) so scanning stays linear.
      let j = i + 2;
      while (j < n && xml[j] !== ">" && xml[j] !== "<") j++;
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
        yield { type: "close", local: name.local, attrs: new Map() };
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
          // First occurrence wins; an over-long value is recorded as empty
          // so it still wins over a later duplicate and fails validation.
          attrs.set(rawAttr, close - j - 1 <= 64 ? xml.slice(j + 1, close) : "");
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
      yield { type: kind, local: name.local, attrs };
    }
    // Over-long tags are discarded, but were scanned quote-aware to their
    // real end above, so their contents cannot be mistaken for tags.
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
 * A coordinate attribute: a plain decimal number within range. Whitespace,
 * hex, `Infinity`, trailing junk and out-of-range values are all rejected —
 * `Number()` alone would accept several of those.
 */
function validCoordinate(value: string | undefined, min: number, max: number): boolean {
  if (!value || /[^0-9eE+\-.]/.test(value)) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max;
}

interface ParsedGpx {
  /** `<trkpt>` elements with a valid lat/lon pair. */
  trackPoints: number;
  /** `<rtept>` elements with a valid lat/lon pair (for the route hint). */
  routePoints: number;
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
  const names: Record<"trk" | "metadata" | "fallback", string | undefined> = {
    trk: undefined,
    metadata: undefined,
    fallback: undefined,
  };
  const stack: Array<{ local: string; seenTrkseg: boolean }> = [];
  let seenContainer = false; // any wpt/rte/trk, for the fallback scope
  let capturing: { slot: keyof typeof names; depth: number; parts: string[] } | null = null;

  for (const token of scanGpx(gpx)) {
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
    if (token.local === "trkpt" || token.local === "rtept") {
      if (
        validCoordinate(token.attrs.get("lat"), -90, 90) &&
        validCoordinate(token.attrs.get("lon"), -180, 180)
      ) {
        if (token.local === "trkpt") trackPoints++;
        else routePoints++;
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
  return { trackPoints, routePoints, name: names.trk ?? names.metadata ?? names.fallback };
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
  const found = Array.isArray(types)
    ? (types as unknown[]).find(
        (t): t is { typeId: number; typeKey: string } =>
          !!t &&
          typeof t === "object" &&
          (t as { typeKey?: unknown }).typeKey === activityType &&
          (t as { isHidden?: unknown }).isHidden !== true &&
          validId((t as { typeId?: unknown }).typeId) !== undefined,
      )
    : undefined;
  if (!found) {
    throw new Error(
      `Garmin's activity-type catalogue has no "${activityType}"; cannot create the course. Nothing was saved.`,
    );
  }
  return validId(found.typeId)!;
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
  return payload;
}

export async function createCourseFromGpx(client: CourseClient, args: CreateCourseArgs) {
  const { name, description } = validateCreateCourse(args);
  const activityType = args.activityType ?? "trail_running";
  const activityTypeId = await resolveActivityTypeId(client, activityType);

  let imported: GarminCourse;
  try {
    imported = await client.importCourseGpx(args.gpx);
  } catch (err) {
    // The import step alone persists nothing, so any failure here —
    // including an auth failure — definitively saved nothing.
    if (isAuthError(err)) throw authErrorWithNothingSaved(err);
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Importing the GPX into Garmin failed (${detail}). ` +
        "Nothing was saved: the import step alone does not persist anything, so retrying is safe.",
    );
  }
  if (!imported || !Array.isArray(imported.geoPoints) || imported.geoPoints.length < 2) {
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

  return {
    courseId: createdId,
    name:
      typeof created.courseName === "string" && created.courseName.trim()
        ? created.courseName
        : name,
    activityType,
    distanceMeter,
    ...(elevationGainMeter !== undefined ? { elevationGainMeter } : {}),
    note:
      "Saved to Garmin Connect as a private course. It is not on the watch yet: " +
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
            text: err.message + (signInContext ? ` ${signInContext}` : ""),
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
        "Save a GPX track as a private course (route) in Garmin Connect, so the user can send it to their watch and follow it with breadcrumb navigation. " +
        "Pass the GPX XML text itself in `gpx` (not a file path), at most 5,000,000 characters, with at least 2 <trkpt> track points with valid lat/lon. " +
        "Route points (<rtept>) do not count toward the track: a GPX with fewer than 2 track points is rejected (convert the route to a track first). " +
        "The course name defaults to the GPX track/metadata <name>; name max 128 characters, description max 512 — all checked before anything is sent. " +
        "activityType defaults to trail_running. " +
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
      plainResult(
        deps,
        async (client) => {
          try {
            await client.deleteCourse(courseId);
          } catch (err) {
            if (isAuthError(err)) {
              const message = `${err.message} Nothing was deleted; safe to retry after sign-in.`;
              throw err instanceof GarminTokenExpiredError
                ? new GarminTokenExpiredError(message)
                : new GarminAuthError(message);
            }
            const detail = err instanceof Error ? err.message : String(err);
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
        },
        "Nothing was deleted; safe to retry after sign-in.",
      ),
  );
}
