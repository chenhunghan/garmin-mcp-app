import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  type ClientCapabilities,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
  getUiCapability,
} from "@modelcontextprotocol/ext-apps/server";

/** What a client that renders the app announces. */
export const APP_HOST_CAPABILITIES: ClientCapabilities = {
  extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
};

/**
 * Clients (by `clientInfo.name`) that hand the model `structuredContent`
 * instead of the text when a result has both, and don't render the app: with
 * the view routing they'd see `{"view":…}` and none of the data.
 */
const TEXT_ONLY_CLIENTS = new Set(["claude-code"]);

interface RequestIdentity {
  name?: string;
  capabilities?: ClientCapabilities;
}

/**
 * The calling client's identity for the tool call being handled.
 *
 * On 2026-07-28 connections there is no `initialize`, so
 * `getClientVersion()`/`getClientCapabilities()` return undefined and the
 * identity arrives per request in `ctx.mcpReq.envelope`. Tool handlers
 * don't thread ctx through to `viewRouting`, so `createServer` wraps tool
 * registration to capture the envelope here for the duration of each call.
 * Legacy connections carry no envelope and fall back to the accessors.
 */
// AsyncLocalStorage is a global in the Worker runtime; shared code imports
// no node: modules (tests/deps.test.ts). Where the global is absent (stdio),
// one process serves one client, so a plain holder is enough.
interface IdentityStore {
  run<T>(identity: RequestIdentity, fn: () => T): T;
  getStore(): RequestIdentity | undefined;
}
const GlobalAsyncLocalStorage = (globalThis as { AsyncLocalStorage?: new () => IdentityStore })
  .AsyncLocalStorage;
let heldIdentity: RequestIdentity | undefined;
let heldDepth = 0;
const requestIdentity: IdentityStore = GlobalAsyncLocalStorage
  ? new GlobalAsyncLocalStorage()
  : {
      // One client per stdio process, so overlapping calls share an
      // identity; only clear it when the last overlapping call finishes,
      // never while another is still pending.
      run: (identity, fn) => {
        heldIdentity = identity;
        heldDepth++;
        const done = () => {
          if (--heldDepth === 0) heldIdentity = undefined;
        };
        try {
          const result = fn();
          if (result instanceof Promise) {
            return result.finally(done) as typeof result;
          }
          done();
          return result;
        } catch (err) {
          done();
          throw err;
        }
      },
      getStore: () => heldIdentity,
    };

/** Run a tool handler with its request's client identity captured. */
export function withRequestIdentity<T>(ctx: ServerContext, fn: () => T): T {
  const envelope = ctx?.mcpReq?.envelope as Record<string, unknown> | undefined;
  const info = envelope?.[CLIENT_INFO_META_KEY] as { name?: string } | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  return requestIdentity.run({ name: info?.name, capabilities }, fn);
}

/**
 * Whether to send `structuredContent` (which view to open, and for what) with
 * a tool result. Every client gets it, as before, except a known text-only
 * client that doesn't announce the MCP Apps capability. Deliberately narrow:
 * a host that renders the app must never lose its routing, whatever it
 * announces.
 */
export function rendersViews(server: McpServer): boolean {
  const identity = requestIdentity.getStore();
  const name = identity?.name ?? server.server.getClientVersion()?.name;
  if (!name || !TEXT_ONLY_CLIENTS.has(name)) return true;
  const capabilities = identity?.capabilities ?? server.server.getClientCapabilities();
  const ui = getUiCapability(capabilities);
  return ui?.mimeTypes?.includes(RESOURCE_MIME_TYPE) ?? false;
}

/** The `structuredContent` that routes a result to `view`; nothing for a text-only client. */
export function viewRouting(
  server: McpServer,
  view: string,
  args: Record<string, unknown> = {},
): { structuredContent?: { view: string; args: Record<string, unknown> } } {
  return rendersViews(server) ? { structuredContent: { view, args } } : {};
}
