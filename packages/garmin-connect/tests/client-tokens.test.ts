/**
 * Token refreshes racing a logout or a sign-in on one client (the stdio
 * server shares one client between concurrent tool calls). Garmin's OAuth2
 * exchange for account A is held open until the other step has run.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GarminAuthError, GarminClient, type TokenStorage } from "../src/index.ts";
import type { OAuth1Token, OAuth2Token } from "../src/types.ts";

const consumer = { consumer_key: "k", consumer_secret: "s" };
const SSO = "https://sso.garmin.com/sso";
const now = () => Math.floor(Date.now() / 1000);

const oauth1 = (account: string): OAuth1Token => ({
  oauth_token: `token-${account}`,
  oauth_token_secret: `secret-${account}`,
  domain: "garmin.com",
});
const oauth2 = (access: string, expiresAt: number): OAuth2Token => ({
  access_token: access,
  token_type: "Bearer",
  refresh_token: "refresh",
  expires_in: 3600,
  expires_at: expiresAt,
  refresh_token_expires_in: 7200,
  refresh_token_expires_at: now() + 7200,
});

function memoryStorage(initial: { oauth1: OAuth1Token; oauth2: OAuth2Token } | null) {
  let tokens = initial;
  const storage: TokenStorage = {
    save: async (o1, o2) => {
      tokens = { oauth1: o1, oauth2: o2 };
    },
    load: async () => tokens,
    clear: async () => {
      tokens = null;
    },
  };
  return { storage, current: () => tokens };
}

const html = (body: string) =>
  new Response(`<html><head>${body}</head></html>`, { headers: { "Content-Type": "text/html" } });

/** Fake Garmin: SSO signs in account B; account A's OAuth2 exchange waits for `release()`. */
function fakeGarmin() {
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((r) => (markStarted = r));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.startsWith(`${SSO}/embed`)) return html("<title>GAuth Embedded</title>");
      if (url.startsWith(`${SSO}/signin`) && init.method !== "POST") {
        return html(`<title>Sign In</title><input name="_csrf" value="csrf"/>`);
      }
      if (url.startsWith(`${SSO}/signin`)) {
        return html(`<title>Success</title><a href="${SSO}/embed?ticket=ST-B">x</a>`);
      }
      if (url.includes("/oauth/preauthorized")) {
        return new Response("oauth_token=token-B&oauth_token_secret=secret-B");
      }
      if (url.includes("/oauth/exchange/user/2.0")) {
        const account = /oauth_token="token-(\w)"/.exec(
          new Headers(init.headers).get("Authorization") ?? "",
        )?.[1];
        if (account === "A") {
          markStarted();
          await new Promise<void>((r) => (release = r));
        }
        return Response.json({
          access_token: `access-${account}-new`,
          token_type: "Bearer",
          refresh_token: "refresh",
          expires_in: 3600,
          refresh_token_expires_in: 7200,
        });
      }
      throw new Error(`unexpected ${url}`);
    }),
  );
  return { started, release: () => release() };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("token refresh racing a logout or a sign-in", () => {
  it("a logout during a refresh stays logged out", async () => {
    const garmin = fakeGarmin();
    const { storage, current } = memoryStorage({
      oauth1: oauth1("A"),
      oauth2: oauth2("access-A-old", now() - 10),
    });
    const client = new GarminClient({ storage, oauthConsumer: consumer });

    const call = client.resume();
    await garmin.started;
    await client.logout();
    garmin.release();

    await expect(call).rejects.toThrow(GarminAuthError);
    expect(current()).toBeNull();
    expect(client.isAuthenticated).toBe(false);
  });

  it("signing in as another account during a refresh keeps that account's tokens", async () => {
    const garmin = fakeGarmin();
    const { storage, current } = memoryStorage({
      oauth1: oauth1("A"),
      oauth2: oauth2("access-A-old", now() - 10),
    });
    const client = new GarminClient({ storage, oauthConsumer: consumer });

    const call = client.resume();
    await garmin.started;
    await client.logout();
    expect(await client.login("b@example.com", "pw")).toMatchObject({ status: "success" });
    garmin.release();
    await call;

    expect(current()?.oauth1.oauth_token).toBe("token-B");
    expect(current()?.oauth2.access_token).toBe("access-B-new");
    expect(client.tokens.oauth2?.access_token).toBe("access-B-new");
  });

  it("a refresh with nothing in between saves the new token", async () => {
    const garmin = fakeGarmin();
    const { storage, current } = memoryStorage({
      oauth1: oauth1("A"),
      oauth2: oauth2("access-A-old", now() - 10),
    });
    const client = new GarminClient({ storage, oauthConsumer: consumer });

    const call = client.resume();
    await garmin.started;
    garmin.release();
    await call;

    expect(current()?.oauth2.access_token).toBe("access-A-new");
    expect(client.tokens.oauth2?.access_token).toBe("access-A-new");
  });
});
