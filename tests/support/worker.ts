/**
 * The self-hosted Worker in workerd (Miniflare), and a chat app and a browser
 * that connect to it. Garmin's answers come from the test. Bundles the Worker
 * with wrangler first.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  StreamableHTTPClientTransport,
  type ClientOptions,
} from "@modelcontextprotocol/client";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
import { expect } from "vitest";

export const ORIGIN = "http://localhost";
export const PASSPHRASE = "a long owner passphrase for tests";
export const REDIRECT = "https://client.example/callback";

let mf: Miniflare;
let makeOptions: (bindings: Record<string, string>) => ConstructorParameters<typeof Miniflare>[0];

/** Bundles and starts the Worker; `assets` is the folder with app.html. */
export async function startWorker(
  garmin: (request: Request) => Promise<Response>,
  assets: string,
): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), "garmin-mcp-app-worker-"));
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", out, "--env", ""], {
    stdio: "pipe",
  });
  // The bundle is one ES module: no module rules needed
  const { modulesRules: _, ...workerOptions } = unstable_getMiniflareWorkerOptions(
    "wrangler.jsonc",
    "",
  ).workerOptions;
  // wrangler still describes the Worker in Miniflare 4's options
  makeOptions = (bindings) =>
    convertV4MiniflareOptions({
      ...workerOptions,
      name: "garmin-mcp-app",
      modules: true,
      scriptPath: join(out, "index.js"),
      modulesRoot: out,
      bindings,
      assets: { ...workerOptions.assets!, directory: assets },
      outboundService: garmin,
    } as Parameters<typeof convertV4MiniflareOptions>[0]);
  await freshWorker();
}

/** Starts the Worker with nothing stored: no owner, no clients, no counters. */
export async function freshWorker(bindings?: Record<string, string>): Promise<void> {
  await stopWorker();
  mf = new Miniflare(makeOptions({ OWNER_PASSPHRASE: PASSPHRASE, ...bindings }));
  await mf.ready;
}

/** The same server after its owner changed something in Cloudflare: what's stored stays. */
export async function changeWorker(bindings: Record<string, string>): Promise<void> {
  await mf.setOptions(makeOptions({ OWNER_PASSPHRASE: PASSPHRASE, ...bindings }));
}

export const stopWorker = async (): Promise<void> => mf?.dispose();

export const fetchWorker = (input: string | URL, init?: RequestInit): Promise<Response> =>
  mf.dispatchFetch(new URL(input, ORIGIN), { redirect: "manual", ...init } as never) as never;

// ── OAuth helpers ───────────────────────────────────

const b64url = (b: Buffer) => b.toString("base64url");

let registrations = 0;

export async function registerClient(redirect = REDIRECT, name = "Test Client"): Promise<string> {
  const res = await fetchWorker("/register", {
    method: "POST",
    // Each from its own address: registrations are limited per IP
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": `198.18.0.${++registrations}`,
    },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Where the "Connected" page sends the browser: the app's callback, with the code. */
export function goesTo(html: string): string {
  const url = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(html)?.[1];
  expect(url, html).toBeDefined();
  return url!.replaceAll("&amp;", "&");
}

/** A page's form state: the sign-in id and the cookie binding it to "this browser". */
export class Browser {
  cookies = new Map<string, string>();
  /** The cookies browsers leave out when another site's link leads here */
  private strict = new Set<string>();
  tx = "";
  html = "";

  constructor(private ip = "203.0.113.1") {}

  /** `from`: "elsewhere" when another site, such as the assistant's, leads here */
  async send(path: string, init: RequestInit = {}, from?: "elsewhere"): Promise<Response> {
    const cookies = [...this.cookies].filter(([k]) => !from || !this.strict.has(k));
    const res = await fetchWorker(path, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        Cookie: cookies.map(([k, v]) => `${k}=${v}`).join("; "),
        "CF-Connecting-IP": this.ip,
      },
    });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";");
      const [k, v] = kv!.split("=");
      if (v) this.cookies.set(k!, v);
      else this.cookies.delete(k!);
      if (/SameSite=Strict/.test(c)) this.strict.add(k!);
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
export function accountAsked(html: string): string {
  return /name="account" value="([^"]+)"/.exec(html)![1]!;
}

/**
 * A visit to connect an app, with the first question (did you set this up, or
 * were you invited?) answered; `as: null` stays on it. While only the owner can
 * connect it isn't asked: the first page is the one for their password.
 */
export async function startAuthorize(
  clientId: string,
  opts: { ip?: string; as?: "owner" | "member" | null; redirect?: string; browser?: Browser } = {},
) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const browser = opts.browser ?? new Browser(opts.ip);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: opts.redirect ?? REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-1",
    resource: `${ORIGIN}/mcp`,
  });
  const res = await browser.send(`/authorize?${params}`, {}, "elsewhere");
  expect(res.status).toBe(200);
  const { as = "owner" } = opts;
  if (as === "member") expect(browser.html).toContain("Yes, I was invited");
  if (as && browser.html.includes('name="as"')) await browser.post("/authorize", { as });
  return { browser, verifier, res };
}

const askForToken = (fields: Record<string, string>) =>
  fetchWorker("/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ resource: `${ORIGIN}/mcp`, ...fields }),
  });

/** What an app gets for its code: a token, and how it asks for the next one. */
export async function exchangeTokens(
  clientId: string,
  location: string,
  verifier: string,
  redirect = REDIRECT,
) {
  const res = await askForToken({
    grant_type: "authorization_code",
    code: new URL(location).searchParams.get("code")!,
    code_verifier: verifier,
    client_id: clientId,
    redirect_uri: redirect,
  });
  expect(res.status).toBe(200);
  const got = (await res.json()) as { access_token: string; refresh_token: string };
  return {
    token: got.access_token,
    renew: () =>
      askForToken({
        grant_type: "refresh_token",
        refresh_token: got.refresh_token,
        client_id: clientId,
      }),
  };
}

export async function exchangeCode(...args: Parameters<typeof exchangeTokens>): Promise<string> {
  return (await exchangeTokens(...args)).token;
}

export async function mcpClient(
  accessToken: string,
  name = "worker-test",
  options?: ClientOptions,
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (input, init) => fetchWorker(String(input), init),
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name, version: "0" }, options);
  await client.connect(transport);
  return client;
}
