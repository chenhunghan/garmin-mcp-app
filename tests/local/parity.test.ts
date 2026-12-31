/**
 * The command on a computer and the self-hosted Worker, side by side against
 * the same imitation of Garmin: the same tools, descriptions, schemas and
 * answers, whichever of the two someone uses. What differs on purpose is
 * listed here; anything else that differs fails.
 */
import { resolve } from "node:path";
import type { Client, ClientOptions } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_HOST_CAPABILITIES } from "../../src/tools/view.ts";
import { FakeGarmin } from "../support/garmin.ts";
import { Computer } from "../support/local.ts";
import { callTool, linkIn, sendForm, signInOnPage, signInWithForm } from "../support/sign-in.ts";
import { toolArgs, unrecordedToolArgs } from "../support/tool-args.ts";
import {
  Browser,
  ORIGIN,
  PASSPHRASE,
  exchangeCode,
  goesTo,
  mcpClient,
  registerClient,
  startAuthorize,
  startWorker,
  stopWorker,
} from "../support/worker.ts";

/** Answers that differ on purpose, and what only the Worker's has. */
const ON_PURPOSE: Record<string, RegExp> = {
  // The real map needs more requests than Cloudflare's free plan allows
  "garmin-run-map-settings": /,\\"unavailable\\":\\"The real map isn't available on the self-hosted server yet[^"]+"/,
};

const MODERN: ClientOptions = { versionNegotiation: { mode: { pin: "2026-07-28" } } };
/**
 * One of each kind. Not here: a Claude Code from before the 2026-07-28
 * protocol. It gives its name only once, when it connects, and the Worker
 * keeps nothing between requests, so it can't leave out the view for it.
 */
const CLIENTS: [string, string, ClientOptions | undefined][] = [
  ["an app that shows the views", "claude-ai", { capabilities: APP_HOST_CAPABILITIES }],
  ["a client without views", "some-client", undefined],
  ["Claude Code", "claude-code", MODERN],
];

const RUNNER = { email: "runner@example.com", password: "pw" };
const everyTool = { ...toolArgs, ...unrecordedToolArgs };
const garminHere = new FakeGarmin();
const garminThere = new FakeGarmin();
const computer = new Computer(garminHere.answer);
let token: string;
let here: Client;
let there: Client;

beforeAll(async () => {
  await Promise.all([computer.start(), startWorker(garminThere.answer, resolve("dist"))]);
  here = await computer.assistant("claude-ai", { capabilities: APP_HOST_CAPABILITIES });
  await signInOnPage(linkIn(await callTool(here, "get-devices")), RUNNER);
  const id = await registerClient();
  const { browser, verifier } = await startAuthorize(id);
  await browser.post("/authorize", { passphrase: PASSPHRASE });
  await browser.post("/authorize", RUNNER);
  token = await exchangeCode(id, goesTo(browser.html), verifier);
  there = await mcpClient(token, "claude-ai", { capabilities: APP_HOST_CAPABILITIES });
});
afterAll(async () => {
  await computer.stop();
  await stopWorker();
});

/** An answer as the client gets it, with the one-time link's address left out. */
const asText = (answer: unknown) =>
  JSON.stringify(answer).replace(/https?:\/\/[^\s"]+?\/signin\?t=[\w.-]+/g, "<link>");

/**
 * Prompt texts with "today" left out: the week prompt embeds the
 * current day even when a start date is given, and the two sides can
 * legitimately straddle midnight UTC (or, before the test command was
 * pinned to UTC, sit in different time zones) — that is the clock,
 * not a parity difference. Dates far from today (the fixed argument
 * date, the computed week start) still compare exactly.
 */
const withoutToday = (value: unknown): unknown => {
  const near = new Set(
    [-2, -1, 0, 1, 2].map((days) =>
      new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10),
    ),
  );
  return JSON.parse(
    JSON.stringify(value).replace(/\b\d{4}-\d{2}-\d{2}\b/g, (date) =>
      near.has(date) ? "<today>" : date,
    ),
  );
};

async function answers(client: Client, calls: typeof everyTool) {
  const out: Record<string, string> = {};
  for (const [name, args] of Object.entries(calls)) {
    out[name] = asText(await callTool(client, name, args).catch(String));
  }
  return out;
}

/** Where two texts part, short enough to read in a failed test. */
function difference(a: string, b: string): [string, string] {
  let at = 0;
  while (a[at] === b[at]) at++;
  const from = Math.max(0, at - 40);
  return [a.slice(from, at + 160), b.slice(from, at + 160)];
}

/** Calls the tools on both, expects the same, and returns the answers. */
async function expectSame(calls: typeof everyTool, [a, b] = [here, there]) {
  const [local, worker] = await Promise.all([answers(a, calls), answers(b, calls)]);
  const different: Record<string, unknown> = {};
  for (const name of Object.keys(calls)) {
    const theirs = worker[name]!.replace(ON_PURPOSE[name] ?? "", "");
    if (ON_PURPOSE[name] && theirs === worker[name]) different[name] = "not different any more";
    if (local[name] !== theirs) different[name] = difference(local[name]!, theirs);
  }
  expect(different).toEqual({});
  return local;
}

describe.each(CLIENTS)("%s", (_, name, options) => {
  let pair: [Client, Client];
  beforeAll(async () => {
    pair = await Promise.all([computer.assistant(name, options), mcpClient(token, name, options)]);
  });

  it("gets the same server, tools, prompts, skills and app", async () => {
    const [local, worker] = await Promise.all(
      pair.map(async (client) => {
        const { tools } = await client.listTools();
        const { prompts } = await client.listPrompts();
        const { resources } = await client.listResources();
        const date = "2026-10-03";
        return {
          server: client.getServerVersion(),
          capabilities: client.getServerCapabilities(),
          instructions: client.getInstructions(),
          tools,
          prompts,
          promptTexts: withoutToday(
            await Promise.all(
              prompts.map((prompt) =>
                client.getPrompt({ name: prompt.name, arguments: { date, startDate: date } }),
              ),
            ),
          ),
          resources,
          resourceTexts: await Promise.all(
            resources.map(({ uri }) => client.readResource({ uri })),
          ),
        };
      }),
    );
    expect(local!.tools.length).toBeGreaterThan(60);
    expect(local).toEqual(worker);
  });

  it("gets the same answers", async () => {
    const local = await expectSame(everyTool, pair);
    for (const tool of Object.keys(toolArgs)) expect(local[tool]).not.toContain("isError");
    // Else the call ends before the tool runs, and nothing is compared
    for (const [tool, answer] of Object.entries(local)) {
      expect(answer, tool).not.toContain("Invalid arguments");
    }
  });
});

it("both ask Garmin for the same data", () => {
  // Signing in and who the user is are asked at other times: the Worker keeps nothing between calls
  const data = (garmin: FakeGarmin) =>
    [...new Set(garmin.calls.filter((c) => !/oauth|socialProfile/.test(c)))].toSorted();
  expect(data(garminHere).length).toBeGreaterThan(50);
  expect(data(garminHere)).toEqual(data(garminThere));
  const writes = data(garminHere).filter((c) => /^(?!GET).*workout-service/.test(c));
  expect(writes.map((c) => c.replace("connectapi.garmin.com/workout-service/", ""))).toEqual([
    "DELETE schedule/1",
    "DELETE workout/1",
    "POST schedule/1",
    "POST schedule/2000000201",
    "POST workout",
    "PUT workout/1",
  ]);
  const courseWrites = data(garminHere).filter((c) => /^(?!GET).*course-service/.test(c));
  expect(courseWrites.map((c) => c.replace("connectapi.garmin.com/course-service/", ""))).toEqual([
    "DELETE course/12345",
    "POST course",
    "POST course/import",
  ]);
});

it("the most a dashboard can ask for fits in one call of the Worker too", async () => {
  // Cloudflare's free plan allows 50 requests per call; metrics that don't fit are `deferred`
  const metrics = ["sleepScore", "bodyBattery", "restingHR", "hrv"];
  const { "show-performance-dashboard": year } = await expectSame({
    "show-performance-dashboard": { metrics, range: "52w", endDate: "2026-10-03" },
  });
  expect(year).not.toContain("deferred");
});

it("every tool is compared", async () => {
  const form = ["garmin-get-login-key", "garmin-login", "garmin-submit-mfa", "garmin-logout"];
  const { tools } = await here.listTools();
  expect(tools.map((t) => t.name).toSorted()).toEqual(
    [...Object.keys(everyTool), ...form].toSorted(),
  );
});

describe("the same answers when something is wrong", () => {
  // Both keep a briefing and a run for some minutes, and answer with them meanwhile
  beforeAll(async () => void (await expectSame(everyTool)));

  it("arguments", async () => {
    const { "get-devices": answer } = await expectSame({
      "get-activity-details": {},
      "create-structured-workout": { name: "x", steps: [] },
      "get-steps": { date: 5 },
      "no-such-tool": {},
      "get-devices": {},
    });
    expect(answer!).not.toContain("isError");
  });

  it.each([500, 429, 403])("Garmin answers %i", async (status) => {
    garminHere.outage = garminThere.outage = status;
    const local = await expectSame(everyTool);
    garminHere.outage = garminThere.outage = undefined;
    expect(local["get-devices"]!).toContain(
      status === 429 ? "Rate limit exceeded" : `API error: ${status}`,
    );
  });

  it("Garmin ended the sign-in", async () => {
    garminHere.revoked.add(RUNNER.email);
    garminThere.revoked.add(RUNNER.email);
    const local = await expectSame(everyTool);
    expect(local["get-devices"]!).toContain("open <link> (valid for 10 minutes)");
  });

  it("nobody is signed in", async () => {
    await expectSame({ "garmin-logout": {} });
    const local = await expectSame(everyTool);
    expect(local["get-devices"]!).toContain("open <link> (valid for 10 minutes)");
    expect(local["garmin-check-auth"]!).toContain("false");
    expect(linkIn(await callTool(there, "get-devices"))).toContain(`${ORIGIN}/signin?t=`);
  });
});

describe("the same answers when the token has to be renewed first", () => {
  beforeAll(async () => {
    garminHere.tokenSeconds = garminThere.tokenSeconds = 30;
    for (const client of [here, there]) {
      await signInWithForm(client, RUNNER.email, RUNNER.password);
    }
  });
  afterAll(() => {
    garminHere.tokenSeconds = garminThere.tokenSeconds = 3600;
  });

  it.each([503, 429])("and Garmin answers %i", async (status) => {
    garminHere.outage = garminThere.outage = status;
    const local = await expectSame(everyTool);
    garminHere.outage = garminThere.outage = undefined;
    for (const [name, answer] of Object.entries(local)) {
      expect(answer, name).not.toMatch(/not.?(signed|authenticated)|<link>/i);
    }
    expect(local["get-devices"]).toContain("You're still signed in: try again in a few minutes.");
    expect(local["garmin-check-auth"]).toContain('\\"authenticated\\":true');
    // Nobody signed in again
    const { "get-devices": later } = await expectSame({ "get-devices": {} });
    expect(later).not.toContain("isError");
  });
});

describe("the same sign-in", () => {
  const bothForms = async (email: string, password: string) => {
    const [local, worker] = await Promise.all(
      [here, there].map(async (c) => asText(await signInWithForm(c, email, password))),
    );
    expect(local).toBe(worker);
    return local;
  };

  it("in the app's form", async () => {
    await expectSame({ "garmin-submit-mfa": { code: "123456" } });
    expect(await bothForms("mfa@example.com", "wrong")).toContain("Login failed");
    expect(await bothForms("mfa@example.com", "pw")).toContain("needs_mfa");
    await expectSame({ "garmin-submit-mfa": { code: "000000" } });
    const { "garmin-submit-mfa": done } = await expectSame({
      "garmin-submit-mfa": { code: "123456" },
    });
    expect(done!).toContain("success");
    await expectSame({ "garmin-login": { email: "a@example.com", encryptedPassword: "AAAA" } });
    const { "get-steps": steps } = await expectSame({ "get-steps": toolArgs["get-steps"]! });
    expect(steps!).toContain("totalSteps");
  });

  /** A page's words, without what says where the sign-in is kept. */
  const words = (html: string) =>
    html
      .replace(/<style>[^]*?<\/style>/, "")
      .replace(/<input type="hidden"[^>]*>/g, "")
      .replace("is locked away on your own server.", "<kept>.")
      .replace("is saved on this computer, where other programs you run could read it.", "<kept>.");

  it("on the linked page, with the same words", async () => {
    await expectSame({ "garmin-logout": {} });
    const link = async (c: Client) => linkIn(await callTool(c, "get-devices"));
    const local = await link(here);
    const page = await (await fetch(local)).text();
    const steps: [Record<string, string>, string][] = [
      [{ email: "mfa@example.com", password: "wrong" }, "Garmin didn&#39;t accept that."],
      [{ email: "mfa@example.com", password: "pw" }, "Enter the code from Garmin"],
      [{ code: "000000" }, "That code isn&#39;t right."],
      [{ code: "123456" }, "Done. Go back to your chat."],
    ];
    const browser = new Browser();
    await browser.send((await link(there)).slice(ORIGIN.length));
    expect(words(page)).toBe(words(browser.html));
    let html = page;
    for (const [fields, expected] of steps) {
      const ours = await sendForm(local, html, fields);
      const theirs = await browser.post("/signin", fields);
      expect(ours.html).toContain(expected);
      expect(words(ours.html)).toBe(words(browser.html));
      expect(ours.status).toBe(theirs.status);
      html = ours.html;
    }
    await expectSame({ "get-devices": {}, "garmin-check-auth": {} });
  });
});
