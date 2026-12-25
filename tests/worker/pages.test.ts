/**
 * Every page people can meet, reached the way they reach it, against the real
 * Worker and the fake Garmin. `seePage` checks each one: one question, few plain
 * words, usable with a screen reader and a password manager. With
 * PAGES_OUT=file.jsonl they're also saved, to look at together.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import {
  Browser,
  PASSPHRASE,
  accountAsked,
  changeWorker,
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
  stepsOf,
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

/** Someone connects Claude, past "did you set this up, or were you invited?" if it's asked */
const visit = (as: "owner" | "member" | null, browser = new Browser(ip())) =>
  startAuthorize(claude, { as, redirect: CLAUDE, browser });

/** The owner connects Claude and logs in to Garmin; gives an access token. */
async function connectOwner(email = "owner@example.com"): Promise<string> {
  const { browser, verifier } = await visit("owner");
  await browser.post(at, { passphrase: PASSPHRASE });
  if (browser.html.includes('name="password"')) await browser.post(at, { email, password: "x" });
  return exchangeCode(claude, goesTo(browser.html), verifier, CLAUDE);
}

/** GitHub's answer comes after the page that asked: opens the list until it's there. */
const until = (owner: Owner, update: string) =>
  vi.waitFor(async () => {
    await owner.send("/owner");
    expect(owner.html).toContain(update);
  }, 10_000);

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

/** Connects an app on this computer and one nobody knows: their first pages. */
async function otherApps() {
  const local = "http://127.0.0.1:8765/callback";
  const code = await registerClient(local, 'Claude <b>"Code"');
  const elsewhere = "https://app.example.com/back";
  const other = await registerClient(elsewhere, "Claude");
  return {
    onComputer: await startAuthorize(code, { as: null, redirect: local }),
    unknown: await startAuthorize(other, { as: null, redirect: elsewhere }),
  };
}

describe("connect, only the owner", () => {
  const flow = "Connect";
  beforeAll(() => fresh());

  it("asks one thing at a time, and keeps the email after a wrong password", async () => {
    const { browser, res } = await visit(null);
    // Who it is needs no question: the password is the answer
    const first = await seePage(res, flow, "1 Own password");
    expect(first).toContain("Let Claude see your Garmin?");
    expect(first).toContain("Only if you just asked for this in Claude.");
    expect(first).toContain("It can change your workouts too.");
    expect(first).toContain('name="passphrase"');
    expect(first).not.toContain('name="as"');
    const post = async (fields: Record<string, string>, step: string) =>
      seePage(await browser.post(at, fields), flow, step);
    const wrong = await post({ passphrase: "my garmin password" }, "1 Wrong password");
    expect(wrong).not.toContain("my garmin password");
    expect(wrong).toContain("Let Claude see your Garmin?");
    await post({ passphrase: PASSPHRASE }, "2 Log in to Garmin");

    const mistyped = await post(
      { email: "mfa@example.com", password: "wrong" },
      "2 Wrong Garmin password",
    );
    expect(mistyped).toContain('value="mfa@example.com"');
    expect(mistyped).not.toContain('value="wrong"');
    const busy = await post({ email: "busy@example.com", password: "x" }, "2 Garmin is busy");
    expect(busy).toContain("wait a while");
    const odd = await post({ email: "broken@example.com", password: "x" }, "2 Garmin's fault");
    expect(odd).toContain("Something went wrong at Garmin");
    expect(odd).toContain("Service Unavailable");
    await post({ email: "mfa@example.com", password: "x" }, "3 Code");
    await post({ code: "000000" }, "3 Wrong code");
  });

  it("ends with Done and goes back by itself", async () => {
    const { browser } = await visit("owner");
    await browser.post(at, { passphrase: PASSPHRASE });
    const res = await browser.post(at, { email: "owner@example.com", password: "x" });
    const done = await seePage(res, flow, "4 Done");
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
    expect((await browser.post(at, { passphrase: PASSPHRASE })).status).toBe(200);
  });

  it("names an app by where access goes, not by what it says", async () => {
    await fresh();
    const { onComputer, unknown } = await otherApps();
    const seen = await seePage(onComputer.res, flow, "1 App on this computer");
    expect(seen).toContain("Let an app on this computer see your Garmin?");
    expect(seen).toContain("It calls itself Claude &lt;b&gt;&quot;Code&quot;.");
    const page = await seePage(unknown.res, flow, "1 Unknown app");
    expect(page).toContain("Let app.example.com see your Garmin?");
    expect(page).toContain("We don't know this app.");
    expect(page).not.toContain("Claude");
    for (const [step, { browser }] of Object.entries({
      "1 App on this computer": onComputer,
      "1 Unknown app": unknown,
    })) {
      expect(browser.html).toContain("It can change your workouts too.");
      expect(browser.html).toContain('name="passphrase"');
      const title = /<h1>.*?<\/h1>/.exec(browser.html)![0];
      const wrong = await browser.post(at, { passphrase: "nope" });
      expect(await seePage(wrong, flow, `${step}, wrong password`)).toContain(title);
    }
    expect(unknown.browser.html).toContain("We don't know this app.");
    // Past the page that says so, its address stays in sight
    const next = await unknown.browser.post(at, { passphrase: PASSPHRASE });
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

describe("connect, when others can too", () => {
  const flow = "Connect, with family";
  const asksWho = (html: string) => html.includes("Yes, I was invited");

  it("asks who it is while someone is invited or has joined, not before or after", async () => {
    await fresh();
    const first = async () => asksWho((await visit(null)).browser.html);
    const owner = await ownerPage();
    const cancel = () => {
      const id = /name="id" value="([^"]+)"/.exec(owner.html)![1]!;
      return ownerAction(owner, { action: "cancel-invite", id });
    };
    expect(await first()).toBe(false);
    const code = await invite(owner);
    expect(await first()).toBe(true);
    const guest = new Browser(ip());
    await guest.send(`/join?code=${code}`);
    await cancel();
    expect(await first()).toBe(false);
    // It doesn't work any more; whoever opened it may still say they were invited
    const { browser } = await visit(null, guest);
    expect(asksWho(browser.html)).toBe(false);
    await browser.post(at, { passphrase: "my garmin password" });
    expect(asksWho(browser.html)).toBe(true);
    await browser.post(at, { as: "member" });
    expect(browser.html).toContain("That code doesn&#39;t work");
    expect([...guest.cookies.keys()].filter((k) => k.includes("invite"))).toEqual([]);

    await join("guest1@example.com", await invite(owner));
    expect(await first()).toBe(true);
    await ownerAction(owner, { action: "remove", id: await memberId(owner, "Guest One") });
    expect(await first()).toBe(false);
  });

  it("asks one thing at a time", async () => {
    await fresh();
    await invite();
    const { browser, res } = await visit(null);
    const who = await seePage(res, flow, "1 Who");
    expect(who).toContain("Let Claude see your Garmin?");
    expect(who).not.toContain('name="passphrase"');
    await seePage(await browser.post(at, { as: "owner" }), flow, "2 Own password");
    const wrong = await browser.post(at, { passphrase: "nope" });
    expect(await seePage(wrong, flow, "2 Wrong password")).toContain("Enter your own password");

    const { onComputer, unknown } = await otherApps();
    await seePage(onComputer.res, flow, "1 App on this computer");
    expect(await seePage(unknown.res, flow, "1 Unknown app")).not.toContain("Claude");
    const next = await unknown.browser.post(at, { as: "owner" });
    expect(await seePage(next, flow, "2 Unknown app")).toContain("For app.example.com");
  });

  it("lets someone say they were invited after the page was opened", async () => {
    await fresh();
    const early = await visit(null);
    const owner = await visit(null);
    expect(asksWho(early.browser.html)).toBe(false);
    await early.browser.send(`/join?code=${await invite()}`);
    // The invitation leads to a new visit, which asks
    expect(asksWho((await visit(null, new Browser(ip()))).browser.html)).toBe(true);
    // In the page still open they can only type a password: a wrong one asks too
    const tx = early.browser.tx;
    const wrong = await early.browser.post(at, { passphrase: "my garmin password" });
    const asked = await seePage(wrong, flow, "1 Who, after a wrong password");
    expect(asksWho(asked)).toBe(true);
    expect(asked).toContain("That password isn&#39;t right.");
    expect(early.browser.tx).toBe(tx);
    await early.browser.post(at, { as: "member" });
    await early.browser.post(at, { email: "guest1@example.com", password: "x" });
    goesTo(early.browser.html);
    expect(early.browser.html).toContain("Done");
    // They joined with their own Garmin; the owner has none yet
    const settings = await ownerPage();
    await settings.send("/owner");
    expect(settings.html).toContain("Not connected");
    expect(settings.html).toContain("You and 1 more");
    // The owner's password still says it's the owner
    await owner.browser.post(at, { passphrase: PASSPHRASE });
    await owner.browser.post(at, { email: "owner@example.com", password: "x" });
    goesTo(owner.browser.html);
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

  it("too many wrong passwords, while only the owner can connect", async () => {
    const first = (await otherApps()).unknown.browser;
    let res!: Response;
    for (let i = 0; i < 5; i++) res = await first.post(at, { passphrase: "nope" });
    const locked = await seePage(res, flow, "Wrong passwords, only the owner");
    expect(locked).toContain("Try again in 15 minutes.");
    expect(locked).toContain("We don't know this app.");
  });

  it("too many wrong passwords", async () => {
    await invite();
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

  it("tells someone who logged out meanwhile", async () => {
    const token = await connectOwner();
    const me = new Browser(ip());
    await me.send(await signInLink(token));
    const hold = holdProfile("owner@example.com");
    const late = me.post("/signin", { email: "owner@example.com", password: "x" });
    await hold.waiting(1);
    const link = await signInLink(token);
    hold.release();
    const res = await late;
    expect(res.status).toBe(403);
    expect(await seePage(res, flow, "Logged out meanwhile")).toContain("logged out meanwhile");
    // Logging in after it works
    await me.send(link);
    const again = await me.post("/signin", { email: "owner@example.com", password: "x" });
    expect(await again.text()).toContain("Done. Go back to your chat.");
  });
});

describe("wrong passwords from everyone", () => {
  const flow = "Limits";
  beforeAll(() => fresh());

  it("says until when and what helps, and a new password does", async () => {
    const token = await connectOwner();
    const settings = await ownerPage();
    const early = (await otherApps()).unknown.browser;
    const guess = (from: Browser, passphrase = "nope") =>
      from.post("/owner", { action: "login", passphrase });
    for (let i = 0; i < 50; i++) await guess(new Browser(`192.0.2.${i}`));

    const said = "Locked for 24 hours, or until you change your own password.";
    const help = /Change my password<.*Cloudflare.*OWNER_PASSPHRASE.*Assistants stay connected/s;
    const sees = async (res: Response, step: string) => {
      const html = await seePage(res, flow, `Wrong passwords from everyone, ${step}`);
      expect(html).toContain(said);
      if (step !== "who") expect(html).toMatch(help);
      // Said once
      expect(html).not.toContain("I forgot it");
    };
    await sees(await guess(new Browser(ip()), PASSPHRASE), "settings");
    await sees(await early.post(at, { passphrase: PASSPHRASE }), "only the owner");
    await invite(settings);
    const { browser } = await visit("owner");
    await sees(await browser.post(at, { passphrase: PASSPHRASE }), "the owner");
    // Someone was invited since this page was opened
    await sees(await early.post(at, { passphrase: PASSPHRASE }), "who");

    // What's connected or open goes on
    expect(await stepsOf(token)).toBe(9000);
    expect(await (await settings.send("/owner")).text()).toContain("Your Garmin");

    await changeWorker({ OWNER_PASSPHRASE: "another" });
    expect((await guess(new Browser(ip()), "another")).status).toBe(303);
    expect(await stepsOf(token)).toBe(9000);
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
    for (const page of [
      "?see=garmin",
      "?see=disconnect",
      "?see=disconnected",
      "?see=family",
      "?see=updates",
      "?person=x",
      "?invite=x",
    ]) {
      expect(await (await new Browser(ip()).send(`/owner${page}`)).text()).toContain("passphrase");
    }
  });

  it("shows a list, and one thing at a time", async () => {
    const owner = await ownerPage();
    const see = async (path: string, step: string) =>
      seePage(await owner.send(`/owner${path}`), flow, step);
    expect(await see("", "2 List, new server")).toContain("Only you");
    expect(await see("?see=garmin", "3 Garmin, not connected")).not.toContain("Disconnect");
    await see("?see=family", "3 Family, nobody yet");
    await until(owner, "Up to date");
    expect(await see("?see=updates", "3 Updates")).toContain("You&#39;re up to date");

    const token = await connectOwner();
    await join("member@example.com", await invite(owner));
    await invite(owner);
    expect(await see("", "2 List")).toContain("You and 1 more");
    expect(await see("?see=garmin", "3 Garmin")).toContain("As Owner Runner.");
    await see("?see=disconnect", "4 Disconnect all assistants");
    await see("?see=disconnected", "5 All assistants disconnected");
    // Logged out of Garmin, the assistants are still connected
    await signInLink(token);
    expect(await see("?see=garmin", "3 Garmin, logged out")).toContain("Disconnect all assistants");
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

  it("closes, and asks for the password again", async () => {
    const owner = await ownerPage();
    expect(owner.html).toMatch(/value="logout".*Close settings/s);
    await ownerAction(owner, { action: "logout" });
    await owner.send("/owner");
    expect(owner.html).toContain('name="passphrase"');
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

  it("tells about a newer version without waiting for GitHub", async () => {
    fake.latestVersion = "99.0.0";
    let answer!: () => void;
    fake.github = new Promise((resolve) => (answer = resolve));
    await freshWorker();
    // Nothing is known yet, and the pages don't pretend it is
    const owner = await ownerPage();
    expect(owner.html).toContain(`Version ${pkg.version}`);
    const unknown = await seePage(
      await owner.send("/owner?see=updates"),
      flow,
      "3 Updates, new server",
    );
    expect(unknown).toContain(`You have version ${pkg.version}`);
    expect(unknown).not.toContain("up to date");
    answer();
    fake.github = undefined;
    await until(owner, "Version 99.0.0 is out");
    await seePage(await owner.send("/owner?see=updates"), flow, "3 Updates, newer version");
  });
});
