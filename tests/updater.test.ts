import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no types
import { mergeWrangler, parse } from "../scripts/merge-wrangler.mjs";

// Runs the update workflow's own shell steps (from the template that copies
// bootstrap from) against a fake copy and fake releases served by a stand-in
// curl, the way a copy made by the Deploy to Cloudflare button updates.

const template = readFileSync("docs/update-garmin-mcp-app.yml", "utf8");
// A release's wrangler.jsonc. A fixed stand-in, so these tests don't change
// with the project's own file; "the project's wrangler.jsonc" below checks
// that the merge script handles that one too.
const released = `// garmin-mcp-app as a self-hosted Cloudflare Worker (remote MCP server).
// Deployed copies get resource IDs written into this file.
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "garmin-mcp-app",
  "main": "src/worker/index.ts",
  "compatibility_date": "2026-10-01",
  "compatibility_flags": ["nodejs_compat"],
  "durable_objects": { "bindings": [{ "name": "VAULT", "class_name": "GarminVault" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["GarminVault"] }],
  // The OAuth provider's clients and grants (created on first deploy)
  "kv_namespaces": [{ "binding": "OAUTH_KV" }],
  "observability": { "enabled": false },
  "env": {
    "dev": {
      "name": "garmin-mcp-app-dev",
      "kv_namespaces": [{ "binding": "OAUTH_KV" }],
    },
  },
}
`;
const KV_ID = "0123456789abcdef0123456789abcdef";

/** The `run: |` block of the step with this name. */
function step(name: string): string {
  const lines = template.split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  const run = lines.findIndex((l, k) => k > at && l.trim() === "run: |");
  const indent = lines[run].search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  return body.join("\n");
}

/**
 * What Cloudflare writes into the copy: the name chosen in the form and the new
 * KV id, both at the top level (`env.dev` stays as released).
 */
function deployed(text: string): string {
  return text
    .replace('"name": "garmin-mcp-app"', '"name": "garmin-mcp-app-family"')
    .replace('[{ "binding": "OAUTH_KV" }]', `[{ "binding": "OAUTH_KV", "id": "${KV_ID}" }]`);
}

const haveTools = ["bash", "rsync", "git", "tar"].every((t) => spawnSync("which", [t]).status === 0);

describe.skipIf(!haveTools)("the update workflow in a copy", () => {
  let root: string;
  let copy: string;

  const sh = (cwd: string, command: string, ...args: string[]) => execFileSync(command, args, { cwd, stdio: "pipe" }).toString();

  function release(version: string, wrangler: string) {
    const dir = join(root, "releases", `garmin-mcp-app-garmin-mcp-app-v${version}`);
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "garmin-mcp-app", version }, null, 2) + "\n");
    writeFileSync(join(dir, "wrangler.jsonc"), wrangler);
    writeFileSync(join(dir, "scripts/merge-wrangler.mjs"), readFileSync("scripts/merge-wrangler.mjs"));
    // Like GitHub's archives: every file carries the release commit's time
    const time = new Date(Date.UTC(2027, 0, Number(version.split(".")[2]) + 1));
    for (const f of ["package.json", "wrangler.jsonc", "scripts/merge-wrangler.mjs", "scripts"]) utimesSync(join(dir, f), time, time);
    sh(join(root, "releases"), "tar", "-czf", `v${version}.tgz`, `garmin-mcp-app-garmin-mcp-app-v${version}`);
  }

  function publish(version: string) {
    writeFileSync(join(root, "releases", "main-package.json"), JSON.stringify({ version }) + "\n");
  }

  function makeCopy(wrangler: string) {
    copy = join(root, "copy");
    mkdirSync(join(copy, ".github/workflows"), { recursive: true });
    writeFileSync(join(copy, ".github/workflows/update-garmin-mcp-app.yml"), template);
    writeFileSync(join(copy, "package.json"), JSON.stringify({ name: "garmin-mcp-app", version: "0.2.0" }, null, 2) + "\n");
    writeFileSync(join(copy, "wrangler.jsonc"), wrangler);
    sh(copy, "git", "init", "-q", "-b", "main");
    sh(copy, "git", "add", "-A");
    sh(copy, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "copy");
    sh(root, "git", "init", "-q", "--bare", "remote.git");
    sh(copy, "git", "remote", "add", "origin", join(root, "remote.git"));
    sh(copy, "git", "push", "-q", "-u", "origin", "main");
  }

  /** Both steps, as GitHub Actions runs them. */
  function update() {
    const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, UPSTREAM: "someone/garmin-mcp-app" };
    const output = join(root, "output");
    writeFileSync(output, "");
    const first = spawnSync("bash", ["-e", "-c", step("Find the latest release")], { cwd: copy, env: { ...env, GITHUB_OUTPUT: output }, encoding: "utf8" });
    expect(first.status, first.stderr).toBe(0);
    const out = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((l) => l.split("=")));
    if (out.newer !== "true") return { status: 0, stdout: first.stdout, stderr: "" };
    return spawnSync("bash", ["-e", "-c", step("Copy the release in")], {
      cwd: copy,
      env: { ...env, CURRENT: out.current, LATEST: out.latest },
      encoding: "utf8",
    });
  }

  const config = () => parse(readFileSync(join(copy, "wrangler.jsonc"), "utf8"));
  const pushedVersion = () => JSON.parse(sh(copy, "git", "--git-dir", join(root, "remote.git"), "show", "main:package.json")).version;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "garmin-updater-"));
    mkdirSync(join(root, "bin"));
    mkdirSync(join(root, "releases"));
    // Stands in for curl: the last argument is the URL
    writeFileSync(
      join(root, "bin/curl"),
      `#!/bin/bash
url="\${@: -1}"; dir="${join(root, "releases")}"
case "$url" in
  https://raw.githubusercontent.com/someone/garmin-mcp-app/main/package.json) cat "$dir/main-package.json" ;;
  https://codeload.github.com/someone/garmin-mcp-app/tar.gz/refs/tags/garmin-mcp-app-v*) f="$dir/v\${url##*-v}.tgz"; [ -f "$f" ] && cat "$f" || exit 22 ;;
  *) exit 22 ;;
esac
`,
    );
    chmodSync(join(root, "bin/curl"), 0o755);
    release("0.2.0", released);
  });

  it("applies a release's wrangler.jsonc change and keeps the copy's name and KV id", () => {
    makeCopy(deployed(released));
    release("0.2.1", released.replace('"compatibility_date": "2026-10-01"', '"compatibility_date": "2027-03-01"'));
    publish("0.2.1");

    const result = update();

    expect(result.status, result.stderr).toBe(0);
    expect(config()).toMatchObject({ name: "garmin-mcp-app-family", compatibility_date: "2027-03-01", kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }] });
    expect(pushedVersion()).toBe("0.2.1");
  });

  it("keeps a line a release adds right after the name Cloudflare wrote", () => {
    makeCopy(deployed(released));
    release("0.2.1", released.replace('"name": "garmin-mcp-app",', '"name": "garmin-mcp-app",\n  "workers_dev": true,'));
    publish("0.2.1");

    const result = update();

    expect(result.status, result.stderr).toBe(0);
    expect(config()).toMatchObject({ name: "garmin-mcp-app-family", workers_dev: true, kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }] });
    expect(pushedVersion()).toBe("0.2.1");
  });

  it("keeps a release change on the same line Cloudflare wrote the KV id into", () => {
    makeCopy(deployed(released));
    release("0.2.1", released.replace('[{ "binding": "OAUTH_KV" }]', '[{ "binding": "OAUTH_KV" }, { "binding": "CACHE_KV" }]'));
    publish("0.2.1");

    const result = update();

    expect(result.status, result.stderr).toBe(0);
    expect(config()).toMatchObject({
      name: "garmin-mcp-app-family",
      kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }, { binding: "CACHE_KV" }],
      env: { dev: { name: "garmin-mcp-app-dev" } },
    });
    expect(pushedVersion()).toBe("0.2.1");
  });

  it("keeps release changes when Cloudflare rewrote the copy's file without comments", () => {
    makeCopy(JSON.stringify(parse(deployed(released)), null, 4) + "\n");
    release("0.2.1", released.replace('"observability"', '"upload_source_maps": false,\n  "observability"'));
    publish("0.2.1");

    const result = update();

    expect(result.status, result.stderr).toBe(0);
    expect(config()).toMatchObject({ name: "garmin-mcp-app-family", upload_source_maps: false, kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }] });
  });

  it("keeps release changes when the release the copy had isn't there to merge against", () => {
    makeCopy(deployed(released));
    sh(root, "rm", join(root, "releases/v0.2.0.tgz"));
    release("0.2.1", released.replace('"compatibility_date": "2026-10-01"', '"compatibility_date": "2027-03-01"'));
    publish("0.2.1");

    const result = update();

    expect(result.status, result.stderr).toBe(0);
    expect(config()).toMatchObject({ name: "garmin-mcp-app-family", compatibility_date: "2027-03-01", kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }] });
  });

  it("changes nothing when the copy's wrangler.jsonc can't be read", () => {
    makeCopy("{ this isn't JSONC");
    release("0.2.1", released);
    publish("0.2.1");

    const result = update();

    expect(result.status).not.toBe(0);
    expect(pushedVersion()).toBe("0.2.0");
  });

  it("does nothing when the copy is up to date", () => {
    makeCopy(deployed(released));
    publish("0.2.0");

    const result = update();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Up to date (garmin-mcp-app 0.2.0).");
  });
});

describe("mergeWrangler", () => {
  it("reads comments, trailing commas and // inside strings", () => {
    expect(parse('{ // c\n "a": "x // y", /* z */ "b": [1, 2,], }')).toEqual({ a: "x // y", b: [1, 2] });
  });

  it("refuses a copy file that isn't JSONC", () => {
    expect(() => mergeWrangler("{", released, released)).toThrow();
  });

  it("drops a binding's id only when the release dropped the binding", () => {
    const next = released.replace('"kv_namespaces": [{ "binding": "OAUTH_KV" }],', '"kv_namespaces": [{ "binding": "OTHER_KV" }],');
    const { text } = mergeWrangler(deployed(released), released, next);
    expect(parse(text)).toMatchObject({ name: "garmin-mcp-app-family", kv_namespaces: [{ binding: "OTHER_KV" }] });
    expect(text).not.toContain(KV_ID);
  });

  it.each([
    ["a trailing comma", '[{ "binding": "OAUTH_KV", }]'],
    ["a line comment at the end", '[{\n    "binding": "OAUTH_KV" // clients, grants\n  }]'],
    ["a trailing comma and comments", '[{\n    "binding": "OAUTH_KV", // clients\n    /* grants */\n  }]'],
  ])("writes the id into a release's binding that ends with %s", (_, entry) => {
    const next = released.replace('[{ "binding": "OAUTH_KV" }]', entry);
    const { text, how } = mergeWrangler(deployed(released), null, next);
    expect(how).toBe("release");
    expect(parse(text)).toEqual({ ...parse(next), name: "garmin-mcp-app-family", kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }] });
  });

  describe("with a dev environment that was deployed too", () => {
    const DEV_ID = "fedcba9876543210fedcba9876543210";
    const copy = deployed(released)
      .replace('"name": "garmin-mcp-app-dev"', '"name": "my-dev"')
      .replace('[{ "binding": "OAUTH_KV" }]', `[{ "binding": "OAUTH_KV", "id": "${DEV_ID}" }]`);

    it("keeps each environment's own name and id", () => {
      const next = released.replaceAll('[{ "binding": "OAUTH_KV" }]', '[{ "binding": "CACHE_KV" }, { "binding": "OAUTH_KV" }]');
      const { text, how } = mergeWrangler(copy, released, next);
      expect(how).toBe("release");
      expect(parse(text)).toEqual({
        ...parse(next),
        name: "garmin-mcp-app-family",
        kv_namespaces: [{ binding: "CACHE_KV" }, { binding: "OAUTH_KV", id: KV_ID }],
        env: { dev: { name: "my-dev", kv_namespaces: [{ binding: "CACHE_KV" }, { binding: "OAUTH_KV", id: DEV_ID }] } },
      });
    });

    it("writes the name in when the release's environment has none", () => {
      const next = released.replace('      "name": "garmin-mcp-app-dev",\n', "");
      const { text } = mergeWrangler(copy, null, next);
      expect(parse(text).env.dev).toEqual({ name: "my-dev", kv_namespaces: [{ binding: "OAUTH_KV", id: DEV_ID }] });
    });

    it("writes the name into an environment the release left empty", () => {
      const next = released.replace(/"dev": {[^]*? {4}},/, '"dev": { /* nothing */ },');
      expect(parse(next).env).toEqual({ dev: {} });
      const { text } = mergeWrangler(copy, null, next);
      expect(parse(text).env).toEqual({ dev: { name: "my-dev" } });
    });

    it("lets a release drop the environment", () => {
      const next = released.replace(/ {2}"env": [^]*? {2}},\n(?=})/, "");
      expect(parse(next)).not.toHaveProperty("env");
      const { text } = mergeWrangler(copy, null, next);
      expect(parse(text)).toEqual({ ...parse(next), name: "garmin-mcp-app-family", kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }] });
    });
  });
});

describe("the project's wrangler.jsonc", () => {
  const own = readFileSync("wrangler.jsonc", "utf8");

  it("keeps a copy's name and KV id when a release changes the same lines", () => {
    const copy = deployed(own);
    expect(copy).toContain(KV_ID);
    const next = own.replace('[{ "binding": "OAUTH_KV" }]', '[{ "binding": "OAUTH_KV" }, { "binding": "CACHE_KV" }]');
    const { text } = mergeWrangler(copy, own, next);
    expect(parse(text)).toEqual({
      ...parse(next),
      name: "garmin-mcp-app-family",
      kv_namespaces: [{ binding: "OAUTH_KV", id: KV_ID }, { binding: "CACHE_KV" }],
    });
  });
});
