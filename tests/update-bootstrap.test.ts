import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs build script, no types
import * as bootstrap from "../scripts/update-bootstrap.mjs";

const template = readFileSync("docs/update-garmin-mcp-app.yml", "utf8");

describe("update workflow template", () => {
  // Cloudflare's Deploy-button copy drops .github/, so the template in
  // docs/ is what deployed copies bootstrap from. The strict identity
  // check only makes sense upstream, where the canonical workflow files
  // live: in a deployed copy .github/ is absent before bootstrap, and
  // after bootstrap it holds the compacted workflow (comments stripped
  // for the prefilled-editor URL), which also never updates in place.
  // Upstream is recognisable by its other workflows, which a copy never
  // receives — bootstrap adds only the update workflow.
  const isUpstream =
    existsSync(".github/workflows/ci.yml") || existsSync(".github/workflows/release-please.yml");

  it.skipIf(!isUpstream)("is identical to the real workflow, so the copy can't drift", () => {
    expect(template).toBe(readFileSync(".github/workflows/update-garmin-mcp-app.yml", "utf8"));
  });

  it("merges wrangler.jsonc with the new release's script, which updates with each release", () => {
    expect(template).toContain('node "$work/new/scripts/merge-wrangler.mjs" wrangler.jsonc "$base"');
  });
});

describe("repoFromRemote", () => {
  it.each([
    ["https://github.com/someone/garmin-mcp-app.git", "someone/garmin-mcp-app"],
    ["https://github.com/someone/my-copy", "someone/my-copy"],
    ["git@github.com:someone/my-copy.git", "someone/my-copy"],
    // Credentials in the remote must never survive into the result.
    ["https://x-access-token:secret@github.com/someone/my-copy.git", "someone/my-copy"],
    ["https://gitlab.com/someone/my-copy.git", null],
    ["", null],
    [null, null],
  ])("%s → %s", (remote, expected) => {
    expect(bootstrap.repoFromRemote(remote)).toBe(expected);
  });
});

describe("prefilledUrl", () => {
  it("builds a GitHub new-file URL that fits and carries the workflow", () => {
    const url = bootstrap.prefilledUrl("someone/my-copy", "main", template);
    expect(url).not.toBeNull();
    expect(url.length).toBeLessThanOrEqual(7500);
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/someone/my-copy/new/main");
    expect(parsed.searchParams.get("filename")).toBe(".github/workflows/update-garmin-mcp-app.yml");
    const value = parsed.searchParams.get("value") ?? "";
    expect(value).toContain("name: Update garmin-mcp-app");
    expect(value).toContain("scripts/merge-wrangler.mjs");
    expect(value).toContain('cron: "23 5 * * *"');
  });

  it("rejects a bad repo and falls back to main for a bad branch", () => {
    expect(bootstrap.prefilledUrl("not a repo", "main", template)).toBeNull();
    expect(bootstrap.prefilledUrl("someone/my-copy", "x?y", template)).toContain("/new/main?");
  });

  it("returns null when the workflow is too long for a URL", () => {
    expect(bootstrap.prefilledUrl("someone/my-copy", "main", template.repeat(4))).toBeNull();
  });
});

describe("bootstrapNotice", () => {
  function copyRoot({ workflow }: { workflow: boolean }) {
    const root = mkdtempSync(join(tmpdir(), "garmin-copy-"));
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs/update-garmin-mcp-app.yml"), template);
    if (workflow) {
      mkdirSync(join(root, ".github/workflows"), { recursive: true });
      writeFileSync(join(root, ".github/workflows/update-garmin-mcp-app.yml"), template);
    }
    return root;
  }

  it("is silent when the workflow is already there", () => {
    expect(bootstrap.bootstrapNotice({ root: copyRoot({ workflow: true }), env: {} })).toBeNull();
  });

  it("prints the prefilled link for a deployed copy", () => {
    const notice = bootstrap.bootstrapNotice({
      root: copyRoot({ workflow: false }),
      env: { GITHUB_REPOSITORY: "someone/my-copy", GITHUB_REF_NAME: "main" },
    });
    expect(notice).toContain("https://github.com/someone/my-copy/new/main?filename=");
    expect(notice).toContain("Commit changes");
  });

  it("degrades to copy-paste instructions when the repo is unknown", () => {
    const notice = bootstrap.bootstrapNotice({
      root: copyRoot({ workflow: false }),
      env: {},
    });
    expect(notice).toContain("docs/update-garmin-mcp-app.yml");
    expect(notice).not.toContain("/new/");
  });
});
