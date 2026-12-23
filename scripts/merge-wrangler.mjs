// Merges wrangler.jsonc when a deployed copy updates to a new release.
//
//   node scripts/merge-wrangler.mjs <yours> <release you had | ""> <new release>
//
// Prints the merged file. The Deploy to Cloudflare button writes the copy's
// Worker name and new resource IDs into wrangler.jsonc, so the copy's file
// differs from every release. First a three-way merge; when that clashes, or
// the release you had can't be found, or the result isn't valid JSONC, the new
// release's file is used with your name and resource IDs carried over, so a
// release change is never dropped. Exits 1, printing nothing, when your file
// can't be read or the carried values don't land.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Keys a binding entry gets from Cloudflare when it creates the resource. */
const RESOURCE_KEYS = ["id", "preview_id", "database_id", "database_name", "bucket_name", "preview_bucket_name"];

/**
 * Walks JSONC text and returns the location of every value: its path and
 * [start, end) span. Throws on anything that isn't JSONC.
 */
export function scan(text) {
  const values = [];
  let i = 0;
  const fail = (what) => {
    throw new SyntaxError(`${what} at offset ${i}`);
  };
  const skip = () => {
    for (;;) {
      if (/\s/.test(text[i] ?? "")) i++;
      else if (text.startsWith("//", i)) i = text.includes("\n", i) ? text.indexOf("\n", i) : text.length;
      else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) fail("unclosed comment");
        i = end + 2;
      } else return;
    }
  };
  const string = () => {
    const start = i++;
    while (text[i] !== '"') {
      if (i >= text.length) fail("unclosed string");
      i += text[i] === "\\" ? 2 : 1;
    }
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = (path) => {
    skip();
    const start = i;
    const entry = { path, start, end: 0 };
    values.push(entry);
    if (text[i] === "{") {
      i++;
      skip();
      while (text[i] !== "}") {
        if (text[i] !== '"') fail("expected a key");
        const key = string();
        skip();
        if (text[i++] !== ":") fail("expected ':'");
        value([...path, key]);
        skip();
        if (text[i] === ",") {
          i++;
          skip();
        } else if (text[i] !== "}") fail("expected ',' or '}'");
      }
      i++;
    } else if (text[i] === "[") {
      i++;
      skip();
      let n = 0;
      while (text[i] !== "]") {
        value([...path, n++]);
        skip();
        if (text[i] === ",") {
          i++;
          skip();
        } else if (text[i] !== "]") fail("expected ',' or ']'");
      }
      i++;
    } else if (text[i] === '"') string();
    else {
      const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
      if (!m) fail("unexpected character");
      i += m[0].length;
    }
    entry.end = i;
    return entry;
  };
  value([]);
  skip();
  if (i !== text.length) fail("trailing text");
  return values;
}

/** The JSONC text as a plain value (comments and trailing commas allowed). */
export function parse(text) {
  const values = scan(text);
  const read = (entry) => {
    const raw = text.slice(entry.start, entry.end);
    if (raw[0] !== "{" && raw[0] !== "[") return JSON.parse(raw);
    const children = values.filter(
      (v) => v.path.length === entry.path.length + 1 && entry.path.every((p, k) => v.path[k] === p) && v.start > entry.start && v.end <= entry.end,
    );
    if (raw[0] === "[") return children.map(read);
    return Object.fromEntries(children.map((c) => [c.path.at(-1), read(c)]));
  };
  return read(values[0]);
}

/**
 * What the copy's deployment owns, at the top level and in each `env`: the
 * Worker name and each binding's resource keys.
 */
export function deploymentValues(config) {
  const carry = [];
  for (const scope of [[], ...Object.keys(config.env ?? {}).map((name) => ["env", name])]) {
    const settings = get(config, scope);
    if (!settings || typeof settings !== "object") continue;
    if (typeof settings.name === "string") carry.push({ scope, key: "name", value: settings.name });
    for (const [section, list] of Object.entries(settings)) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        if (!entry || typeof entry !== "object" || typeof entry.binding !== "string") continue;
        for (const key of RESOURCE_KEYS) {
          if (typeof entry[key] === "string") carry.push({ scope, section, binding: entry.binding, key, value: entry[key] });
        }
      }
    }
  }
  return carry;
}

const get = (config, path) => path.reduce((value, key) => value?.[key], config);

/** Where a deployment value goes in this config; null when it has no such environment or binding. */
function locate(config, { scope, section, binding, key }) {
  const settings = get(config, scope);
  if (!settings || typeof settings !== "object") return null;
  if (!section) return [...scope, key];
  const list = settings[section];
  const index = Array.isArray(list) ? list.findIndex((e) => e?.binding === binding) : -1;
  return index < 0 ? null : [...scope, section, index, key];
}

/** The new release's text with the copy's names and resource IDs written in. */
export function carryOver(release, yours) {
  const target = parse(release);
  const edits = [];
  const values = scan(release);
  const at = (path) => values.find((v) => v.path.length === path.length && v.path.every((p, k) => p === path[k]));
  for (const item of deploymentValues(yours)) {
    const path = locate(target, item);
    if (!path) continue; // the release dropped that environment or binding
    const existing = at(path);
    const literal = JSON.stringify(item.value);
    if (existing) edits.push({ start: existing.start, end: existing.end, text: literal });
    else {
      // Right after the object's last value, before any trailing comma or
      // comment: { "binding": "X", "id": "…" }. An empty object: after its "{".
      const last = values.findLast((v) => v.path.length === path.length && v.path.slice(0, -1).every((p, k) => p === path[k]));
      const insertAt = last ? last.end : at(path.slice(0, -1)).start + 1;
      edits.push({ start: insertAt, end: insertAt, text: `${last ? "," : ""} ${JSON.stringify(path.at(-1))}: ${literal}` });
    }
  }
  let out = release;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** True when every name and resource ID of the copy is in the merged file. */
export function keepsDeployment(merged, yours) {
  let config;
  try {
    config = parse(merged);
  } catch {
    return false;
  }
  return deploymentValues(yours).every((item) => {
    const path = locate(config, item);
    return !path || get(config, path) === item.value;
  });
}

/** { text, how } for the merged file; throws when the copy's file isn't JSONC. */
export function mergeWrangler(oursText, baseText, newText) {
  const yours = parse(oursText);
  if (baseText != null) {
    const merged = threeWay(oursText, baseText, newText);
    if (merged != null && keepsDeployment(merged, yours)) return { text: merged, how: "merged" };
  }
  const text = carryOver(newText, yours);
  if (!keepsDeployment(text, yours)) throw new Error("your name and resource IDs didn't fit the new wrangler.jsonc");
  return { text, how: "release" };
}

/** git merge-file without picking sides; null on a clash. */
function threeWay(ours, base, next) {
  const dir = mkdtempSync(join(tmpdir(), "wrangler-merge-"));
  try {
    const files = ["ours", "base", "new"].map((n, k) => {
      const f = join(dir, `${n}.jsonc`);
      writeFileSync(f, [ours, base, next][k]);
      return f;
    });
    const r = spawnSync("git", ["merge-file", "-p", ...files], { encoding: "utf8" });
    return r.status === 0 ? r.stdout : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [ours, base, next] = process.argv.slice(2);
  try {
    const read = (f) => readFileSync(f, "utf8");
    let baseText = null;
    if (base) {
      try {
        baseText = read(base);
      } catch {
        baseText = null;
      }
    }
    const { text, how } = mergeWrangler(read(ours), baseText, read(next));
    process.stdout.write(text);
    console.error(
      how === "merged"
        ? "wrangler.jsonc: merged the release's changes into yours."
        : "wrangler.jsonc: the release's file, with your Worker name and resource IDs carried over.",
    );
  } catch (error) {
    console.error(`wrangler.jsonc: ${error.message}`);
    process.exit(1);
  }
}
