import { createHmac } from "node:crypto";
import OAuth from "oauth-1.0a";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GarminApiError, GarminAuthError, GarminTokenExpiredError } from "../src/errors.ts";
import { exchangeOAuth2, signRequest } from "../src/oauth.ts";

const consumer = { consumer_key: "consumer-key", consumer_secret: "consumer-secret" };

/** The header the client sent before signing moved to WebCrypto. */
function nodeHeader(request: OAuth.RequestOptions, token?: OAuth.Token) {
  const oauth = new OAuth({
    consumer: { key: consumer.consumer_key, secret: consumer.consumer_secret },
    signature_method: "HMAC-SHA1",
    hash_function: (base, key) => createHmac("sha1", key).update(base).digest("base64"),
  });
  return oauth.toHeader(oauth.authorize(request, token));
}

describe("signRequest", () => {
  afterEach(() => vi.restoreAllMocks());

  // Fixed nonce and timestamp, so both signers sign the same base string
  function freeze() {
    vi.spyOn(OAuth.prototype, "getNonce").mockReturnValue("fixed-nonce");
    vi.spyOn(OAuth.prototype, "getTimeStamp").mockReturnValue(1_700_000_000);
  }

  it("matches the createHmac signature without a token (preauthorize GET)", async () => {
    freeze();
    const request = {
      url: "https://connectapi.garmin.com/oauth-service/oauth/preauthorized?ticket=ST-1&login-url=https%3A%2F%2Fsso.garmin.com%2Fsso%2Fembed&accepts-mfa-tokens=true",
      method: "GET",
    };
    expect(await signRequest(consumer, request)).toEqual(nodeHeader({ ...request }));
  });

  it("matches the createHmac signature with a token and body (exchange POST)", async () => {
    freeze();
    const request = {
      url: "https://connectapi.garmin.com/oauth-service/oauth/exchange/user/2.0",
      method: "POST",
      data: { mfa_token: "mfa-123" },
    };
    const token = { key: "token-key", secret: "token secret/with&specials" };
    expect(await signRequest(consumer, request, token)).toEqual(nodeHeader({ ...request }, token));
  });
});

describe("exchangeOAuth2", () => {
  afterEach(() => vi.unstubAllGlobals());

  const oauth1 = { oauth_token: "t", oauth_token_secret: "s", domain: "garmin.com" };
  const answered = (status: number, type: string) => {
    vi.stubGlobal(
      "fetch",
      async () => new Response("no", { status, headers: { "Content-Type": type } }),
    );
    return exchangeOAuth2(oauth1, consumer).catch((err: unknown) => err);
  };

  // A gateway's or a maintenance page isn't Garmin's no
  it.each([
    [400, "text/html"],
    [403, "text/html; charset=UTF-8"],
    [404, "text/html"],
    [408, "text/plain"],
    [503, "application/json"],
  ])("%i as %s says nothing about the sign-in", async (status, type) => {
    const err = await answered(status, type);
    expect(err).toBeInstanceOf(GarminApiError);
    expect(err).toMatchObject({ status });
  });

  it("a web page sent as a success says nothing about the sign-in either", async () => {
    const err = await answered(200, "text/html");
    expect(err).toBeInstanceOf(GarminApiError);
    expect((err as Error).message).toBe("API error: 200 its answer couldn't be read");
  });

  // Which one Garmin gives for a sign-in that ended isn't known, so each asks for a new one
  it.each([400, 403, 404])("%i from Garmin itself asks for a new sign-in", async (status) => {
    expect(await answered(status, "application/json")).toBeInstanceOf(GarminAuthError);
  });

  it("401 asks for a new sign-in, also as a web page", async () => {
    expect(await answered(401, "text/html")).toBeInstanceOf(GarminTokenExpiredError);
  });
});
