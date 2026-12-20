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
  let heldSave: { reached: () => void; released: Promise<void> } | undefined;
  const storage: TokenStorage = {
    save: async (o1, o2) => {
      const hold = heldSave;
      heldSave = undefined;
      if (hold) {
        hold.reached();
        await hold.released;
      }
      tokens = { oauth1: o1, oauth2: o2 };
    },
    load: async () => tokens,
    clear: async () => {
      tokens = null;
    },
  };
  /** Holds the next save before it writes, as file writes take a while. */
  const holdNextSave = () => {
    let release!: () => void;
    let reached!: () => void;
    const started = new Promise<void>((r) => (reached = r));
    heldSave = { reached, released: new Promise<void>((r) => (release = r)) };
    return { started, release: () => release() };
  };
  return { storage, current: () => tokens, holdNextSave };
}

const html = (body: string) =>
  new Response(`<html><head>${body}</head></html>`, { headers: { "Content-Type": "text/html" } });

/**
 * Fake Garmin: SSO signs in account B. Account A's OAuth2 exchange waits for
 * `release()` unless `holdRefresh` is false; with `holdSignIn`, B's OAuth1
 * step waits for `releaseSignIn()`.
 */
function fakeGarmin({ holdRefresh = true, holdSignIn = false } = {}) {
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((r) => (markStarted = r));
  let releaseSignIn!: () => void;
  let markSignInStarted!: () => void;
  const signInStarted = new Promise<void>((r) => (markSignInStarted = r));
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
        if (holdSignIn) {
          markSignInStarted();
          await new Promise<void>((r) => (releaseSignIn = r));
        }
        return new Response("oauth_token=token-B&oauth_token_secret=secret-B");
      }
      if (url.includes("/oauth/exchange/user/2.0")) {
        const account = /oauth_token="token-(\w)"/.exec(
          new Headers(init.headers).get("Authorization") ?? "",
        )?.[1];
        if (account === "A" && holdRefresh) {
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
  return {
    started,
    release: () => release(),
    signInStarted,
    releaseSignIn: () => releaseSignIn(),
  };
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

  it("a refresh that started during a sign-in doesn't overwrite the signed-in account", async () => {
    const garmin = fakeGarmin({ holdSignIn: true });
    const { storage, current } = memoryStorage({
      oauth1: oauth1("A"),
      oauth2: oauth2("access-A-old", now() - 10),
    });
    const client = new GarminClient({ storage, oauthConsumer: consumer });

    const signingIn = client.login("b@example.com", "pw");
    await garmin.signInStarted;
    const call = client.resume();
    await garmin.started;
    garmin.releaseSignIn();
    await signingIn;
    garmin.release();
    await call;

    expect(current()?.oauth1.oauth_token).toBe("token-B");
    expect(current()?.oauth2.access_token).toBe("access-B-new");
    expect(client.tokens.oauth2?.access_token).toBe("access-B-new");
  });

  it("a logout while a refresh writes its tokens stays logged out", async () => {
    fakeGarmin({ holdRefresh: false });
    const { storage, current, holdNextSave } = memoryStorage({
      oauth1: oauth1("A"),
      oauth2: oauth2("access-A-old", now() - 10),
    });
    const client = new GarminClient({ storage, oauthConsumer: consumer });
    const save = holdNextSave();

    const call = client.resume();
    await save.started;
    const loggingOut = client.logout();
    save.release();
    await loggingOut;

    // resume() doesn't report success for a client that's signed out
    await expect(call).rejects.toThrow(GarminAuthError);
    expect(current()).toBeNull();
    expect(client.isAuthenticated).toBe(false);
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

describe("a storage that refuses a refreshed token", () => {
  const expired = { oauth1: oauth1("A"), oauth2: oauth2("access-A-old", now() - 10) };

  it("signs the client out when the storage says the account is gone, and leaves the storage alone", async () => {
    fakeGarmin({ holdRefresh: false });
    let cleared = false;
    const storage: TokenStorage = {
      load: async () => expired,
      save: async () => {
        throw new GarminAuthError("Signed out elsewhere");
      },
      clear: async () => {
        cleared = true;
      },
    };
    const client = new GarminClient({ storage, oauthConsumer: consumer });

    await expect(client.resume()).rejects.toThrow(GarminAuthError);
    expect(client.isAuthenticated).toBe(false);
    expect(cleared).toBe(false);
  });

  it("keeps the refreshed token for this session when saving fails for another reason", async () => {
    fakeGarmin({ holdRefresh: false });
    const storage: TokenStorage = {
      load: async () => expired,
      save: async () => {
        throw new Error("EACCES");
      },
      clear: async () => undefined,
    };
    const client = new GarminClient({ storage, oauthConsumer: consumer });

    await expect(client.resume()).rejects.toThrow("EACCES");
    expect(client.isAuthenticated).toBe(true);
  });
});
