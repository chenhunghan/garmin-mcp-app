/**
 * garmin-mcp-app as a self-hosted Cloudflare Worker (remote MCP server). The MCP
 * endpoint `/mcp` sits behind OAuth (workers-oauth-provider: dynamic client
 * registration, PKCE, tokens); `/authorize` asks for the owner password or a
 * household member's invite, and the Garmin sign-in. Each access token belongs
 * to one person, whose vault serves the request. `/` shows how to add it to an
 * assistant, `/owner` is the owner's settings (household, updates), `/join` an
 * invitation's page.
 * The same createServer() as the stdio build, with remoteDeps(). Never logs
 * requests, tool arguments or results.
 */
import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import pkg from "../../package.json" with { type: "json" };
import { createServer } from "../server.js";
import {
  clientKey,
  handleAuthorize,
  handleSignInLink,
  noPage,
  personOf,
  type GrantProps,
} from "./authorize.js";
import { remoteDeps } from "./deps.js";
import { vaultOf, type Env } from "./env.js";
import { joinPage } from "./join.js";
import { landing } from "./landing.js";
import { handleOwner } from "./owner.js";

export { GarminVault } from "./vault-do.js";

/** Grants live while they're used: each refresh extends them by this much. */
const GRANT_IDLE_TTL = 60 * 86_400;

/**
 * Client registrations each write to KV (free plan: 1,000 writes a day, which
 * token refreshes need too). A person connects a few apps; a script could
 * use up the day's writes. The shared limit is hourly, so filling it keeps
 * people from adding an app for an hour at most.
 */
const REGISTRATIONS = {
  perIp: { limit: 10, windowMs: 3_600_000 },
  all: { limit: 15, windowMs: 3_600_000 },
};

/** `wrangler dev`: the only place without HTTPS */
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The SDK's default logger writes warnings about requests to the console */
const QUIET = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

async function limitRegistration(request: Request, env: Env): Promise<Response | null> {
  const vault = vaultOf(env);
  const { perIp, all } = REGISTRATIONS;
  const clientKeyOf = await clientKey(request);
  // This address first: a refused request must not count toward everyone's total
  const checks = [
    () => vault.rateLimit(`register:${clientKeyOf}`, perIp.limit, perIp.windowMs),
    // Not "register", whose count from before the limit was hourly lasts a day
    () => vault.rateLimit("register-hourly", all.limit, all.windowMs),
  ];
  for (const check of checks) {
    const r = await check();
    if (!r.ok) {
      return Response.json(
        { error: "too_many_requests", error_description: "Too many client registrations" },
        { status: 429, headers: { "Retry-After": String(Math.ceil(r.retryAfterMs / 1000)) } },
      );
    }
  }
  return null;
}

const mcp: ExportedHandler<Env> & { fetch: NonNullable<ExportedHandler<Env>["fetch"]> } = {
  async fetch(request, env, ctx) {
    const { props } = ctx as ExecutionContext & { props?: GrantProps };
    const person = await personOf(env, props ?? {});
    if (!person) {
      return Response.json(
        { error: "invalid_token", error_description: "This connection ended: connect again" },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' } },
      );
    }
    const deps = await remoteDeps(env, new URL(request.url).origin, person);
    return createMcpHandler(() => createServer(pkg.version, deps), { logger: QUIET }).fetch(
      request,
    );
  },
};

const site: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/authorize") return handleAuthorize(request, env);
    if (pathname === "/signin") return handleSignInLink(request, env);
    if (pathname === "/owner") {
      return handleOwner(request, env, pkg.version, (work) => ctx.waitUntil(work));
    }
    if (pathname === "/no" && request.method === "GET") return noPage();
    if (pathname === "/join" && request.method === "GET") return joinPage(request, env);
    if (pathname === "/" && request.method === "GET") return landing(request, env, pkg.version);
    return new Response("Not found", { status: 404 });
  },
};

/**
 * Tokens are bound to the URL clients connect to, which is the deployer's
 * own (*.workers.dev or a custom domain): one provider per origin.
 */
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcp,
      defaultHandler: site,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      // Clients register themselves (RFC 7591) or identify by a metadata document URL (CIMD)
      clientRegistrationEndpoint: "/register",
      clientIdMetadataDocumentEnabled: true,
      // A kept copy is a KV write per document URL, which anyone can vary
      clientIdMetadataDocumentFallback: false,
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      refreshTokenTTL: GRANT_IDLE_TTL,
      refreshTokenIdleTTL: GRANT_IDLE_TTL,
      // Without a new token, an assistant asks to be connected again; with one it would only fail
      tokenExchangeCallback: async ({ props, env }) => {
        if (await personOf(env, props ?? {})) return;
        throw new OAuthError("invalid_grant", { description: "This connection ended" });
      },
    });
    if (providers.size > 8) providers.clear();
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // workers.dev answers plain HTTP too, which would carry both passwords readable
    if (url.protocol === "http:" && !LOCAL.has(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    if (url.pathname === "/register" && request.method === "POST") {
      const refused = await limitRegistration(request, env);
      if (refused) return refused;
    }
    return providerFor(url.origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
