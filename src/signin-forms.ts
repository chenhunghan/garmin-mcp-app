/**
 * The Garmin steps of signing in on a page: what the self-hosted server shows
 * (/authorize, /signin) and what the stdio build shows on the user's own
 * computer. Same forms, words and limits in both.
 */
import { escapeHtml, page } from "./html.js";

export const SIGN_IN_LIMITS = {
  /** Sign-ins in progress, MFA states and one-time links */
  signInMs: 10 * 60_000,
  /** Garmin logins (password or code) per sign-in, and per one-time link */
  maxAttempts: 5,
  /** Garmin logins from the pages in all */
  maxLoginsPerWindow: 20,
  loginWindowMs: 15 * 60_000,
} as const;

export interface FormStep {
  title: string;
  /** Trusted HTML */
  fields: string;
}

/** `kept`: how the sign-in is kept, as the end of a sentence. */
export function passwordStep(kept: string, note = ""): FormStep {
  return {
    title: "Sign in to Garmin Connect",
    fields: `${note}<p class="muted">Your password goes to Garmin only, once. garmin-mcp-app keeps the sign-in Garmin returns${kept}.</p>
<label for="email">Garmin email</label>
<input id="email" name="email" type="email" autocomplete="username" required autofocus>
<label for="password">Garmin password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button>`,
  };
}

export const codeStep: FormStep = {
  title: "Verification code",
  fields: `<p class="muted">Garmin sent you a verification code.</p>
<label for="code">Code</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus>
<button type="submit">Verify</button>`,
};

export function formPage(o: {
  step: FormStep;
  action: string;
  /** Sent back with the form */
  hidden: Record<string, string>;
  /** Trusted HTML above the form */
  before?: string;
  error?: string;
  place?: string;
}): Response {
  const err = o.error ? `<p class="error" role="alert">${escapeHtml(o.error)}</p>` : "";
  return page({
    title: o.step.title,
    body: `<h1>${o.step.title}</h1>${o.before ?? ""}${err}<form method="post" action="${o.action}">${hiddenFields(o.hidden)}${o.step.fields}</form>`,
    status: o.error ? 400 : 200,
    place: o.place,
  });
}

export function hiddenFields(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");
}

export function signedInPage(
  o: { headers?: Record<string, string>; place?: string } = {},
): Response {
  return page({
    title: "Signed in",
    body: `<h1>Signed in to Garmin</h1><p>Go back to your chat and ask again. You can close this page.</p>`,
    ...o,
  });
}

export function errorPage(
  message: string,
  status: number,
  o: { retryAfterMs?: number; place?: string } = {},
): Response {
  return page({
    title: "Can't continue",
    body: `<h1>Can't continue</h1><p>${escapeHtml(message)}</p>`,
    status,
    place: o.place,
    ...(o.retryAfterMs && {
      headers: { "Retry-After": String(Math.ceil(o.retryAfterMs / 1000)) },
    }),
  });
}

export function linkUsedPage(place?: string): Response {
  return errorPage(
    "This sign-in link has expired or was already used. Ask again in your chat for a new one.",
    410,
    { place },
  );
}

/** A Garmin login that isn't made: too many for this sign-in, or lately in all. */
export function tooManyLoginsPage(
  turn: { scope: "signin" | "server"; retryAfterMs: number },
  again: string,
  place?: string,
): Response {
  if (turn.scope === "signin") {
    return errorPage(`Too many attempts. To try again, ${again}.`, 429, { place });
  }
  const minutes = Math.ceil(turn.retryAfterMs / 60_000);
  return errorPage(
    `Too many Garmin sign-ins on this server lately. Wait ${minutes} minutes, then ${again}.`,
    429,
    { retryAfterMs: turn.retryAfterMs, place },
  );
}

export const NEW_LINK = "ask in your chat for a new sign-in link";

export function refusedMessage(step: "sign-in" | "verification code", err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  return `Garmin didn't accept the ${step}: ${reason}`;
}
