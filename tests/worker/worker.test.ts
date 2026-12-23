/**
 * The self-hosted Worker end to end in workerd (Miniflare): OAuth with the
 * owner passphrase, Garmin sign-in (and MFA, wrong account, one-time links)
 * against a fake Garmin that answers the Worker's outbound requests, the MCP
 * endpoint through a real MCP client, the owner page and household members.
 * No TOKEN_ENCRYPTION_KEY: the Worker runs on the key it generates.
 *
 * Run with `npm run test:worker` (bundles the Worker with wrangler first).
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_HOST_CAPABILITIES } from "../../src/tools/view.ts";

const ORIGIN = "http://localhost";
const PASSPHRASE = "a long owner passphrase for tests";
const REDIRECT = "https://client.example/callback";
const APP_HTML = "<!doctype html><title>stub app</title>";

// ── Fake Garmin ─────────────────────────────────────

/**
 * Garmin account per email: other@ is a second account, member@ a household
 * member, stranger@ someone without an invite; mfa@ (account 1) needs a code;
 * guest1@ to guest3@ are more people to invite.
 */
const profileId = (email: string) =>
  email.startsWith("other")
    ? 2
    : email.startsWith("member")
      ? 3
      : email.startsWith("stranger")
        ? 4
        : email.startsWith("guest")
          ? 10 + Number(email[5])
          : 1;
const NAMES: Record<number, string> = {
  1: "Owner Runner",
  3: "Member Runner",
  11: "Guest One",
  12: "Guest Two",
  13: "Guest Three",
};
/** Each account's steps, so tests can tell whose data a token reads */
const STEPS: Record<number, number> = { 1: 9000, 3: 5000 };
const garminCalls: string[] = [];
/** A profile name too large to send to the Durable Object: keeping the account then throws */
let oversizedProfileName = false;

/**
 * Sign-ins held at the profile request, the last Garmin call before the Worker
 * decides whose account it is: lets a test run another request in between.
 * `wrong:<email>` holds Garmin's answer to a wrong password instead.
 */
const profileHolds = new Map<
  string,
  { waiting: number; arrive: () => void; released: Promise<void> }
>();

function holdProfile(email: string) {
  let release!: () => void;
  const hold = {
    waiting: 0,
    arrive: () => {},
    released: new Promise<void>((r) => (release = r)),
  };
  profileHolds.set(email, hold);
  return {
    /** Resolves once `count` sign-ins wait at the hold */
    waiting: (count: number) =>
      new Promise<void>((resolve) => {
        hold.arrive = () => {
          if (hold.waiting >= count) resolve();
        };
        hold.arrive();
      }),
    release: () => {
      profileHolds.delete(email);
      release();
    },
  };
}
async function heldAt(key: string): Promise<void> {
  const hold = profileHolds.get(key);
  if (!hold) return;
  hold.waiting++;
  hold.arrive();
  await hold.released;
}
let ssoPassword = "";

const html = (body: string, status = 200) =>
  new Response(`<html><head>${body}</head></html>`, {
    status,
    headers: { "Content-Type": "text/html" },
  });
const csrf = `<input name="_csrf" value="csrf-1"/>`;
const success = (email: string) =>
  html(
    `<title>Success</title><a href="https://sso.garmin.com/sso/embed?ticket=ST-${encodeURIComponent(email)}">x</a>`,
  );

async function garmin(request: Request): Promise<Response> {
  const url = new URL(request.url);
  garminCalls.push(`${request.method} ${url.host}${url.pathname}`);
  if (url.host === "thegarth.s3.amazonaws.com") return new Response("", { status: 404 });
  if (url.host === "sso.garmin.com") {
    if (url.pathname === "/sso/embed") return html("<title>GAuth Embedded</title>");
    if (url.pathname === "/sso/signin" && request.method === "GET") {
      return html(`<title>Sign In</title>${csrf}`);
    }
    if (url.pathname === "/sso/signin") {
      const form = new URLSearchParams(await request.text());
      const email = form.get("username")!;
      ssoPassword = form.get("password")!;
      if (form.get("password") === "wrong") {
        await heldAt(`wrong:${email}`);
        return html(`<title>Sign In</title>${csrf}`);
      }
      if (email.startsWith("mfa")) return html(`<title>Enter MFA code</title>${csrf}`);
      return success(email);
    }
    if (url.pathname === "/sso/verifyMFA/loginEnterMfaCode") {
      const form = new URLSearchParams(await request.text());
      return form.get("mfa-code") === "123456"
        ? success("mfa@example.com")
        : html(`<title>Enter MFA code</title>${csrf}`);
    }
  }
  if (url.host === "connectapi.garmin.com") {
    if (url.pathname === "/oauth-service/oauth/preauthorized") {
      const email = url.searchParams.get("ticket")!.replace(/^ST-/, "");
      return new Response(`oauth_token=tok-${email}&oauth_token_secret=secret`);
    }
    if (url.pathname === "/oauth-service/oauth/exchange/user/2.0") {
      const token = /oauth_token="([^"]+)"/.exec(request.headers.get("Authorization") ?? "")?.[1];
      const email = decodeURIComponent(token ?? "").replace(/^tok-/, "");
      return Response.json({
        access_token: `acc-${email}`,
        token_type: "Bearer",
        refresh_token: "refresh",
        expires_in: 3600,
        refresh_token_expires_in: 7200,
      });
    }
    const email = (request.headers.get("Authorization") ?? "").replace(/^Bearer acc-/, "");
    if (url.pathname === "/userprofile-service/socialProfile") {
      await heldAt(email);
      const id = profileId(email);
      const fullName = oversizedProfileName ? "x".repeat(40_000_000) : (NAMES[id] ?? null);
      return Response.json({ profileId: id, displayName: "runner", fullName });
    }
    if (url.pathname.startsWith("/usersummary-service/stats/steps/daily/")) {
      const totalSteps = STEPS[profileId(email)] ?? 1;
      return Response.json([{ calendarDate: "2026-10-01", totalSteps, stepGoal: 8000 }]);
    }
    if (url.pathname === "/activitylist-service/activities/search/activities") {
      const activityName = `Run of account ${profileId(email)}`;
      return Response.json([
        { activityId: 1, activityName, startTimeLocal: "2026-10-01 08:00:00", distance: 5000 },
      ]);
    }
  }
  return new Response("not found", { status: 404 });
}

// ── Worker ──────────────────────────────────────────

let mf: Miniflare;
let options: ConstructorParameters<typeof Miniflare>[0];

beforeAll(async () => {
  const out = mkdtempSync(join(tmpdir(), "garmin-mcp-app-worker-"));
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", out, "--env", ""], {
    stdio: "pipe",
  });
  const assets = mkdtempSync(join(tmpdir(), "garmin-mcp-app-assets-"));
  writeFileSync(join(assets, "app.html"), APP_HTML);
  // The bundle is one ES module: no module rules needed
  const { modulesRules: _, ...workerOptions } = unstable_getMiniflareWorkerOptions(
    "wrangler.jsonc",
    "",
  ).workerOptions;
  // wrangler still describes the Worker in Miniflare 4's options
  options = convertV4MiniflareOptions({
    ...workerOptions,
    name: "garmin-mcp-app",
    modules: true,
    scriptPath: join(out, "index.js"),
    modulesRoot: out,
    bindings: { OWNER_PASSPHRASE: PASSPHRASE },
    assets: { ...workerOptions.assets!, directory: assets },
    outboundService: garmin,
  } as Parameters<typeof convertV4MiniflareOptions>[0]);
  await freshWorker();
}, 120_000);

/** Starts the Worker with nothing stored: no owner, no clients, no counters. */
async function freshWorker(): Promise<void> {
  await mf?.dispose();
  mf = new Miniflare(options);
  await mf.ready;
}

afterAll(() => mf?.dispose());

const fetchWorker = (input: string | URL, init?: RequestInit): Promise<Response> =>
  mf.dispatchFetch(new URL(input, ORIGIN), { redirect: "manual", ...init } as never) as never;

// ── OAuth helpers ───────────────────────────────────

const b64url = (b: Buffer) => b.toString("base64url");

let registrations = 0;

async function registerClient(): Promise<string> {
  const res = await fetchWorker("/register", {
    method: "POST",
    // Each from its own address: registrations are limited per IP
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": `198.18.0.${++registrations}`,
    },
    body: JSON.stringify({
      client_name: "Test Client",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Where the "Connected" page sends the browser: the app's callback, with the code. */
function goesTo(html: string): string {
  const url = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(html)?.[1];
  expect(url, html).toBeDefined();
  return url!.replaceAll("&amp;", "&");
}

/** A page's form state: the sign-in id and the cookie binding it to "this browser". */
class Browser {
  cookies = new Map<string, string>();
  tx = "";
  html = "";

  constructor(private ip = "203.0.113.1") {}

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetchWorker(path, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        "CF-Connecting-IP": this.ip,
      },
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";");
      const [k, v] = kv!.split("=");
      if (v) this.cookies.set(k!, v);
      else this.cookies.delete(k!);
    }
    if (res.headers.get("Content-Type")?.startsWith("text/html")) {
      this.html = await res.clone().text();
      this.tx = /name="tx" value="([^"]+)"/.exec(this.html)?.[1] ?? this.tx;
    }
    return res;
  }

  post(path: string, fields: Record<string, string>) {
    return this.send(path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tx: this.tx, ...fields }),
    });
  }
}

/** The Garmin account a switch page asks about. */
function accountAsked(html: string): string {
  return /name="account" value="([^"]+)"/.exec(html)![1]!;
}

async function startAuthorize(clientId: string, opts: { ip?: string } = {}) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const browser = new Browser(opts.ip);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-1",
    resource: `${ORIGIN}/mcp`,
  });
  const res = await browser.send(`/authorize?${params}`);
  expect(res.status).toBe(200);
  return { browser, verifier };
}

async function exchangeCode(clientId: string, location: string, verifier: string) {
  const code = new URL(location).searchParams.get("code")!;
  const res = await fetchWorker("/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: REDIRECT,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function mcpClient(accessToken: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (input, init) => fetchWorker(String(input), init),
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name: "worker-test", version: "0" });
  await client.connect(transport);
  return client;
}

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: { view?: string };
};

async function stepsOf(token: string): Promise<number> {
  const client = await mcpClient(token);
  const steps = (await client.callTool({
    name: "get-steps",
    arguments: { date: "2026-10-01" },
  })) as ToolResult;
  await client.close();
  expect(steps.isError, steps.content[0]?.text).toBeFalsy();
  return JSON.parse(steps.content[0]!.text)[0].totalSteps as number;
}

/** Signed in to the owner page. */
async function ownerPage(): Promise<Browser & { csrf(): string }> {
  const browser = new Browser("203.0.113.50");
  const res = await browser.send("/owner", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ action: "login", passphrase: PASSPHRASE }),
  });
  expect(res.status).toBe(303);
  await browser.send("/owner");
  return Object.assign(browser, {
    csrf: () => /name="csrf" value="([^"]+)"/.exec(browser.html)![1]!,
  });
}

async function ownerAction(browser: Browser & { csrf(): string }, fields: Record<string, string>) {
  const res = await browser.send("/owner", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: browser.csrf(), ...fields }),
  });
  return res;
}

/** A household member connects a new client: member path, optional invite, Garmin. */
async function memberConnect(email: string, invite = "", ip = "203.0.113.77") {
  const id = await registerClient();
  const { browser, verifier } = await startAuthorize(id, { ip });
  await browser.post("/authorize", { as: "member" });
  expect(browser.html).toContain('name="invite"');
  const step = await browser.post("/authorize", { invite });
  if (step.status !== 200) return { res: step, browser };
  const res = await browser.post("/authorize", { email, password: "pw-m" });
  if (res.status !== 200) return { res, browser };
  return { res, browser, token: await exchangeCode(id, goesTo(browser.html), verifier) };
}

// ── Tests (in order: they share the one vault) ──────

describe("self-hosted Worker", () => {
  let clientId: string;
  let accessToken: string;

  it("serves the landing page with the connector URL", async () => {
    const res = await fetchWorker("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(await res.text()).toContain(`${ORIGIN}/mcp`);
  });

  it("rejects MCP requests without a token, pointing at the resource metadata", async () => {
    const res = await fetchWorker("/mcp", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("oauth-protected-resource/mcp");
  });

  it("refuses a wrong passphrase and doesn't ask for Garmin", async () => {
    clientId = await registerClient();
    const { browser } = await startAuthorize(clientId);
    expect(browser.html).toContain("Test Client");
    expect(browser.html).toContain("(name not verified)");
    expect(browser.html).toContain("client.example");
    // Not a chat app's own callback: the page says so
    expect(browser.html).toContain("client.example isn't a chat app this server knows");
    const res = await browser.post("/authorize", { passphrase: "nope" });
    expect(res.status).toBe(400);
    expect(browser.html).toContain("password isn&#39;t right");
    expect(browser.html).not.toContain('name="password"');
  });

  it("refuses to continue a sign-in from another browser", async () => {
    const { browser } = await startAuthorize(clientId);
    browser.cookies.clear();
    const res = await browser.post("/authorize", { passphrase: PASSPHRASE });
    expect(res.status).toBe(400);
    expect(browser.html).toContain("another browser");
  });

  it("connects with passphrase + Garmin MFA sign-in and redirects with a code", async () => {
    const { browser, verifier } = await startAuthorize(clientId);
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    expect(browser.html).toContain('name="password"');
    const login = await browser.post("/authorize", {
      email: "mfa@example.com",
      password: "pw-1",
    });
    // Browsers check form-action at every redirect after a form post, and an app's return page may redirect again
    expect(login.headers.get("Content-Security-Policy")).toContain("form-action 'self';");
    expect(browser.html).toContain('name="code"');
    const res = await browser.post("/authorize", { code: "123456" });
    expect(res.status).toBe(200);
    const location = goesTo(browser.html);
    expect(location.startsWith(REDIRECT)).toBe(true);
    expect(new URL(location).searchParams.get("state")).toBe("state-1");
    accessToken = await exchangeCode(clientId, location, verifier);
  });

  it("serves tools, the app and Garmin data over MCP", async () => {
    const client = await mcpClient(accessToken);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("get-daily-briefing");
    const app = await client.readResource({ uri: "ui://garmin-mcp-app/app.html" });
    expect((app.contents[0] as { text: string }).text).toBe(APP_HTML);
    const auth = (await client.callTool({ name: "garmin-check-auth" })) as ToolResult;
    expect(JSON.parse(auth.content[0]!.text)).toEqual({ authenticated: true });
    const steps = (await client.callTool({
      name: "get-steps",
      arguments: { date: "2026-10-01" },
    })) as ToolResult;
    expect(steps.isError).toBeFalsy();
    expect(JSON.parse(steps.content[0]!.text)[0].totalSteps).toBe(9000);
    expect(steps.structuredContent?.view).toBe("steps");
    await client.close();
  });

  it("leaves the view out for Claude Code only", async () => {
    // What Claude Code sends: its capabilities ride with each request (2026-07-28)
    const call = async (name: string, clientCapabilities: Record<string, unknown>) => {
      const res = await fetchWorker("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/call",
          "Mcp-Name": "get-steps",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "get-steps",
            arguments: { date: "2026-10-01" },
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name, version: "2.1.322" },
              "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
            },
          },
        }),
      });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      const json = text.startsWith("{") ? text : text.slice(text.indexOf("data: ") + 6);
      return (JSON.parse(json) as { result: ToolResult }).result;
    };

    const claudeCode = await call("claude-code", { roots: { listChanged: true } });
    expect(claudeCode.structuredContent).toBeUndefined();
    expect(JSON.parse(claudeCode.content[0]!.text)[0].totalSteps).toBe(9000);

    // Everyone else keeps it, whether or not they announce the app
    const other = await call("some-other-client", { roots: { listChanged: true } });
    expect(other.structuredContent?.view).toBe("steps");
    const host = await call("claude-ai", APP_HOST_CAPABILITIES);
    expect(host.structuredContent?.view).toBe("steps");
  });

  it("a second client connects with the passphrase alone", async () => {
    const before = garminCalls.length;
    const id = await registerClient();
    const { browser, verifier } = await startAuthorize(id);
    const res = await browser.post("/authorize", { passphrase: PASSPHRASE });
    expect(res.status).toBe(200);
    expect(garminCalls.slice(before).filter((c) => c.includes("sso."))).toEqual([]);
    await exchangeCode(id, goesTo(browser.html), verifier);
  });

  it("when Garmin's sign-in is gone, tools answer with the app's form and a one-time link", async () => {
    const client = await mcpClient(accessToken);
    await client.callTool({ name: "garmin-logout" });
    const steps = (await client.callTool({
      name: "get-steps",
      arguments: { date: "2026-10-01" },
    })) as ToolResult;
    expect(steps.isError).toBe(true);
    expect(steps.structuredContent?.view).toBe("steps");
    const body = JSON.parse(steps.content[0]!.text) as { code: string; signInUrl: string };
    expect(body.code).toBe("not_authenticated");
    expect(body.signInUrl).toMatch(/^http:\/\/localhost\/signin\?t=/);

    // Another account can't take over, and a link offers no switch
    const intruder = new Browser();
    await intruder.send(body.signInUrl);
    const rejected = await intruder.post("/signin", { email: "other@example.com", password: "x" });
    expect(rejected.status).toBe(403);
    expect(intruder.html).toContain("another Garmin account");
    expect(intruder.html).not.toContain('name="switch"');

    // Opening the link (a preview, a reload) doesn't use it up
    const link = body.signInUrl;
    expect((await new Browser().send(link)).status).toBe(200);
    const owner = new Browser();
    await owner.send(link);
    const wrong = await owner.post("/signin", { email: "owner@example.com", password: "wrong" });
    expect(wrong.status).toBe(400);
    expect(owner.html).toContain("Garmin didn&#39;t accept");
    const ok = await owner.post("/signin", { email: "owner@example.com", password: "pw-2" });
    expect(ok.status).toBe(200);
    expect(owner.html).toContain("Signed in to Garmin");

    // Signing in used it up
    expect((await new Browser().send(link)).status).toBe(410);

    const steps2 = (await client.callTool({
      name: "get-steps",
      arguments: { date: "2026-10-01" },
    })) as ToolResult;
    expect(steps2.isError).toBeFalsy();
    await client.close();
  });

  it("signs in through the app with an encrypted password", async () => {
    const client = await mcpClient(accessToken);
    await client.callTool({ name: "garmin-logout" });
    const key = (await client.callTool({ name: "garmin-get-login-key" })) as ToolResult;
    const publicKey = JSON.parse(key.content[0]!.text).publicKey as string;
    const der = Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0));
    const pub = await crypto.subtle.importKey(
      "spki",
      der,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, new TextEncoder().encode("pw-app")),
    );
    const login = (await client.callTool({
      name: "garmin-login",
      arguments: {
        email: "owner@example.com",
        encryptedPassword: btoa(String.fromCharCode(...ct)),
      },
    })) as ToolResult;
    expect(JSON.parse(login.content[0]!.text)).toEqual({ status: "success" });
    expect(ssoPassword).toBe("pw-app");
    const auth = (await client.callTool({ name: "garmin-check-auth" })) as ToolResult;
    expect(JSON.parse(auth.content[0]!.text)).toEqual({ authenticated: true });
    await client.close();
  });

  it("lets the app's MFA form take another code after a mistyped one", async () => {
    const client = await mcpClient(accessToken);
    await client.callTool({ name: "garmin-logout" });
    const key = (await client.callTool({ name: "garmin-get-login-key" })) as ToolResult;
    const publicKey = JSON.parse(key.content[0]!.text).publicKey as string;
    const pub = await crypto.subtle.importKey(
      "spki",
      Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)),
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"],
    );
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, new TextEncoder().encode("pw-mfa")),
    );
    const login = (await client.callTool({
      name: "garmin-login",
      arguments: { email: "mfa@example.com", encryptedPassword: btoa(String.fromCharCode(...ct)) },
    })) as ToolResult;
    expect(JSON.parse(login.content[0]!.text)).toEqual({ status: "needs_mfa" });
    const wrong = (await client.callTool({
      name: "garmin-submit-mfa",
      arguments: { code: "000000" },
    })) as ToolResult;
    expect(wrong.content[0]!.text).not.toContain("expired");
    const right = (await client.callTool({
      name: "garmin-submit-mfa",
      arguments: { code: "123456" },
    })) as ToolResult;
    expect(right.isError).toBeFalsy();
    const auth = (await client.callTool({ name: "garmin-check-auth" })) as ToolResult;
    expect(JSON.parse(auth.content[0]!.text)).toEqual({ authenticated: true });
    await client.close();
  });

  it("locks the passphrase after 5 failures, for that client only", async () => {
    const { browser } = await startAuthorize(clientId, { ip: "198.51.100.7" });
    for (let i = 0; i < 5; i++) await browser.post("/authorize", { passphrase: "nope" });
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    expect(browser.html).toContain("Too many wrong tries");
    // The owner, elsewhere, still gets in (another client: a new grant replaces the old one)
    const owner = await startAuthorize(await registerClient());
    expect((await owner.browser.post("/authorize", { passphrase: PASSPHRASE })).status).toBe(200);
    goesTo(owner.browser.html);
  });

  it("the owner page needs the password", async () => {
    const anon = new Browser();
    await anon.send("/owner");
    expect(anon.html).toContain('name="passphrase"');
    expect(anon.html).not.toContain("Household");
    const wrong = await anon.send("/owner", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ action: "login", passphrase: "nope" }),
    });
    expect(wrong.status).toBe(400);
    // Without a session, actions go nowhere
    const forged = await anon.send("/owner", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ action: "invite", csrf: "x" }),
    });
    expect(forged.status).toBe(303);
    const owner = await ownerPage();
    expect(owner.html).toContain("Connected as Owner Runner");
    expect(owner.html).toContain("Invite someone");
    // A wrong form token is ignored
    const bad = await owner.send("/owner", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ action: "invite", csrf: "wrong" }),
    });
    expect(bad.headers.get("Location")).toBe("/owner");
  });

  let memberToken: string;
  let inviteCode: string;

  it("a household member joins with an invite and their own Garmin, and sees only their data", async () => {
    const owner = await ownerPage();
    const res = await ownerAction(owner, { action: "invite" });
    expect(res.headers.get("Location")).toMatch(/^\/owner\?new=/);
    await owner.send(res.headers.get("Location")!);
    inviteCode = /\/join\?code=([A-Z0-9]{8})/.exec(owner.html)![1]!;
    expect(owner.html).toContain("Copy message");

    const join = new Browser();
    await join.send(`/join?code=${inviteCode}`);
    expect(join.html).toContain("Owner Runner invited you");
    expect(join.html).toContain(`${inviteCode.slice(0, 4)}-${inviteCode.slice(4)}`);

    // A wrong code counts as a failed try
    const wrong = await memberConnect("member@example.com", "AAAA-BBBB");
    expect(wrong.res.status).toBe(400);
    expect(wrong.browser.html).toContain("invite code isn&#39;t valid");

    const joined = await memberConnect("member@example.com", inviteCode.toLowerCase());
    expect(joined.res.status).toBe(200);
    memberToken = joined.token!;
    expect(await stepsOf(memberToken)).toBe(5000);
    expect(await stepsOf(accessToken)).toBe(9000);
  });

  it("a briefing kept in memory answers only the person it was made for", async () => {
    for (const [token, account] of [
      [accessToken, 1],
      [memberToken, 3],
    ] as const) {
      const client = await mcpClient(token);
      const briefing = (await client.callTool({
        name: "get-daily-briefing",
        arguments: { date: "2026-10-01" },
      })) as ToolResult;
      await client.close();
      expect(JSON.parse(briefing.content[0]!.text).lastActivity.name).toBe(`Run of account ${account}`);
    }
  });

  it("an invite works once; members reconnect with Garmin alone; strangers can't", async () => {
    expect((await new Browser().send(`/join?code=${inviteCode}`)).status).toBe(410);
    const again = await memberConnect("stranger@example.com", inviteCode);
    expect(again.res.status).toBe(400);

    const back = await memberConnect("member@example.com");
    expect(back.res.status).toBe(200);
    expect(await stepsOf(back.token!)).toBe(5000);

    const stranger = await memberConnect("stranger@example.com");
    expect(stranger.res.status).toBe(403);
    expect(stranger.browser.html).toContain("hasn&#39;t joined");

    // The owner's Garmin account on the member path is the owner
    const ownerViaGarmin = await memberConnect("owner@example.com");
    expect(ownerViaGarmin.res.status).toBe(200);
    expect(await stepsOf(ownerViaGarmin.token!)).toBe(9000);
  });

  it("a member's expired Garmin sign-in renews through a link to their own vault", async () => {
    const client = await mcpClient(memberToken);
    await client.callTool({ name: "garmin-logout" });
    const steps = (await client.callTool({
      name: "get-steps",
      arguments: { date: "2026-10-01" },
    })) as ToolResult;
    await client.close();
    const link = (JSON.parse(steps.content[0]!.text) as { signInUrl: string }).signInUrl;
    // The owner still has their data
    expect(await stepsOf(accessToken)).toBe(9000);
    const wrongAccount = new Browser();
    await wrongAccount.send(link);
    expect(
      (await wrongAccount.post("/signin", { email: "owner@example.com", password: "x" })).status,
    ).toBe(403);
    const member = new Browser();
    await member.send(link);
    expect(
      (await member.post("/signin", { email: "member@example.com", password: "x" })).status,
    ).toBe(200);
    expect(await stepsOf(memberToken)).toBe(5000);

    // The owner's link: a member's Garmin account can't become the owner's
    const owner = await mcpClient(accessToken);
    await owner.callTool({ name: "garmin-logout" });
    const ownerSteps = (await owner.callTool({
      name: "get-steps",
      arguments: { date: "2026-10-01" },
    })) as ToolResult;
    await owner.close();
    const ownerLink = (JSON.parse(ownerSteps.content[0]!.text) as { signInUrl: string }).signInUrl;
    const taken = new Browser();
    await taken.send(ownerLink);
    expect(
      (await taken.post("/signin", { email: "member@example.com", password: "x" })).status,
    ).toBe(403);
    expect(taken.html).toContain("belongs to Member Runner");
    expect(await stepsOf(memberToken)).toBe(5000);
    const back = new Browser();
    await back.send(ownerLink);
    expect((await back.post("/signin", { email: "owner@example.com", password: "x" })).status).toBe(
      200,
    );
    expect(await stepsOf(accessToken)).toBe(9000);
  });

  it("removing a member deletes their sign-in and disconnects their apps", async () => {
    const owner = await ownerPage();
    expect(owner.html).toContain("Member Runner");
    const id =
      /name="action" value="remove-ask"><input type="hidden" name="id" value="([^"]+)"/.exec(
        owner.html,
      )![1]!;
    const ask = await ownerAction(owner, { action: "remove-ask", id });
    expect(ask.status).toBe(200);
    expect(owner.html).toContain("Remove Member Runner?");
    await ownerAction(owner, { action: "remove", id });
    await owner.send("/owner");
    expect(owner.html).not.toContain("Member Runner");

    const res = await fetchWorker("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${memberToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
    // Joining again needs a new invite
    expect((await memberConnect("member@example.com")).res.status).toBe(403);
    expect(await stepsOf(accessToken)).toBe(9000);
  });

  it("the owner can switch the server to another Garmin account", async () => {
    const client = await mcpClient(accessToken);
    await client.callTool({ name: "garmin-logout" });
    await client.close();
    const { browser, verifier } = await startAuthorize(clientId);
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    await browser.post("/authorize", { email: "other@example.com", password: "pw-3" });
    expect(browser.html).toContain('name="switch"');
    // The password form sent again isn't an answer to this question
    await browser.post("/authorize", { email: "other@example.com", password: "pw-3" });
    expect(browser.html).toContain('name="switch"');
    const res = await browser.post("/authorize", {
      switch: "yes",
      account: accountAsked(browser.html),
    });
    expect(res.status).toBe(200);
    const token = await exchangeCode(clientId, goesTo(browser.html), verifier);
    const client2 = await mcpClient(token);
    const auth = (await client2.callTool({ name: "garmin-check-auth" })) as ToolResult;
    expect(JSON.parse(auth.content[0]!.text)).toEqual({ authenticated: true });
    await client2.close();
  });

  /** The owner page's id for the member shown with this name. */
  function memberId(ownerHtml: string, name: string): string {
    const row = ownerHtml.slice(ownerHtml.indexOf(`<strong>${name}</strong>`));
    return /name="action" value="remove-ask"><input type="hidden" name="id" value="([^"]+)"/.exec(
      row,
    )![1]!;
  }

  async function invite(): Promise<string> {
    const owner = await ownerPage();
    const res = await ownerAction(owner, { action: "invite" });
    await owner.send(res.headers.get("Location")!);
    return /\/join\?code=([A-Z0-9]{8})/.exec(owner.html)![1]!;
  }

  /** A one-time sign-in link, from a tool call after logging out of Garmin. */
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

  it("a member removed while their sign-in link is in use keeps no Garmin sign-in", async () => {
    const joined = await memberConnect("guest3@example.com", await invite(), "203.0.113.83");
    expect(joined.res.status).toBe(200);
    const link = await signInLink(joined.token!);

    const tab = new Browser("203.0.113.83");
    await tab.send(link);
    const hold = holdProfile("guest3@example.com");
    const signingIn = tab.post("/signin", { email: "guest3@example.com", password: "x" });
    await hold.waiting(1);

    const owner = await ownerPage();
    await ownerAction(owner, { action: "remove", id: memberId(owner.html, "Guest Three") });
    await owner.send("/owner");
    expect(owner.html).not.toContain("Guest Three");
    hold.release();

    expect((await signingIn).status).toBe(403);
  });

  /** A new access token for the owner, who is signed in to Garmin already. */
  async function ownerToken(): Promise<string> {
    const { browser, verifier } = await startAuthorize(clientId);
    const res = await browser.post("/authorize", { passphrase: PASSPHRASE });
    expect(res.status).toBe(200);
    return exchangeCode(clientId, goesTo(browser.html), verifier);
  }

  it("a one-time sign-in link completes one sign-in, even in two tabs at once", async () => {
    const link = await signInLink(await ownerToken());
    const tabs = [new Browser("203.0.113.84"), new Browser("203.0.113.85")];
    for (const tab of tabs) await tab.send(link);
    const hold = holdProfile("other@example.com");
    const signingIn = tabs.map((tab) =>
      tab.post("/signin", { email: "other@example.com", password: "x" }),
    );
    await hold.waiting(2);
    hold.release();

    const statuses = (await Promise.all(signingIn)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 410]);
  });

  it("a sign-in form sent twice at once completes one sign-in", async () => {
    const link = await signInLink(await ownerToken());
    const tab = new Browser("203.0.113.86");
    await tab.send(link);
    const hold = holdProfile("other@example.com");
    const sends = [1, 2].map(() =>
      tab.post("/signin", { email: "other@example.com", password: "x" }),
    );
    await hold.waiting(2);
    hold.release();

    const statuses = (await Promise.all(sends)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 410]);
  });

  it("a sign-in that fails unexpectedly leaves its link usable", async () => {
    const link = await signInLink(await ownerToken());
    const failing = new Browser("203.0.113.87");
    await failing.send(link);
    oversizedProfileName = true;
    try {
      const res = await failing.post("/signin", { email: "other@example.com", password: "x" });
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      oversizedProfileName = false;
    }

    const retry = new Browser("203.0.113.88");
    await retry.send(link);
    expect(
      (await retry.post("/signin", { email: "other@example.com", password: "x" })).status,
    ).toBe(200);
  });

  it("an invite used by two people at once admits only one", async () => {
    // The tests above used up the server's Garmin logins for these 15 minutes
    await freshWorker();
    const code = await invite();
    const holds = [holdProfile("guest1@example.com"), holdProfile("guest2@example.com")];
    const joining = [
      memberConnect("guest1@example.com", code, "203.0.113.81"),
      memberConnect("guest2@example.com", code, "203.0.113.82"),
    ];
    await Promise.all(holds.map((h) => h.waiting(1)));
    for (const h of holds) h.release();

    const statuses = (await Promise.all(joining)).map((j) => j.res.status).sort();
    expect(statuses).toEqual([200, 403]);
    const owner = await ownerPage();
    expect(["Guest One", "Guest Two"].filter((name) => owner.html.includes(name))).toHaveLength(1);
  });
});

describe("sign-in limits", () => {
  beforeAll(freshWorker, 60_000);

  const logins = () => garminCalls.filter((c) => c === "POST sso.garmin.com/sso/signin").length;
  /** How many Garmin logins `run` made. */
  async function loginsDuring(run: () => Promise<unknown>): Promise<number> {
    const before = logins();
    await run();
    return logins() - before;
  }
  const guess = (tab: Browser, path: string) =>
    tab.post(path, { email: "victim@example.com", password: "wrong" });
  /** A sign-in at the Garmin step without a password or an invite, as anyone can open. */
  async function stranger(client: string, ip: string): Promise<Browser> {
    const { browser } = await startAuthorize(client, { ip });
    await browser.post("/authorize", { as: "member" });
    await browser.post("/authorize", { invite: "" });
    expect(browser.html).toContain('name="password"');
    return browser;
  }

  /** A fresh server whose owner signed in and out of Garmin: their one-time link. */
  async function ownerLink(): Promise<string> {
    await freshWorker();
    const id = await registerClient();
    const { browser, verifier } = await startAuthorize(id);
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    await browser.post("/authorize", { email: "owner@example.com", password: "x" });
    const token = await exchangeCode(id, goesTo(browser.html), verifier);
    const client = await mcpClient(token);
    await client.callTool({ name: "garmin-logout" });
    const steps = (await client.callTool({
      name: "get-steps",
      arguments: { date: "2026-10-01" },
    })) as ToolResult;
    await client.close();
    return (JSON.parse(steps.content[0]!.text) as { signInUrl: string }).signInUrl;
  }

  it("makes 5 Garmin logins per sign-in, also for guesses sent together", async () => {
    const tab = await stranger(await registerClient(), "203.0.113.101");
    const made = await loginsDuring(() =>
      Promise.all(Array.from({ length: 9 }, () => guess(tab, "/authorize"))),
    );
    expect(made).toBe(5);
    // For the right password too
    expect((await tab.post("/authorize", { email: "x@example.com", password: "x" })).status).toBe(
      429,
    );
  });

  it("a wrong password answered late doesn't undo a step made meanwhile", async () => {
    const tab = await stranger(await registerClient(), "203.0.113.106");
    const hold = holdProfile("wrong:mfa@example.com");
    const late = tab.post("/authorize", { email: "mfa@example.com", password: "wrong" });
    await hold.waiting(1);
    await tab.post("/authorize", { email: "mfa@example.com", password: "x" });
    expect(tab.html).toContain('name="code"');
    hold.release();
    await late;
    // The late answer's page is the step the sign-in is at
    expect(tab.html).toContain('name="code"');
    // A password form sent again now isn't a wrong code
    const before = garminCalls.length;
    const stale = await tab.post("/authorize", { email: "mfa@example.com", password: "x" });
    expect(stale.status).toBe(200);
    expect(tab.html).toContain('name="code"');
    expect(garminCalls.length).toBe(before);
    // The code gets past Garmin; without an invite this account can't join
    expect((await tab.post("/authorize", { code: "123456" })).status).toBe(403);
  });

  it("an account refused late doesn't end a sign-in that got further meanwhile", async () => {
    const tab = await stranger(await registerClient(), "203.0.113.108");
    const hold = holdProfile("stranger@example.com");
    const late = tab.post("/authorize", { email: "stranger@example.com", password: "x" });
    await hold.waiting(1);
    await tab.post("/authorize", { email: "mfa@example.com", password: "x" });
    expect(tab.html).toContain('name="code"');
    hold.release();
    await late;
    expect(tab.html).toContain('name="code"');
    // Still there: the code gets past Garmin, and this account can't join either
    expect((await tab.post("/authorize", { code: "123456" })).status).toBe(403);
    expect(tab.html).toContain("hasn&#39;t joined");
  });

  it("an old copy of the switch page can't approve the account signed in with since", async () => {
    await freshWorker();
    const id = await registerClient();
    const first = await startAuthorize(id);
    await first.browser.post("/authorize", { passphrase: PASSPHRASE });
    await first.browser.post("/authorize", { email: "owner@example.com", password: "x" });
    const token = await exchangeCode(id, goesTo(first.browser.html), first.verifier);
    const client = await mcpClient(token);
    await client.callTool({ name: "garmin-logout" });
    await client.close();

    const { browser } = await startAuthorize(id);
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    await browser.post("/authorize", { email: "other@example.com", password: "x" });
    const old = accountAsked(browser.html);
    await browser.post("/authorize", { switch: "no", account: old });
    await browser.post("/authorize", { email: "stranger@example.com", password: "x" });
    await browser.post("/authorize", { switch: "yes", account: old });
    expect(accountAsked(browser.html)).not.toBe(old);
    await browser.post("/authorize", { switch: "yes", account: accountAsked(browser.html) });
    goesTo(browser.html);
  });

  it("makes 5 Garmin logins per one-time link, however many tabs open it", async () => {
    const link = await ownerLink();
    const tabs = ["203.0.113.102", "203.0.113.103", "203.0.113.104"].map((ip) => new Browser(ip));
    for (const tab of tabs) await tab.send(link);
    const made = await loginsDuring(async () => {
      for (let i = 0; i < 3; i++) await Promise.all(tabs.map((tab) => guess(tab, "/signin")));
    });
    expect(made).toBe(5);
    const another = new Browser("203.0.113.105");
    await another.send(link);
    expect((await guess(another, "/signin")).status).toBe(429);
  });

  it("a wrong password answered after the sign-in finished says it's over", async () => {
    await freshWorker();
    const { browser } = await startAuthorize(await registerClient());
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    const hold = holdProfile("wrong:owner@example.com");
    const late = browser.post("/authorize", { email: "owner@example.com", password: "wrong" });
    await hold.waiting(1);
    await browser.post("/authorize", { email: "owner@example.com", password: "x" });
    goesTo(browser.html);
    hold.release();
    await late;
    expect(browser.html).toContain("expired");
    expect(browser.html).not.toContain('name="password"');
  });

  it("a click too many doesn't take the link from the login still running", async () => {
    const link = await ownerLink();
    const tab = new Browser("203.0.113.107");
    await tab.send(link);
    for (let i = 0; i < 4; i++) await guess(tab, "/signin");
    const hold = holdProfile("owner@example.com");
    const fifth = tab.post("/signin", { email: "owner@example.com", password: "x" });
    await hold.waiting(1);
    expect((await guess(tab, "/signin")).status).toBe(429);
    hold.release();
    expect((await fifth).status).toBe(200);
  });

  it("stops strangers' Garmin logins from many addresses, but not the owner's", async () => {
    await freshWorker();
    const id = await registerClient();
    const made = await loginsDuring(async () => {
      for (let i = 0; i < 6; i++) {
        const tab = await stranger(id, `203.0.113.${110 + i}`);
        let last!: Response;
        for (let j = 0; j < 5; j++) last = await guess(tab, "/authorize");
        if (i < 4) continue;
        expect(last.status).toBe(429);
        expect(Number(last.headers.get("Retry-After"))).toBeGreaterThan(0);
        expect(tab.html).toContain("Too many Garmin sign-ins");
      }
    });
    expect(made).toBe(20);
    const { browser } = await startAuthorize(id);
    await browser.post("/authorize", { passphrase: PASSPHRASE });
    await browser.post("/authorize", { email: "owner@example.com", password: "x" });
    goesTo(browser.html);
  });

  it("counts a visit before fetching the client's metadata URL", async () => {
    const fetched = () => garminCalls.filter((c) => c.includes("metadata.example")).length;
    const visit = (n: number) =>
      new Browser("203.0.113.120").send(
        `/authorize?${new URLSearchParams({
          response_type: "code",
          client_id: `https://metadata.example/client-${n}.json`,
          redirect_uri: REDIRECT,
          code_challenge: "x".repeat(43),
          code_challenge_method: "S256",
        })}`,
      );
    for (let n = 0; n < 25; n++) await visit(n);
    expect(fetched()).toBe(20);
  });

  it("answers a bad request itself instead of redirecting to any registered address", async () => {
    const register = async (redirect: string, ip: string) => {
      const res = await fetchWorker("/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
        body: JSON.stringify({
          client_name: "x",
          redirect_uris: [redirect],
          token_endpoint_auth_method: "none",
        }),
      });
      return ((await res.json()) as { client_id: string }).client_id;
    };
    const bad = async (redirect: string, ip: string) =>
      new Browser(ip).send(
        `/authorize?${new URLSearchParams({
          response_type: "code",
          client_id: await register(redirect, ip),
          redirect_uri: redirect,
          // PKCE is missing
        })}`,
      );
    const elsewhere = await bad(REDIRECT, "203.0.113.121");
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.headers.get("Location")).toBeNull();
    // Not the callback the sign-in page would call known
    const almost = await bad("https://claude.ai/api/mcp/auth_callback?to=x", "203.0.113.123");
    expect(almost.status).toBe(400);
    for (const local of ["http://127.0.0.2:8765/callback", "https://localhost:8765/callback"]) {
      expect((await bad(local, "203.0.113.124")).headers.get("Location"), local).toContain(local);
    }
    const claude = await bad("https://claude.ai/api/mcp/auth_callback", "203.0.113.122");
    expect(claude.status).toBe(302);
    expect(claude.headers.get("Location")).toContain("https://claude.ai/api/mcp/auth_callback?");
  });

  it("limits client registrations, per address and in all", async () => {
    await freshWorker();
    const register = async (ip: string, times: number) => {
      const statuses: number[] = [];
      for (let i = 0; i < times; i++) {
        const res = await fetchWorker("/register", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
          body: JSON.stringify({ client_name: "Spam", redirect_uris: [REDIRECT] }),
        });
        statuses.push(res.status);
      }
      return statuses;
    };
    expect(await register("192.0.2.9", 11)).toEqual([...Array(10).fill(201), 429]);
    expect(await register("192.0.2.10", 6)).toEqual([...Array(5).fill(201), 429]);
  });

  it("answers a post that isn't a form", async () => {
    for (const path of ["/authorize", "/signin", "/owner"]) {
      const res = await fetchWorker(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(res.status, path).toBe(400);
    }
  });

  it("moves plain HTTP to HTTPS", async () => {
    const res = await fetchWorker("http://garmin.example.workers.dev/owner?x=1");
    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://garmin.example.workers.dev/owner?x=1");
  });
});
