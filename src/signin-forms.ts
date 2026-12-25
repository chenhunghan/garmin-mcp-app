/**
 * The Garmin steps of signing in on a page: what the self-hosted server shows
 * (/authorize, /signin) and what the stdio build shows on the user's own
 * computer. Same forms, words and limits in both.
 */
import {
  GarminNetworkError,
  GarminRateLimitError,
  GarminRefusedError,
  GarminStorageError,
} from "garmin-connect";
import { TICK, ask, escapeHtml, field, page, takesLong, type PageOptions } from "./html.js";

export const SIGN_IN_LIMITS = {
  /** Sign-ins in progress, MFA states and one-time links */
  signInMs: 10 * 60_000,
  /** Garmin logins (password or code) per sign-in, and per one-time link */
  maxAttempts: 5,
  /** Garmin logins from the pages in all */
  maxLoginsPerWindow: 20,
  loginWindowMs: 15 * 60_000,
} as const;

// ── The steps ─────────────────────────────────────────

/** What a step shows besides its question. */
export interface Shown {
  /** What went wrong, and what to do */
  error?: string;
  /** The error is about what was typed: worth another try */
  wrong?: boolean;
  /** What was typed, to correct: never a password */
  typed?: string;
  /** What Garmin answered, for whoever has to find out why */
  details?: string;
  /** Another line under the question */
  hint?: string;
  /** What helps, to open under the form: trusted HTML */
  help?: string;
}

export interface Step {
  title: string;
  /** Trusted HTML */
  body: string;
}

/** A form with these fields, and what's under them: both trusted HTML. */
export type Form = (fields: string, end: string) => string;

/** The form of a step; `hidden` is sent back with it. */
export function formTo(action: string, hidden: Record<string, string>): Form {
  const kept = Object.entries(hidden)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");
  return (fields, end) =>
    `<form method="post" action="${action}">${kept}${
      fields && `<div class="fields">${fields}</div>`
    }${end}</form>`;
}

/** The main button, and something quieter under it (trusted HTML), as the button's own `attributes` are. */
export const end = (go: string, quiet = "", attributes = "") =>
  `<div class="end"><button class="go"${attributes}>${go}</button>${quiet}</div>`;

/** On each button that logs in to Garmin */
const LOGS_IN = takesLong("Logging in…", "Still logging in. It's taking longer than usual.");

/**
 * `kept`: what happens to the sign-in Garmin returns, as the end of a sentence:
 * the only thing that isn't the same on a server and on someone's computer.
 */
export function garminStep(form: Form, shown: Shown, o: { hint?: string; kept: string }): Step {
  return {
    title: "Log in to Garmin",
    body: `<p>${shown.hint ?? o.hint ?? "The same login as in the Garmin app."}</p>${form(
      field({
        name: "email",
        label: "Garmin email",
        type: "email",
        autocomplete: "username",
        value: shown.typed,
      }) +
        field({
          name: "password",
          label: "Garmin password",
          type: "password",
          autocomplete: "current-password",
          wrong: shown.wrong,
        }),
      end(
        "Log in",
        details(shown) ??
          ask(
            "Is my password safe?",
            `It goes only to Garmin, and isn't kept. What Garmin sends back, which keeps you logged in, ${o.kept}.`,
          ),
        LOGS_IN,
      ),
    )}`,
  };
}

export function codeStep(form: Form, shown: Shown): Step {
  return {
    title: "Enter the code from Garmin",
    body: `<p>Garmin just sent it to you.</p>${form(
      field({
        name: "code",
        label: "Code",
        autocomplete: "one-time-code",
        wrong: shown.wrong,
        attributes: `inputmode="numeric"`,
      }),
      end(
        "Next",
        details(shown) ??
          ask("I didn't get a code", "It can take a few minutes. Look in your spam folder too."),
        LOGS_IN,
      ),
    )}`,
  };
}

function details({ details }: Shown): string | undefined {
  return details && ask("Details", escapeHtml(details));
}

/** `above`: trusted HTML over the question. */
export function stepPage(step: Step, { error }: Shown, above?: string): Response {
  return page({ ...step, above, error, status: error ? 400 : 200 });
}

export function loggedInPage(headers?: PageOptions["headers"]): Response {
  return page({
    title: "Done. Go back to your chat.",
    above: TICK,
    body: "<p>Ask again there. You can close this page.</p>",
    headers,
  });
}

// ── What went wrong ───────────────────────────────────

const minutes = (ms: number) => {
  const n = Math.ceil(ms / 60_000);
  return n === 1 ? "1 minute" : `${n} minutes`;
};
export const waitTitle = (ms: number) => `Try again in ${minutes(ms)}`;
export const hours = (ms: number) => {
  const n = Math.ceil(ms / 3_600_000);
  return n === 1 ? "1 hour" : `${n} hours`;
};
export const lowerFirst = (s: string) => s[0]!.toLowerCase() + s.slice(1);

/** How to start over from a one-time link, as a sentence. */
export const NEW_LINK = "Ask in your chat for a new link.";

export const SIGNED_OUT_MEANWHILE =
  "You logged out while this login was running, so it wasn't kept. Log in again.";

export function garminError(err: unknown, code: boolean): Shown {
  const details = err instanceof Error ? err.message : String(err);
  if (err instanceof GarminRefusedError) {
    return {
      error: code
        ? "That code isn't right. Try again."
        : "Garmin didn't accept that. Check your email and password.",
      wrong: true,
    };
  }
  if (err instanceof GarminRateLimitError) {
    return { error: "Garmin wants you to wait a while before you try again." };
  }
  if (err instanceof GarminStorageError) {
    return {
      error: "Your login couldn't be saved on this computer. The details say why.",
      details,
    };
  }
  return {
    error:
      err instanceof GarminNetworkError
        ? "Garmin didn't answer. Try again in a few minutes."
        : "Something went wrong at Garmin. Try again in a few minutes.",
    details,
  };
}

/** The end of a sign-in that can't go on: what happened, and what to do. */
export function stopPage(
  title: string,
  next: string,
  status: number,
  retryAfterMs?: number,
): Response {
  return page({
    title,
    body: `<p>${escapeHtml(next)}</p>`,
    status,
    ...(retryAfterMs && { headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000)) } }),
  });
}

export function linkUsedPage(): Response {
  return stopPage(
    "This link doesn't work any more",
    "Each one works once, for 10 minutes. Ask in your chat for a new one.",
    410,
  );
}

/** A Garmin login that isn't made: too many for this sign-in, or lately in all. `again`: how to start over. */
export function tooManyLoginsPage(
  turn: { scope: "signin" | "server"; retryAfterMs: number },
  again: string,
): Response {
  if (turn.scope === "signin") return stopPage("Too many tries", again, 429);
  return stopPage(
    waitTitle(turn.retryAfterMs),
    `There were too many logins here lately. After that, ${lowerFirst(again)}`,
    429,
    turn.retryAfterMs,
  );
}
