/**
 * The stdio server's dependencies: tokens and settings in ~/.garminconnect
 * (or GARMIN_TOKEN_PATH), caches in ~/.cache/garmin-mcp-app, sign-in through the
 * app with a key held in memory, or on a page of this process.
 */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MfaState } from "garmin-connect";
import { SignInRequiredError, type ServerDeps } from "./deps.js";
import { getClient, newClient } from "./garmin.js";
import { readSettings, updateSettings } from "./settings.js";
import { cachedFetch } from "./geo/fetch.js";
import { readAsset } from "./asset-store.js";
import { decryptWithLoginKey, issueLoginKey } from "./login-key.js";
import { SIGN_IN_LIMITS } from "./signin-forms.js";
import { SignInPage } from "./signin-page.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// A sign-in gets its own client: the tools' one reads what it saved on the next call
const signInPage = new SignInPage(newClient);
/** The app's sign-in that waits for a code (one at a time), until a code is accepted */
let appMfa: { state: MfaState; expiresAt: number } | undefined;

export function localDeps(): ServerDeps {
  return {
    getClient,
    settings: { read: readSettings, update: updateSettings },
    geoFetch: cachedFetch,
    readAsset,
    loadAppHtml: () => readFile(resolve(__dirname, "app.html"), "utf-8"),
    auth: {
      issueLoginKey: async () => issueLoginKey(),
      login: async (email, encryptedPassword) => {
        const result = await newClient().login(email, decryptWithLoginKey(encryptedPassword));
        if (result.status === "needs_mfa") {
          appMfa = { state: result.mfaState, expiresAt: Date.now() + SIGN_IN_LIMITS.signInMs };
        }
        return { status: result.status };
      },
      submitMfa: async (code) => {
        if (!appMfa || appMfa.expiresAt <= Date.now()) {
          throw new Error("The sign-in expired, please start again");
        }
        await newClient().submitMfa(code, appMfa.state);
        appMfa = undefined;
      },
      signInRequired: async () => {
        // Some assistants' sandboxes let no program open a port: the app's form still works
        const url = await signInPage.link().catch(() => undefined);
        return new SignInRequiredError(url, SIGN_IN_LIMITS.signInMs / 60_000);
      },
    },
  };
}
