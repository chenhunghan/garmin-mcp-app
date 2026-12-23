/** The one frame of every page, src/html.ts, and what it lets a page run. */
import { expect, it } from "vitest";
import { copyScript, page, sha256Base64 } from "../src/html.ts";

const FORM = `<form method="post"><button>Next</button></form>`;

it("allows exactly the scripts a page has, by their hashes, and none on a page without a form", async () => {
  const copy = await copyScript();
  for (const [body, script, count] of [
    ["<p>Hello</p>", undefined, 0],
    [FORM, undefined, 1],
    ["", copy, 1],
    [FORM, copy, 2],
  ] as const) {
    const res = page({ title: "Title", body, ...(script && { script }) });
    const scripts = [...(await res.text()).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
      ([, source]) => source!,
    );
    expect(scripts).toHaveLength(count);
    const hashes = await Promise.all(scripts.map(async (s) => `'sha256-${await sha256Base64(s)}'`));
    // When this fails after a change to BUSY_SCRIPT, try the change in a browser: no test here runs it. Its new hash is the one that's expected
    expect(res.headers.get("Content-Security-Policy")).toBe(
      [
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        ...(count ? [`script-src ${hashes.join(" ")}`] : []),
      ].join("; "),
    );
  }
});
