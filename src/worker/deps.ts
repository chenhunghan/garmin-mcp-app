/**
 * ServerDeps for the self-hosted Worker, built per request for the person the
 * access token belongs to (the owner or a household member): Garmin tokens in
 * their vault Durable Object, sign-in through the app or a one-time link, the
 * app from static assets, caches in the Cache API.
 */
import { GarminAuthError, GarminClient } from "garmin-connect";
import { SignInRequiredError, type ServerDeps } from "../deps.js";
import { personOf, type GrantProps } from "./authorize.js";
import { cacheGeoFetch, cacheReadAsset } from "./cache.js";
import { Sealer } from "./crypto.js";
import { encryptionKey, personVault, vaultOf, type Env } from "./env.js";
import { WrongAccountError, garminLogin, garminMfa, keep } from "./signin.js";
import { createSignInLink } from "./signin-link.js";
import { LIMITS } from "./vault.js";

/** Garmin requests per tool call: the Workers free plan allows 50 subrequests. */
const GARMIN_REQUEST_BUDGET = 40;

/**
 * app.html (~6.5 MB) decoded once per isolate: it only changes with a deploy,
 * and decoding it on every `resources/read` costs CPU time the free plan
 * hardly has.
 */
let appHtml: Promise<string> | undefined;

function loadAppHtml(env: Env, origin: string): Promise<string> {
  appHtml ??= (async () => {
    const res = await env.ASSETS.fetch(new URL("/app.html", origin));
    if (!res.ok) throw new Error(`app.html is missing from the static assets (${res.status})`);
    return res.text();
  })().catch((err: unknown) => {
    appHtml = undefined;
    throw err;
  });
  return appHtml;
}

export async function remoteDeps(
  env: Env,
  origin: string,
  grant: GrantProps = {},
): Promise<ServerDeps> {
  const person = grant.person || "owner";
  const vault = personVault(env, person);
  const timeZone = await vault.getTimeZone();
  let client: GarminClient | undefined;
  const signInRequired = async () =>
    new SignInRequiredError(
      await createSignInLink(vaultOf(env), new Sealer(() => encryptionKey(env)), origin, person),
      LIMITS.signInMs / 60_000,
    );

  return {
    getClient: () =>
      (client ??= new GarminClient({
        storage: {
          load: async () => {
            const tokens = await vault.freshTokens();
            // Asked again now that they're read: the server may have moved to
            // another account since this request was let in
            return (await personOf(env, grant)) ? tokens : null;
          },
          // Only the client's own refreshes save here (sign-ins go through keep())
          save: async (oauth1, oauth2) => {
            if (!(await vault.saveRefreshedTokens({ oauth1, oauth2 })))
              throw new GarminAuthError("Signed out while the request was running");
          },
          clear: () => vault.clearTokens(),
        },
      })),
    settings: {
      read: () => vault.getSettings(),
      update: (patch) => vault.updateSettings(patch),
    },
    geoFetch: cacheGeoFetch,
    readAsset: cacheReadAsset,
    loadAppHtml: () => loadAppHtml(env, origin),
    auth: {
      issueLoginKey: () => vault.issueLoginKey(),
      login: async (email, encryptedPassword) => {
        const password = await vault.decryptWithLoginKey(encryptedPassword);
        const result = await garminLogin(email, password);
        if (result.status === "needs_mfa") {
          await vault.putAppMfa(result.mfaState);
          return { status: "needs_mfa" };
        }
        await keep(vault, result.account);
        return { status: "success" };
      },
      submitMfa: async (code) => {
        const state = await vault.getAppMfa();
        if (!state) throw new Error("The sign-in expired, please start again");
        try {
          await keep(vault, await garminMfa(code, state));
        } catch (err) {
          // A mistyped code can be entered again; another account can't
          if (err instanceof WrongAccountError) await vault.clearAppMfa();
          throw err;
        }
        await vault.clearAppMfa();
      },
      signInRequired,
    },
    garminRequestBudget: GARMIN_REQUEST_BUDGET,
    timeZone,
    realMapUnavailable:
      "The real map isn't available on the self-hosted server yet: it needs more requests per call than the Workers free plan allows.",
  };
}
