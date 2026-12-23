/** The built command (dist/index.js), started over stdio as an assistant does. */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeGarmin } from "../support/garmin.ts";
import { COMMAND, Computer } from "../support/local.ts";
import { callTool, linkIn, signInOnPage } from "../support/sign-in.ts";
import { toolArgs } from "../support/tool-args.ts";

const garmin = new FakeGarmin();
const computer = new Computer(garmin.answer);
const RUNNER = { email: "runner@example.com", password: "a-secret-password" };
const node = execFileSync(COMMAND.command, ["--version"], { encoding: "utf-8" }).trim();

beforeAll(() => computer.start());
afterAll(() => computer.stop());

describe(`npx garmin-mcp-app on Node.js ${node}`, () => {
  let first: Client;
  let second: Client;
  beforeAll(async () => {
    first = await computer.assistant("first");
    second = await computer.assistant("second");
  });

  it("signs in on the linked page, for every assistant on the computer", async () => {
    const asked = await callTool(first, "get-devices");
    expect(asked.isError).toBe(true);
    const page = await signInOnPage(
      linkIn(asked),
      { ...RUNNER, email: "mfa@example.com" },
      { code: "123456" },
    );
    expect(page).toContain("Done. Go back to your chat.");
    for (const assistant of [first, second]) {
      expect((await callTool(assistant, "get-devices")).isError).toBeFalsy();
    }
  });

  it("lists the tools, and every recorded one answers", async () => {
    const { tools } = await first.listTools();
    expect(tools.length).toBeGreaterThan(60);
    for (const [name, args] of Object.entries(toolArgs)) {
      const { isError, content } = await callTool(first, name, args);
      expect(isError, `${name}: ${content[0]?.text}`).toBeFalsy();
    }
  });

  it("gives the app as it was built", async () => {
    const { contents } = await first.readResource({ uri: "ui://garmin-mcp-app/app.html" });
    expect((contents[0] as { text: string }).text).toBe(readFileSync("dist/app.html", "utf-8"));
  });

  it("an expired token is renewed once, and every assistant uses the new one", async () => {
    const file = join(computer.tokens, "oauth2_token.json");
    const token = JSON.parse(readFileSync(file, "utf-8")) as { expires_at: number };
    writeFileSync(file, JSON.stringify({ ...token, expires_at: 1 }));
    const renewals = () => garmin.calls.filter((c) => c.includes("oauth/exchange")).length;
    const before = renewals();
    // Started now: it knows only the expired token
    const third = await computer.assistant("third");
    expect((await callTool(third, "get-devices")).isError).toBeFalsy();
    expect((await callTool(second, "get-devices")).isError).toBeFalsy();
    expect(renewals() - before).toBe(1);
  });

  it("signing out in one assistant signs out the others", async () => {
    await callTool(second, "garmin-logout");
    expect((await callTool(first, "get-devices")).content[0]!.text).toContain("Not signed in");
    expect(readdirSync(computer.tokens)).toEqual([]);
  });

  it("keeps only the sign-in, readable for its user alone", async () => {
    await signInOnPage(linkIn(await callTool(first, "get-devices")), RUNNER);
    expect(readdirSync(computer.tokens).toSorted()).toEqual([
      "oauth1_token.json",
      "oauth2_token.json",
    ]);
    if (process.platform !== "win32") {
      for (const file of readdirSync(computer.tokens)) {
        expect(statSync(join(computer.tokens, file)).mode & 0o777).toBe(0o600);
      }
    }
    const everything = readdirSync(computer.home, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), "utf-8"));
    expect(everything.join()).not.toContain(RUNNER.password);
  });
});

describe("the process", () => {
  const started: ChildProcess[] = [];
  afterEach(() => {
    for (const child of started.splice(0)) child.kill();
  });

  /** Speaks MCP by hand, to see each byte the command writes. */
  function start() {
    const child = spawn(COMMAND.command, COMMAND.args, { env: computer.env });
    started.push(child);
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    let id = 0;
    const request = async (method: string, params: unknown) => {
      const mine = ++id;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: mine, method, params }) + "\n");
      for (;;) {
        const lines = stdout.split("\n").slice(0, -1);
        const answer = lines.map((l) => JSON.parse(l)).find((m) => m.id === mine);
        if (answer) return answer.result;
        await once(child.stdout, "data");
      }
    };
    const hello = () =>
      request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "raw", version: "0" },
      });
    return { child, request, hello, output: () => ({ stdout, stderr }) };
  }

  beforeEach(async () => {
    await callTool(await computer.assistant(), "garmin-logout");
  });

  it("writes MCP and nothing else, and never the password", async () => {
    const { child, request, hello, output } = start();
    await hello();
    const steps = { name: "get-steps", arguments: { date: "2026-10-03" } };
    const link = linkIn(await request("tools/call", steps));
    await signInOnPage(link, { ...RUNNER, password: "wrong" }, RUNNER);
    await request("tools/call", steps);
    child.stdin.end();
    await once(child, "close");
    const { stdout, stderr } = output();
    for (const line of stdout.trim().split("\n")) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
    }
    expect(stderr).toMatch(/^garmin-mcp-app v[\d.]+ running on stdio\n$/);
    expect(stdout + stderr).not.toContain(RUNNER.password);
    expect(stdout + stderr).not.toContain(RUNNER.email);
  });

  it("stops with its assistant, also while its sign-in page is open", async () => {
    const { child, request, hello } = start();
    await hello();
    const link = linkIn(await request("tools/call", { name: "get-devices", arguments: {} }));
    expect((await fetch(link)).status).toBe(200);
    child.stdin.end();
    const [code] = await once(child, "exit", { signal: AbortSignal.timeout(3000) });
    expect(code).toBe(0);
    await expect(fetch(link)).rejects.toThrow();
  });
});
