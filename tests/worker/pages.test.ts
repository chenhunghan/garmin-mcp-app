/**
 * Every page people can meet, reached the way they reach it, against the real
 * Worker and the fake Garmin. `seePage` checks each one: one question, few plain
 * words, usable with a screen reader and a password manager. With
 * PAGES_OUT=file.jsonl they're also saved, to look at together.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import {
  Browser,
  PASSPHRASE,
  accountAsked,
  exchangeCode,
  fake,
  freshWorker,
  goesTo,
  holdProfile,
  mcpClient,
  ownerAction,
  ownerPage,
  registerClient,
  startAuthorize,
  startWorker,
  stopWorker,
  type Owner,
  type ToolResult,
} from "./harness.ts";
import { seePage } from "../support/pages.ts";

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const at = "/authorize";

beforeAll(startWorker, 120_000);
afterAll(stopWorker);

/** Each visit from its own address: the limits per address are tested on purpose */
let visitors = 0;
const ip = () => `198.51.100.${++visitors}`;

let claude: string;
/** A fresh server that knows Claude */
async function fresh(bindings?: Record<string, string>): Promise<void> {
  await freshWorker(bindings);
  claude = await registerClient(CLAUDE);
}

/** Someone connects Claude, past "did you set this up, or were you invited?" */
const visit = (as: "owner" | "member" | null, browser = new Browser(ip())) =>
  startAuthorize(claude, { as, redirect: CLAUDE, browser });

/** The owner connects Claude and logs in to Garmin; gives an access token. */
async function connectOwner(email = "owner@example.com"): Promise<string> {
  const { browser, verifier } = await visit("owner");
  await browser.post(at, { passphrase: PASSPHRASE });
  if (browser.html.includes('name="password"')) await browser.post(at, { email, password: "x" });
  return exchangeCode(claude, goesTo(browser.html), verifier, CLAUDE);
}

/** A new invitation's code. */
async function invite(owner?: Owner): Promise<string> {
  owner ??= await ownerPage();
  await owner.send("/owner");
  const made = await ownerAction(owner, { action: "invite" });
  await owner.send(made.headers.get("Location")!);
  return /join\?code=([A-Z0-9]{8})/.exec(owner.html)![1]!;
}

/** Joins with an invitation and gives an access token. */
async function join(email: string, code: string): Promise<string> {
  const { browser, verifier } = await visit("member");
  await browser.post(at, { invite: code });
  await browser.post(at, { email, password: "x" });
  return exchangeCode(claude, goesTo(browser.html), verifier, CLAUDE);
}

/** The one-time link a tool answers with once the person is logged out of Garmin. */
async function signInLink(token: string): Promise<string> {
  const client = await mcpClient(token);
  await client.callTool({ name: "garmin-logout" });
  const steps = (await client.callTool({
    name: "get-steps",
    arguments: { date: "2026-10-01" },
  })) as ToolResult;
  await client.close();
  return (JSON.parse(steps.content[0]!.text) as { signInUrl: string }).signInUrl;
}

async function memberId(owner: Owner, name: string): Promise<string> {
  await owner.send("/owner?see=family");
  return new RegExp(`person=([^"]+)"><span>${name}`).exec(owner.html)![1]!;
}

describe("first visit", () => {
  const flow = "First visit";
  beforeAll(() => fresh());

  it("chooses an assistant, copies the address and adds it", async () => {
    const me = new Browser(ip());
    const first = await seePage(await me.send("/"), flow, "1 Assistant");
    expect(first).toContain('href="/owner"');
    const names = { claude: "Claude", chatgpt: "ChatGPT", muse: "Muse", other: "your assistant" };
    for (const [key, name] of Object.entries(names)) {
      expect(first).toContain(`href="/?for=${key}"`);
      const copy = await seePage(await me.send(`/?for=${key}`), flow, `2 Copy, ${name}`);
      expect(copy).toContain(`href="/?for=${key}&amp;then=add"`);
      const add = await seePage(await me.send(`/?for=${key}&then=add`), flow, `3 Add, ${name}`);
      expect(add).toContain(name);
    }
    expect(await (await me.send("/?for=toString")).text()).toBe(first);
  });

  it("says what's missing to whoever deployed it", async () => {
    await freshWorker({ OWNER_PASSPHRASE: "" });
    const noPassword = await new Browser(ip()).send("/");
    expect(await seePage(noPassword, flow, "Not ready: password", { technical: true })).toContain(
      "OWNER_PASSPHRASE",
    );
    await freshWorker({ TOKEN_ENCRYPTION_KEY: "short" });
    const badKey = await new Browser(ip()).send("/");
    expect(await seePage(badKey, flow, "Not ready: key", { technical: true })).toContain(
      "TOKEN_ENCRYPTION_KEY",
    );
  });
});

describe("connect, the owner", () => {
  const flow = "Connect";
  beforeAll(() => fresh());

  it("asks one thing at a time, and keeps the email after a wrong password", async () => {
    const { browser, res } = await visit(null);
    expect(await seePage(res, flow, "1 Who")).toContain("Let Claude see your Garmin?");
    const post = async (fields: Record<string, string>, step: string) =>
      seePage(await browser.post(at, fields), flow, step);
    await post({ as: "owner" }, "2 Own password");
    const wrong = await post({ passphrase: "my garmin password" }, "2 Wrong password");
    expect(wrong).not.toContain("my garmin password");
    await post({ passphrase: PASSPHRASE }, "3 Log in to Garmin");

    const mistyped = await post(
      { email: "mfa@example.com", password: "wrong" },
      "3 Wrong Garmin password",
    );
    expect(mistyped).toContain('value="mfa@example.com"');
    expect(mistyped).not.toContain('value="wrong"');
    const busy = await post({ email: "busy@example.com", password: "x" }, "3 Garmin is busy");
    expect(busy).toContain("wait a while");
    const odd = await post({ email: "broken@example.com", password: "x" }, "3 Garmin's fault");
    expect(odd).toContain("Something went wrong at Garmin");
    await post({ email: "mfa@example.com", password: "x" }, "4 Code");
    await post({ code: "000000" }, "4 Wrong code");
  });

  it("ends with Done and goes back by itself", async () => {
    const { browser } = await visit("owner");
    await browser.post(at, { passphrase: PASSPHRASE });
    const res = await browser.post(at, { email: "owner@example.com", password: "x" });
    const done = await seePage(res, flow, "5 Done");
    expect(goesTo(done)).toMatch(/^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=/);
    expect(done).toContain("Go back to Claude");
    // The form sent again after that, or another browser's
    const late = await browser.post(at, { passphrase: PASSPHRASE });
    expect(late.status).toBe(400);
    await seePage(late, flow, "Too late, or another browser");
  });

  it("says no without changing anything", async () => {
    const { browser } = await visit(null);
    await seePage(await browser.send("/no"), flow, "1 No");
    expect((await browser.post(at, { as: "owner" })).status).toBe(200);
  });

  it("names an app by where access goes, not by what it says", async () => {
    const local = "http://127.0.0.1:8765/callback";
    const code = await registerClient(local, 'Claude <b>"Code"');
    const onComputer = await startAuthorize(code, { as: null, redirect: local });
    const seen = await seePage(onComputer.res, flow, "1 App on this computer");
    expect(seen).toContain("Let an app on this computer see your Garmin?");
    expect(seen).toContain("It calls itself Claude &lt;b&gt;&quot;Code&quot;.");

    const elsewhere = "https://app.example.com/back";
    const other = await registerClient(elsewhere, "Claude");
    const unknown = await startAuthorize(other, { as: null, redirect: elsewhere });
    const page = await seePage(unknown.res, flow, "1 Unknown app");
    expect(page).toContain("Let app.example.com see your Garmin?");
    expect(page).not.toContain("Claude");
    const next = await unknown.browser.post(at, { as: "owner" });
    expect(await seePage(next, flow, "2 Unknown app")).toContain("For app.example.com");
  });

  it("asks before it moves to another Garmin account", async () => {
    await signInLink(await connectOwner());
    const { browser } = await visit("owner");
    await browser.post(at, { passphrase: PASSPHRASE });
    const asked = await browser.post(at, { email: "other@example.com", password: "x" });
    await seePage(asked, flow, "4 Another Garmin account");
    const kept = await browser.post(at, { switch: "no", account: accountAsked(browser.html) });
    expect(await seePage(kept, flow, "4 Keep the other one")).toContain("you used before");
    await browser.post(at, { email: "owner@example.com", password: "x" });
    goesTo(browser.html);
  });

  it("refuses a family member's Garmin for the owner", async () => {
    const token = await connectOwner();
    await join("member@example.com", await invite());
    await signInLink(token);
    const { browser } = await visit("owner");
    await browser.post(at, { passphrase: PASSPHRASE });
    const res = await browser.post(at, { email: "member@example.com", password: "x" });
    expect(res.status).toBe(403);
    expect(await seePage(res, flow, "4 A member's Garmin")).toContain("Member Runner");
  });

  it("answers a request that isn't valid", async () => {
    await seePage(await new Browser(ip()).send("/authorize?client_id=x"), flow, "Not valid");
  });
});

describe("another Garmin account for the owner", () => {
  beforeAll(() => fresh());

  it("shows the new account's name in the settings and on invitations", async () => {
    /** What the settings and an invitation call the owner */
    const names = async () => {
      const owner = await ownerPage();
      const guest = new Browser(ip());
      await guest.send(`/join?code=${await invite(owner)}`);
      await owner.send("/owner?see=garmin");
      expect(owner.html).toContain("Your Garmin is connected");
      return [/<p>As ([^<]+)\./.exec(owner.html)?.[1], /<h1>([^<]+)</.exec(guest.html)?.[1]];
    };
    /** Logs out of Garmin, then connects with another account */
    const moveTo = async (email: string) => {
      await signInLink(await connectOwner());
      const { browser } = await visit("owner");
      await browser.post(at, { passphrase: PASSPHRASE });
      await browser.post(at, { email, password: "x" });
      await browser.post(at, { switch: "yes", account: accountAsked(browser.html) });
      goesTo(browser.html);
    };
    await connectOwner();
    expect(await names()).toEqual(["Owner Runner", "Owner Runner invited you"]);
    await moveTo("guest1@example.com");
    expect(await names()).toEqual(["Guest One", "Guest One invited you"]);
    // Garmin has no name for this one: better none than somebody else's
    await moveTo("nameless@example.com");
    expect(await names()).toEqual([undefined, "You&#39;re invited"]);
  });
});

describe("connect, limits", () => {
  const flow = "Limits";
  beforeAll(() => fresh());

  it("too many wrong passwords", async () => {
    const { browser } = await visit("owner");
    let res!: Response;
    for (let i = 0; i < 5; i++) res = await browser.post(at, { passphrase: "nope" });
    expect(await seePage(res, flow, "Wrong passwords")).toContain("Try again in 15 minutes.");
    // For codes and the settings too
    await browser.post(at, { as: "member" });
    await seePage(await browser.post(at, { invite: "AAAABBBB" }), flow, "Wrong codes");
  });

  it("too many Garmin logins, in one sign-in and in all", async () => {
    let res!: Response;
    for (let i = 0; i < 5; i++) {
      const { browser } = await visit("member");
      await browser.post(at, { invite: "" });
      for (let j = 0; j < 5; j++) {
        res = await browser.post(at, { email: "x@example.com", password: "wrong" });
      }
      if (i > 0) continue;
      const sixth = await browser.post(at, { email: "x@example.com", password: "x" });
      expect(sixth.status).toBe(429);
      await seePage(sixth, flow, "One sign-in");
    }
    expect(res.status).toBe(429);
    await seePage(res, flow, "Everyone together");
  });

  it("too many visits from one address", async () => {
    const me = new Browser(ip());
    let connect!: Response;
    let opened!: Response;
    for (let i = 0; i < 21; i++) connect = await me.send("/authorize?client_id=x");
    for (let i = 0; i < 31; i++) opened = await me.send("/join?code=AAAABBBB");
    expect([connect.status, opened.status]).toEqual([429, 429]);
    await seePage(connect, flow, "Connecting");
    await seePage(opened, flow, "Invitations");
  });
});

describe("invited", () => {
  const flow = "Invited";
  beforeAll(() => fresh());

  it("goes from the invitation to Done without typing a code", async () => {
    const before = new Browser(ip());
    const nameless = await seePage(
      await before.send(`/join?code=${await invite()}`),
      flow,
      "1 Invited, no name yet",
    );
    expect(nameless).toContain("the server of whoever invited you");
    await connectOwner();

    const code = await invite();
    const guest = new Browser(ip());
    const invitation = await guest.send(`/join?code=${code}`);
    expect(await seePage(invitation, flow, "1 Invited")).toContain("Owner Runner invited you");
    const start = await seePage(await guest.send("/?invited"), flow, "2 Assistant");
    expect(start).not.toContain("/owner");
    // Opening it again, here or in a link preview, doesn't use it up
    for (const b of [guest, new Browser(ip())]) {
      expect((await b.send(`/join?code=${code}`)).status).toBe(200);
    }

    const { browser, res } = await visit(null, guest);
    await seePage(res, flow, "3 Who");
    const login = await seePage(await browser.post(at, { as: "member" }), flow, "4 Log in");
    expect(login).toContain("With your own Garmin account.");
    const done = await browser.post(at, { email: "guest1@example.com", password: "x" });
    goesTo(await seePage(done, flow, "5 Done"));
    // Used, and forgotten: the next assistant isn't refused for it
    expect([...guest.cookies.keys()]).toEqual([]);
    const used = await guest.send(`/join?code=${code}`);
    expect(used.status).toBe(410);
    await seePage(used, flow, "Invitation used");
    const second = await visit("member", guest);
    expect(second.browser.html).not.toContain('role="alert"');
  });

  it("takes the code, the whole invitation, or neither from someone who joined", async () => {
    const code = await invite();
    const { browser } = await visit(null);
    await seePage(await browser.post(at, { as: "member" }), flow, "4 Code, another browser");
    const wrong = await browser.post(at, { invite: "ABCD-EFGH" });
    expect(await seePage(wrong, flow, "4 Wrong code")).toContain('value="ABCD-EFGH"');
    const message = `Ask your assistant: https://x.workers.dev/join?code=${code} (code ${code})`;
    await browser.post(at, { invite: message });
    expect(browser.html).toContain("Log in to Garmin");

    const back = await visit("member");
    await back.browser.post(at, { invite: "" });
    await back.browser.post(at, { email: "guest1@example.com", password: "x" });
    goesTo(back.browser.html);
  });

  it("says why someone can't join, and what to do", async () => {
    /** Two people with one invitation, or one who was never invited */
    const refused = async (email: string, code: string, meanwhile?: () => Promise<unknown>) => {
      const { browser } = await visit("member");
      await browser.post(at, { invite: code });
      await meanwhile?.();
      const res = await browser.post(at, { email, password: "x" });
      expect(res.status).toBe(403);
      return res;
    };
    await seePage(await refused("stranger@example.com", ""), flow, "Never invited");
    const code = await invite();
    const late = await refused("guest3@example.com", code, () => join("guest2@example.com", code));
    await seePage(late, flow, "Used by someone else meanwhile");
  });

  it("a click too many, or an old page, doesn't skip or repeat a step", async () => {
    const { browser } = await visit(null);
    await browser.post(at, { as: "member" });
    await browser.post(at, { as: "member" });
    // Not taken for "I joined before"
    expect(browser.html).toContain('name="invite"');
    // Back to the first question, and the other answer
    await browser.post(at, { as: "owner" });
    for (let i = 0; i < 6; i++) await browser.post(at, { as: "owner" });
    // Not taken for wrong passwords
    expect((await browser.post(at, { passphrase: PASSPHRASE })).status).toBe(200);
    goesTo(browser.html);

    // Both at once, with an invitation in the browser
    const guest = new Browser(ip());
    await guest.send(`/join?code=${await invite()}`);
    await visit(null, guest);
    const both = await Promise.all([1, 2].map(() => guest.post(at, { as: "member" })));
    for (const res of both) expect(await res.text()).toContain("Log in to Garmin");
  });

  it("forgets an invitation that was cancelled, and asks for a code", async () => {
    const owner = await ownerPage();
    const code = await invite(owner);
    const guest = new Browser(ip());
    await guest.send(`/join?code=${code}`);
    const id = /name="id" value="([^"]+)"/.exec(owner.html)![1]!;
    await ownerAction(owner, { action: "cancel-invite", id });
    const { browser } = await visit("member", guest);
    expect(browser.html).toContain("That code doesn&#39;t work");
    expect(browser.html).toContain('name="invite"');
    expect([...guest.cookies.keys()].some((k) => k.includes("invite"))).toBe(false);
  });
});

describe("a new link to log in to Garmin", () => {
  const flow = "Garmin login ended";
  let owner: string;
  beforeAll(async () => {
    await fresh();
    owner = await connectOwner();
  });

  it("logs the owner in again, with their own Garmin only", async () => {
    const link = await signInLink(owner);
    const me = new Browser(ip());
    await seePage(await me.send(link), flow, "1 Log in");
    const other = await me.post("/signin", { email: "other@example.com", password: "x" });
    expect(other.status).toBe(403);
    await seePage(other, flow, "Another Garmin account");
    await me.send(link);
    const again = await me.post("/signin", { email: "mfa@example.com", password: "x" });
    await seePage(again, flow, "2 Code");
    await seePage(await me.post("/signin", { code: "123456" }), flow, "3 Done");
    const used = await me.send(link);
    expect(used.status).toBe(410);
    await seePage(used, flow, "Link used");
  });

  it("limits the tries of one link", async () => {
    const me = new Browser(ip());
    await me.send(await signInLink(owner));
    let res!: Response;
    for (let i = 0; i < 6; i++) {
      res = await me.post("/signin", { email: "owner@example.com", password: "wrong" });
    }
    expect(res.status).toBe(429);
    await seePage(res, flow, "Too many tries");
  });

  it("tells a member who was removed meanwhile", async () => {
    const member = await join("guest3@example.com", await invite());
    const me = new Browser(ip());
    await me.send(await signInLink(member));
    const hold = holdProfile("guest3@example.com");
    const late = me.post("/signin", { email: "guest3@example.com", password: "x" });
    await hold.waiting(1);
    const settings = await ownerPage();
    await ownerAction(settings, { action: "remove", id: await memberId(settings, "Guest Three") });
    hold.release();
    const res = await late;
    expect(res.status).toBe(403);
    await seePage(res, flow, "Removed");
  });
});

describe("settings", () => {
  const flow = "Settings";
  beforeAll(async () => {
    fake.latestVersion = pkg.version;
    await fresh();
  });
  afterAll(() => (fake.latestVersion = undefined));

  it("asks for the password, and stops after too many", async () => {
    const me = new Browser(ip());
    await seePage(await me.send("/owner"), flow, "1 Password");
    const tryOne = () => me.post("/owner", { action: "login", passphrase: "nope" });
    expect(await seePage(await tryOne(), flow, "1 Wrong password")).not.toContain("nope");
    let res!: Response;
    for (let i = 0; i < 4; i++) res = await tryOne();
    await seePage(res, flow, "1 Too many tries");
    // Every page behind it asks for the password too
    for (const page of ["?see=garmin", "?see=family", "?see=updates", "?person=x", "?invite=x"]) {
      expect(await (await new Browser(ip()).send(`/owner${page}`)).text()).toContain("passphrase");
    }
  });

  it("shows a list, and one thing at a time", async () => {
    const owner = await ownerPage();
    const see = async (path: string, step: string) =>
      seePage(await owner.send(`/owner${path}`), flow, step);
    expect(await see("", "2 List, new server")).toContain("Only you");
    await see("?see=garmin", "3 Garmin, not connected");
    await see("?see=family", "3 Family, nobody yet");
    expect(await see("?see=updates", "3 Updates")).toContain("You&#39;re up to date");

    await connectOwner();
    await join("member@example.com", await invite(owner));
    await invite(owner);
    expect(await see("", "2 List")).toContain("You and 1 more");
    expect(await see("?see=garmin", "3 Garmin")).toContain("As Owner Runner.");
    const family = await see("?see=family", "3 Family");
    const waiting = /href="(\/owner\?invite=[^"]+)"/.exec(family)![1]!;
    await seePage(await owner.send(waiting), flow, "4 Invitation");
    const id = await memberId(owner, "Member Runner");
    await see(`?person=${id}`, "4 Remove someone");
    // Gone meanwhile, in another tab
    for (const gone of ["?person=nobody", "?invite=nothing"]) {
      expect((await owner.send(`/owner${gone}`)).headers.get("Location")).toBe("/owner?see=family");
    }
  });

  it("says when there's no room for another invitation or person", async () => {
    const owner = await ownerPage();
    await owner.send("/owner");
    let made!: Response;
    for (let i = 0; i < 5; i++) made = await ownerAction(owner, { action: "invite" });
    const full = await owner.send(made.headers.get("Location")!);
    expect(await seePage(full, flow, "3 Too many invitations")).toContain("5 invitations");

    for (const waiting of owner.html.matchAll(/invite=([^"]+)"/g)) {
      await ownerAction(owner, { action: "cancel-invite", id: waiting[1]! });
    }
    const spare = await invite(owner);
    for (let i = 1; i <= 7; i++) await join(`guest${i}@example.com`, await invite(owner));
    const family = await owner.send("/owner?see=family");
    // Eight names are more than 40 words
    expect(await seePage(family, flow, "3 Family, full", { words: 65 })).not.toContain(
      "Invite someone",
    );
    const { browser } = await visit("member");
    await browser.post(at, { invite: spare });
    const late = await browser.post(at, { email: "stranger@example.com", password: "x" });
    expect(late.status).toBe(403);
    await seePage(late, "Invited", "No room left");
  });

  it("tells about a newer version, or that it couldn't look", async () => {
    fake.latestVersion = "99.0.0";
    await freshWorker();
    const owner = await ownerPage();
    expect(owner.html).toContain("Version 99.0.0 is coming");
    await seePage(await owner.send("/owner?see=updates"), flow, "3 Updates, newer version");
    fake.latestVersion = undefined;
    await freshWorker();
    const offline = await ownerPage();
    await seePage(await offline.send("/owner?see=updates"), flow, "3 Updates, can't tell");
  });
});
