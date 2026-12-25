/** The stdio build's sign-in page on 127.0.0.1, against an imitation of Garmin. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GarminClient } from "garmin-connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInPage } from "../src/signin-page.ts";
import { FakeGarmin } from "./support/garmin.ts";
import { seePage } from "./support/pages.ts";

const realFetch = globalThis.fetch;
let garmin: FakeGarmin;
let dir: string;
let page: SignInPage;
const open: SignInPage[] = [];

function newPage(validMs?: number): SignInPage {
  const made = new SignInPage(
    (atGarmin) => atGarmin(new GarminClient({ storagePath: dir })),
    validMs,
  );
  open.push(made);
  return made;
}

beforeEach(() => {
  garmin = new FakeGarmin();
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
    garmin.answer(new Request(input, init)),
  );
  dir = mkdtempSync(join(tmpdir(), "garmin-page-"));
  page = newPage();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const p of open.splice(0)) p.close();
});

interface Answer {
  status: number;
  headers: Record<string, unknown>;
  html: string;
}

/** A request as raw as an attacker could make it: `target` is sent as it is. */
function send(
  link: string,
  o: { method?: string; target?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  const { hostname, port, pathname, search } = new URL(link);
  return new Promise((resolve, reject) => {
    request(
      { hostname, port, method: o.method, path: o.target ?? pathname + search, headers: o.headers },
      (res) => {
        let html = "";
        res.on("data", (d) => (html += d));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, html }));
      },
    )
      .on("error", reject)
      .end(o.body);
  });
}

/** Checks the page as each of the Worker's is, and saves it to look at with those. */
const see = ({ html, status }: Answer, step: string) =>
  seePage(new Response(html, { status }), "On your own computer", step);

const hidden = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/type="hidden" name="(\w+)" value="([^"]+)"/g)].map((m) => [m[1]!, m[2]!]),
  );

/** Sends the form of a page, as a browser on that page does. */
function submit(link: string, html: string, fields: Record<string, string>): Promise<Answer> {
  return send(link, {
    method: "POST",
    target: "/signin",
    headers: {
      Origin: new URL(link).origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: String(new URLSearchParams({ ...hidden(html), ...fields })),
  });
}

const savedAccount = () =>
  JSON.parse(readFileSync(join(dir, "oauth1_token.json"), "utf-8")).oauth_token as string;
const reachable = (link: string) =>
  realFetch(link).then(
    () => true,
    () => false,
  );
const RUNNER = { email: "runner@example.com", password: "pw " };
/** What a button that waits for Garmin says meanwhile */
const LOGS_IN = `data-busy="Logging in…"`;

describe("signing in", () => {
  it("saves the sign-in where the tools read it, and closes", async () => {
    const link = await page.link();
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/signin\?t=[\w-]{22}$/);
    const form = await send(link);
    expect(form.status).toBe(200);
    expect(await see(form, "1 Log in")).toContain(LOGS_IN);
    expect(form.html).toContain("It goes only to Garmin, and isn't kept.");
    // Not "locked away", as on a server
    expect(form.html).toContain(
      "is saved on this computer, where other programs you run could read it.",
    );
    const done = await submit(link, form.html, RUNNER);
    expect(await see(done, "3 Done")).toContain("Done. Go back to your chat.");
    expect(garmin.logins).toEqual([RUNNER]);
    expect(savedAccount()).toBe("tok-runner@example.com");
    expect(await reachable(link)).toBe(false);
  });

  it("asks for Garmin's code, again after a mistyped one", async () => {
    const link = await page.link();
    const form = await send(link);
    const code = await submit(link, form.html, { ...RUNNER, email: "mfa@example.com" });
    expect(await see(code, "2 Code")).toContain("Enter the code from Garmin");
    expect(code.html).toContain(LOGS_IN);
    const wrong = await submit(link, code.html, { code: "000000" });
    expect(wrong.status).toBe(400);
    expect(await see(wrong, "2 Wrong code")).toContain("That code isn&#39;t right.");
    const done = await submit(link, wrong.html, { code: "123456" });
    expect(done.html).toContain("Done. Go back to your chat.");
    expect(savedAccount()).toBe("tok-mfa@example.com");
  });

  it("a code from a tab whose login was replaced isn't tried on the newer login", async () => {
    const link = await page.link();
    const { html } = await send(link);
    const account = { ...RUNNER, email: "mfa@example.com" };
    const older = await submit(link, html, account);
    const newer = await submit(link, html, account);
    const late = await submit(link, older.html, { code: "123456" });
    expect(late.html).toContain('type="password"');
    expect(garmin.calls.filter((c) => c.includes("verifyMFA"))).toEqual([]);
    const done = await submit(link, newer.html, { code: "123456" });
    expect(done.html).toContain("Done. Go back to your chat.");
  });

  it("an empty field isn't sent to Garmin and costs no try", async () => {
    const link = await page.link();
    let { html } = await send(link);
    for (let i = 0; i < 6; i++) ({ html } = await submit(link, html, { ...RUNNER, password: " " }));
    expect(garmin.calls).toEqual([]);
    expect((await submit(link, html, RUNNER)).html).toContain("Done. Go back to your chat.");
  });

  it("a wrong password can be tried again", async () => {
    const link = await page.link();
    const wrong = await submit(link, (await send(link)).html, { ...RUNNER, password: "wrong" });
    expect(wrong.status).toBe(400);
    expect(await see(wrong, "1 Wrong password")).toContain("Garmin didn&#39;t accept that.");
    expect(wrong.html).toContain(`value="${RUNNER.email}"`);
    expect(wrong.html).not.toContain('value="wrong"');
    expect((await submit(link, wrong.html, RUNNER)).html).toContain("Done. Go back to your chat.");
  });

  it("a form sent twice at once is one login, and both see that it worked", async () => {
    const link = await page.link();
    const { html } = await send(link);
    const answers = await Promise.all([submit(link, html, RUNNER), submit(link, html, RUNNER)]);
    expect(answers.map((a) => a.html.includes("Done. Go back to your chat."))).toEqual([true, true]);
    expect(garmin.logins).toHaveLength(1);
  });

  it("says when the sign-in can't be saved, not that Garmin refused it", async () => {
    dir = join(dir, "file");
    writeFileSync(dir, "");
    const link = await page.link();
    const answer = await submit(link, (await send(link)).html, RUNNER);
    expect(answer.status).toBe(400);
    const html = await see(answer, "1 Couldn't be saved");
    expect(html).toContain("Your login couldn&#39;t be saved on this computer.");
    // For whoever has to find out why
    expect(html).toContain("Couldn&#39;t change the saved Garmin sign-in");
    expect(html).not.toContain("didn&#39;t accept");
  });
});

describe("only the person at this computer, with the link", () => {
  it("refuses another host name: a website that points its own name here", async () => {
    const link = await page.link();
    const { port } = new URL(link);
    for (const Host of [`evil.example:${port}`, `localhost:${port}`, "127.0.0.1"]) {
      const answer = await send(link, { headers: { Host } });
      expect(answer.status, Host).toBe(403);
      expect(await see(answer, "Another address")).not.toContain("<form");
    }
  });

  it("refuses forms from another site, also without an origin", async () => {
    const link = await page.link();
    const form = new URLSearchParams({ ...hidden((await send(link)).html), ...RUNNER });
    for (const headers of [
      { Origin: "http://evil.example" },
      { Origin: "null" },
      { Origin: `${new URL(link).origin}.evil.example` },
      { Origin: new URL(link).origin.replace(/\d+$/, "1") },
      undefined,
    ]) {
      const sent = { method: "POST", target: "/signin", headers, body: String(form) };
      expect((await send(link, sent)).status, headers?.Origin).toBe(403);
    }
    expect((await send(link, { headers: { Origin: "http://evil.example" } })).status).toBe(403);
    expect(garmin.calls).toEqual([]);
  });

  it("a path that names another host doesn't make that host its own", async () => {
    const link = await page.link();
    const form = new URLSearchParams({ ...hidden((await send(link)).html), ...RUNNER });
    const { search } = new URL(link);
    for (const target of [
      "//evil.example/signin",
      "http://evil.example/signin",
      "/\\evil.example/signin",
      "/signin/../signin",
      "*",
    ]) {
      const foreign = { Origin: "http://evil.example" };
      const own = { Origin: new URL(link).origin };
      const post = { method: "POST", target, body: String(form) };
      expect((await send(link, { ...post, headers: foreign })).status, target).toBe(403);
      expect((await send(link, { ...post, headers: own })).status, target).toBe(404);
      expect((await send(link, { target: target + search })).status, target).toBe(404);
    }
    expect(garmin.calls).toEqual([]);
  });

  it("needs the link's own token", async () => {
    const link = await page.link();
    const { html } = await send(link);
    for (const t of ["", "x", "A".repeat(22), "é".repeat(22)]) {
      const guess = await send(link, { target: `/signin?t=${encodeURIComponent(t)}` });
      expect(guess.status).toBe(410);
      expect(guess.html).not.toContain("<form");
      expect((await submit(link, html, { ...RUNNER, t })).status).toBe(410);
    }
    expect((await send(link, { target: "/signin" })).status).toBe(410);
    await see(await send(link, { target: "/" }), "No such page");
    expect(garmin.calls).toEqual([]);
  });

  it("listens on 127.0.0.1 only", async () => {
    const { port } = new URL(await page.link());
    expect(await reachable(`http://[::1]:${port}/signin`)).toBe(false);
  });

  it("can't be framed, cached or read by scripts, and keeps its address to itself", async () => {
    const { headers } = await send(await page.link());
    // Which script it allows: ./html.test.ts
    expect(headers["content-security-policy"]).toMatch(
      /^default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'sha256-[\w+/]{43}='$/,
    );
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["x-frame-options"]).toBe("DENY");
    // "no-referrer" would make browsers send "Origin: null" with the form
    expect(headers["referrer-policy"]).toBe("same-origin");
  });

  it("takes no large request", async () => {
    const link = await page.link();
    const { html } = await send(link);
    const large = await submit(link, html, { ...RUNNER, password: "x".repeat(20_000) });
    expect(large.status).toBe(413);
    await see(large, "Too long");
    expect(garmin.calls).toEqual([]);
  });
});

describe("limits", () => {
  it("makes 5 Garmin logins with a link, also for guesses sent together", async () => {
    const link = await page.link();
    const { html } = await send(link);
    const guess = { ...RUNNER, password: "wrong" };
    const answers = await Promise.all(Array.from({ length: 9 }, () => submit(link, html, guess)));
    expect(garmin.logins).toHaveLength(5);
    expect(answers.map((a) => a.status).toSorted()).toEqual([
      400, 400, 400, 400, 400, 429, 429, 429, 429,
    ]);
    expect(await see(answers.at(-1)!, "Too many tries")).toContain(
      "Ask in your chat for a new link.",
    );
    // The next link is a new one
    expect(await page.link()).not.toBe(link);
    expect((await send(link)).status).toBe(410);
  });

  it("makes 20 in 15 minutes, whatever the link", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const guess = { ...RUNNER, password: "wrong" };
    const sendGuesses = async (count: number) => {
      const link = await page.link();
      const { html } = await send(link);
      return Promise.all(Array.from({ length: count }, () => submit(link, html, guess)));
    };
    for (let i = 0; i < 4; i++) await sendGuesses(5);
    const [refused] = await sendGuesses(1);
    expect(refused!.status).toBe(429);
    expect(await see(refused!, "Too many tries with new links")).toContain("Try again in 15 minutes");
    expect(garmin.logins).toHaveLength(20);
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
    await sendGuesses(1);
    expect(garmin.logins).toHaveLength(21);
  });

  it("gives the same link while it can be used, valid for 10 more minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const [link, same] = await Promise.all([page.link(), page.link()]);
    expect(same).toBe(link);
    vi.setSystemTime(Date.now() + 9 * 60_000);
    expect(await page.link()).toBe(link);
    vi.setSystemTime(Date.now() + 9 * 60_000);
    expect((await send(link)).status).toBe(200);
    vi.setSystemTime(Date.now() + 60_000);
    const old = await send(link);
    expect(old.status).toBe(410);
    expect(await see(old, "Link used or too old")).toContain("Ask in your chat for a new one.");
    expect(await page.link()).not.toBe(link);
  });

  it("closes when nobody signs in for a while", async () => {
    const link = await newPage(150).link();
    expect(await reachable(link)).toBe(true);
    await vi.waitFor(async () => expect(await reachable(link)).toBe(false), 2000);
  });

  it("works again after it closed", async () => {
    const first = await page.link();
    await submit(first, (await send(first)).html, RUNNER);
    const second = await page.link();
    const done = await submit(second, (await send(second)).html, {
      ...RUNNER,
      email: "other@example.com",
    });
    expect(done.html).toContain("Done. Go back to your chat.");
    expect(savedAccount()).toBe("tok-other@example.com");
  });
});
