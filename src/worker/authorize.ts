/**
 * The sign-in pages, one question each. `/authorize` connects an MCP client
 * (Claude, ChatGPT): it says who gets access and asks whether this is the owner
 * or someone they invited. The owner enters their own password (on that first
 * page already, while nobody else can connect), then signs in to Garmin
 * (skipped when their vault already has tokens). A household member signs
 * in to Garmin, with an invite code the first time (taken from the cookie of the
 * invitation they opened, if it was in this browser): their Garmin account says
 * who they are.
 * `/signin?t=…` (a one-time link) is the Garmin step alone, for when one
 * person's Garmin sign-in expired. Each sign-in lives in the owner's vault for
 * 10 minutes, bound to the browser that started it by a cookie. Nothing else is
 * written before the password, the invite or the person's own Garmin sign-in
 * is right. Starting sign-ins is rate-limited per IP, and every Garmin login is
 * counted before it's made.
 */
import {
  AuthorizationError,
  OAuthError,
  type AuthRequest,
} from "@cloudflare/workers-oauth-provider";
import { Sealer, ipNetwork, randomId } from "./crypto.js";
import { encryptionKey, personVault, vaultOf, type Env, type Person } from "./env.js";
import {
  OWN_PASSWORD_HINT,
  TICK,
  escapeHtml,
  field,
  newOwnPassword,
  ownPasswordField,
  page,
  pick,
} from "../html.js";
import {
  NEW_LINK,
  codeStep,
  end,
  formTo,
  garminError,
  garminStep,
  hours,
  linkUsedPage,
  loggedInPage,
  lowerFirst,
  stepPage,
  stopPage,
  tooManyLoginsPage,
  waitTitle,
  type Form,
  type Shown,
  type Step,
} from "../signin-forms.js";
import { checkSignInLink } from "./signin-link.js";
import {
  MemberRemovedError,
  SignedOutError,
  WrongAccountError,
  garminLogin,
  garminMfa,
  keep,
  type SignedIn,
} from "./signin.js";
import {
  LIMITS,
  normalizeInviteCode,
  type PassphraseResult,
  type SignInTransaction,
} from "./vault.js";

/** What an assistant's grant says about who connected it. */
export interface GrantProps {
  person?: Person;
  /** The owner's: "password", or the Garmin account that was the owner's when they signed in with it */
  by?: string;
}

/**
 * Whose data a grant gives; null when it ended: a member was removed, or the
 * server moved on from the Garmin account it was made with. Grants from before
 * households say nothing: they took the password.
 */
export async function personOf(env: Env, { person, by }: GrantProps): Promise<Person | null> {
  if (!person || (person === "owner" && by === "password")) return "owner";
  const vault = vaultOf(env);
  const stands =
    person === "owner" ? await vault.ownerGrantStands(by) : await vault.getMember(person);
  return stands ? person : null;
}

/**
 * Before an assistant gets a new token: refused when its grant ended, so that
 * it asks to be connected again. With a token it would only fail.
 */
export async function checkGrant(env: Env, props: GrantProps): Promise<void> {
  if (await personOf(env, props)) return;
  // 0.17 and before could take a member off the list and leave their login behind
  if (props.person && props.person !== "owner") await personVault(env, props.person).wipe();
  throw new OAuthError("invalid_grant", { description: "This connection ended" });
}

const COOKIE = "__Host-rc-";
/** The code of the invitation opened in this browser (join.ts), for a day. */
const INVITE_COOKIE = "__Host-rc-invite";

/** Sign-ins one IP may start per 10 minutes: plenty for a person, little for a script. */
const STARTS_PER_IP = 20;

/**
 * Where chat apps send people back to, whole: a host alone would also cover
 * other callbacks there that anyone can set up (a custom GPT's, for one).
 * Anything else gets a warning.
 */
const KNOWN_REDIRECTS = new Map([
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  ["https://claude.com/api/mcp/auth_callback", "Claude"],
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
  ["https://agent.meta.ai/api/hatch/oauth/callback", "Muse"],
]);

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  // Before parsing: a client metadata URL makes the provider fetch it
  const limited = await limitStarts(request, env);
  if (limited) return limited;
  let authRequest: AuthRequest;
  try {
    authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (err) {
    // Errors go back to a chat app we know or to the user's own computer; any
    // other registered address would make this server an open redirect
    if (
      err instanceof AuthorizationError &&
      err.redirectTo &&
      trustedRedirect(err.redirectUri ?? "")
    ) {
      return Response.redirect(err.redirectTo, 302);
    }
    return stopPage("That didn't work", "Go back to your assistant and connect again.", 400);
  }
  const [consent, alone] = await Promise.all([
    env.OAUTH_PROVIDER.describeConsent(authRequest),
    onlyOwner(request, env),
  ]);
  return startSignIn(request, env, {
    kind: "authorize",
    authRequest,
    client: {
      host: consent.redirectHost,
      ...(consent.redirectIsLoopback
        ? // Any app here could be listening, whatever name it gives
          { local: true, name: shortName(consent.clientName) }
        : { app: KNOWN_REDIRECTS.get(authRequest.redirectUri) }),
    },
    stage: alone ? "only-owner" : "who",
  });
}

/**
 * Whether nobody but the owner can be connecting: then who it is isn't asked.
 * Browsers leave the invitation's cookie out when the assistant's site leads
 * here, but send it with a form: a wrong password shows who opened one.
 */
async function onlyOwner(request: Request, env: Env): Promise<boolean> {
  return !cookie(request, INVITE_COOKIE) && vaultOf(env).onlyOwner();
}

export async function handleSignInLink(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  const limited = await limitStarts(request, env);
  if (limited) return limited;
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const sealer = new Sealer(() => encryptionKey(env));
  // Opening the link doesn't use it up (previews, reloads): signing in does
  const link = await checkSignInLink(vaultOf(env), sealer, token);
  // A member who was removed meanwhile has nothing to sign in to
  if (!link || (link.person !== "owner" && !(await vaultOf(env).getMember(link.person)))) {
    return linkUsedPage();
  }
  return startSignIn(request, env, {
    kind: "signin",
    stage: "garmin",
    linkNonce: link.nonce,
    person: link.person,
  });
}

/** A chat app's callback we know, or a loopback address (an app on the user's own computer). */
function trustedRedirect(url: string): boolean {
  if (KNOWN_REDIRECTS.has(url)) return true;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return /^https?:$/.test(u.protocol) && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(u.hostname);
}

async function limitStarts(request: Request, env: Env): Promise<Response | null> {
  const limit = await vaultOf(env).rateLimit(
    `start:${await clientKey(request)}`,
    STARTS_PER_IP,
    LIMITS.signInMs,
  );
  return limit.ok ? null : tooManyPage(limit.retryAfterMs);
}

async function startSignIn(
  request: Request,
  env: Env,
  start: Omit<SignInTransaction, "browser">,
): Promise<Response> {
  const id = randomId();
  const secret = randomId();
  // Kept with the sign-in; it becomes "today" for the tools once it's the owner's
  const timeZone = (request.cf as { timezone?: string } | undefined)?.timezone;
  const tx: SignInTransaction = {
    ...start,
    ...(timeZone && isTimeZone(timeZone) && { timeZone }),
    browser: await sha256Hex(secret),
  };
  await vaultOf(env).putSignIn(id, tx);
  const res = render(id, tx);
  res.headers.append(
    "Set-Cookie",
    `${COOKIE}${id}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${LIMITS.signInMs / 1000}`,
  );
  return res;
}

async function continueSignIn(request: Request, env: Env): Promise<Response> {
  const form = await request.formData().catch(() => null);
  if (!form) return expiredPage();
  const id = String(form.get("tx") ?? "");
  const vault = vaultOf(env);
  const tx = /^[\w-]{10,40}$/.test(id) ? await vault.getSignIn(id) : null;
  const secret = cookie(request, `${COOKIE}${id}`);
  if (!tx || !secret || (await sha256Hex(secret)) !== tx.browser) {
    return expiredPage();
  }
  /** Saves the step and shows it, or the step another request reached first */
  const show = async (shown?: Shown): Promise<Response> => {
    if (await vault.updateSignIn(id, tx)) return render(id, tx, shown);
    const current = await vault.getSignIn(id);
    return current ? render(id, current) : expiredPage();
  };

  // The owner or a member: the answer, or another one from a page still open
  const as = form.get("as");
  if (isWho(tx.stage) && (as === "owner" || as === "member")) {
    const stage = as === "owner" ? "passphrase" : "invite";
    // Clicked twice
    if (tx.stage === stage) return render(id, tx);
    tx.stage = stage;
    delete tx.role;
    if (as === "owner") return show();
    tx.role = "member";
    // The invitation was opened in this browser: nobody has to type its code
    const code = normalizeInviteCode(cookie(request, INVITE_COOKIE) ?? "");
    if (!code) return show();
    const check = await vault.checkInvite(code, await clientKey(request));
    if (check.ok) {
      tx.invite = code;
      tx.stage = "garmin";
      return show();
    }
    if (!(await vault.updateSignIn(id, tx))) return show();
    const res = render(id, tx, { error: inviteError(check.retryAfterMs) });
    if (!check.retryAfterMs) res.headers.append("Set-Cookie", inviteCookie(""));
    return res;
  }

  if (tx.stage === "who") return render(id, tx);

  if (tx.stage === "passphrase" || tx.stage === "only-owner") {
    // An earlier step's form sent again isn't a wrong password
    if (!form.has("passphrase")) return render(id, tx);
    const check = await vault.checkPassphrase(
      String(form.get("passphrase") ?? ""),
      await clientKey(request),
    );
    if (!check.ok) {
      const shown = ownPasswordError(check);
      if (tx.stage === "passphrase" || (await onlyOwner(request, env))) {
        return render(id, tx, shown);
      }
      // Someone has an invitation, perhaps since this page was opened: it may be them
      tx.stage = "who";
      return show(shown);
    }
    tx.role = "owner";
    // Already signed in to Garmin (e.g. connecting a second app): done
    if (await vault.loadTokens()) return finish(env, "owner", id, tx);
    tx.stage = "garmin";
    return show();
  }

  if (tx.stage === "invite") {
    // An earlier step's form sent again doesn't say "I joined before"
    if (!form.has("invite")) return render(id, tx);
    const typed = String(form.get("invite") ?? "").trim();
    // No code: someone who already joined, recognized by their Garmin account
    if (typed) {
      // People paste the whole invitation too
      const code = normalizeInviteCode(/[?&]code=([\w-]+)/.exec(typed)?.[1] ?? typed);
      const check = await vault.checkInvite(code, await clientKey(request));
      if (!check.ok) {
        const error = inviteError(check.retryAfterMs);
        return render(id, tx, { error, wrong: !check.retryAfterMs, typed });
      }
      tx.invite = code;
    }
    tx.stage = "garmin";
    return show();
  }

  if (tx.stage === "switch") {
    // The owner (passphrase checked) signed in with another Garmin account.
    // An earlier step's form sent again answers nothing, nor does a page that
    // asked about another account: ask again
    if (!form.has("switch") || form.get("account") !== tx.switchTo?.garminId) return render(id, tx);
    if (form.get("switch") === "yes" && tx.switchTo) {
      const member = await vault.moveTo(tx.switchTo);
      if (!member) return finish(env, "owner", id, tx);
      // They joined with it while this page was open
      await vault.deleteSignIn(id);
      return stopPage(...membersAccount(tx, member.name).refused, 403);
    }
    tx.stage = "garmin";
    delete tx.switchTo;
    return show({ hint: "With the Garmin account you used before." });
  }

  // Another tab finished with this link meanwhile
  if (tx.linkNonce && !(await vault.peekLinkNonce(tx.linkNonce))) {
    await vault.deleteSignIn(id);
    return linkUsedPage();
  }
  // An earlier step's form sent again: show this step, don't spend a login on it
  const needed = tx.stage === "garmin" ? ["email", "password"] : ["code"];
  const typed = tx.stage === "garmin" ? String(form.get("email") ?? "").trim() : undefined;
  if (needed.some((name) => !String(form.get(name) ?? "").trim())) return render(id, tx, { typed });
  // Without an invite, a returning member looks like anyone else until Garmin answers
  const from = tx.role === "member" && !tx.invite ? "open" : "known";
  const turn = await vault.reserveGarminLogin(id, from, tx.linkNonce);
  if (!turn.ok) {
    // Refused, not ended: a login already made may still finish this sign-in.
    // The count outlasts the sign-in and the link, so there's no sixth try.
    return tooManyLoginsPage(turn, again(tx));
  }
  let signedIn: SignedIn;
  try {
    if (tx.stage === "garmin") {
      const result = await garminLogin(typed!, String(form.get("password") ?? ""));
      if (result.status === "needs_mfa") {
        tx.stage = "mfa";
        tx.mfaState = result.mfaState;
        return show();
      }
      signedIn = result.account;
    } else {
      if (!tx.mfaState) throw new Error("No verification pending");
      signedIn = await garminMfa(String(form.get("code") ?? "").trim(), tx.mfaState);
    }
  } catch (err) {
    // Another request may have moved this sign-in on meanwhile: show where it is now
    const current = await vault.getSignIn(id);
    if (!current) return expiredPage();
    if (current.rev !== tx.rev) return render(id, current);
    return render(id, tx, { ...garminError(err, tx.stage === "mfa"), typed });
  }

  // One sign-in per link: the first to get here holds it until it finishes or fails
  if (tx.linkNonce && !(await vault.claimLinkNonce(tx.linkNonce, id))) {
    await vault.deleteSignIn(id);
    return linkUsedPage();
  }
  let placed: Placement;
  try {
    placed = await place(env, tx, signedIn);
  } catch (err) {
    if (tx.linkNonce) await vault.releaseLinkNonce(tx.linkNonce, id).catch(() => undefined);
    throw err;
  }
  if ("refused" in placed) {
    // Release first: if the cleanup below fails, the link still isn't left claimed
    if (tx.linkNonce) await vault.releaseLinkNonce(tx.linkNonce, id);
    if (await vault.deleteSignIn(id, tx)) return stopPage(...placed.refused, 403);
    // A later login already got further: go on with that one
    const current = await vault.getSignIn(id);
    return current ? render(id, current) : expiredPage();
  }
  if ("switchTo" in placed) {
    // Only the passphrase holder may move this server to another account
    tx.stage = "switch";
    tx.switchTo = placed.switchTo;
    delete tx.mfaState;
    return show();
  }
  return finish(env, placed.person, id, tx, signedIn.garminId);
}

type Refused = { refused: [title: string, next: string] };

type Placement =
  | { person: Person }
  | Refused
  | { switchTo: NonNullable<SignInTransaction["switchTo"]> };

/**
 * Whose vault a Garmin account that just signed in goes to, and keeps its
 * tokens there: the person a one-time link was for; the owner; or, for a
 * household member, the member with this Garmin account (or a new one, with
 * an invite).
 */
async function place(env: Env, tx: SignInTransaction, signedIn: SignedIn): Promise<Placement> {
  const site = vaultOf(env);
  const keepIn = async (person: Person): Promise<Placement> => {
    try {
      await keep(personVault(env, person), signedIn);
      return { person };
    } catch (err) {
      if (err instanceof MemberRemovedError) {
        return {
          refused: ["You were removed", "Ask the person who invited you for a new invitation."],
        };
      }
      if (err instanceof SignedOutError) {
        return {
          refused: ["You logged out meanwhile", `This login wasn't saved. ${again(tx)}`],
        };
      }
      if (!(err instanceof WrongAccountError)) throw err;
      if (tx.role === "owner") {
        const { name } = signedIn;
        return {
          switchTo: { garminId: err.garminId, tokens: err.tokens, ...(name && { name }) },
        };
      }
      return {
        refused: [
          "That's another Garmin account",
          tx.kind === "signin"
            ? "Open the link in your chat again, and log in with the account you used before."
            : again(tx),
        ],
      };
    }
  };
  const member = await site.findMemberByGarmin(signedIn.garminId);

  if (tx.kind === "signin") {
    const person = tx.person ?? "owner";
    if (person === "owner" && member) return membersAccount(tx, member.name);
    return keepIn(person);
  }

  if (tx.role === "owner") {
    if (member) return membersAccount(tx, member.name);
    return keepIn("owner");
  }

  // Household member: their Garmin account says who they are
  if (member) return keepIn(member.id);
  if ((await site.getOwner()) === signedIn.garminId) return keepIn("owner");
  if (!tx.invite) {
    return {
      refused: [
        "You need an invitation",
        `This Garmin account isn't connected here. Ask for an invitation, then ${lowerFirst(again(tx))}`,
      ],
    };
  }
  const joined = await site.joinWithInvite(tx.invite, signedIn.garminId, signedIn.name);
  if (joined === "owner") return keepIn("owner");
  if (joined === "invite") {
    return {
      refused: [
        "Your invitation doesn't work any more",
        "It was used, or is over a week old. Ask for a new one.",
      ],
    };
  }
  if (joined === "full") {
    return {
      refused: [
        "There's no room left",
        `${LIMITS.maxMembers} people have joined already. Ask the person who invited you to make room.`,
      ],
    };
  }
  return keepIn(joined.id);
}

/** A member's Garmin account can't become the owner's */
function membersAccount(tx: SignInTransaction, name: string | undefined): Refused {
  return {
    refused: [
      name ? `That Garmin belongs to ${shortName(name)}` : "That Garmin belongs to someone else",
      `Log in with your own. ${tx.kind === "signin" ? "Open the link in your chat again." : again(tx)}`,
    ],
  };
}

/** Names go into plain-text messages that pages escape; keep them short. */
export function shortName(name: string): string {
  return name.slice(0, 60);
}

async function finish(
  env: Env,
  person: Person,
  id: string,
  tx: SignInTransaction,
  garminId?: string,
): Promise<Response> {
  const vault = vaultOf(env);
  await vault.deleteSignIn(id);
  if (tx.linkNonce) await vault.consumeLinkNonce(tx.linkNonce);
  // The person's own browser: "today" for the tools is their day, not UTC's
  if (tx.timeZone) await personVault(env, person).setTimeZone(tx.timeZone);
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    `${COOKIE}${id}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`,
  );
  if (tx.kind === "authorize") {
    if (tx.invite) headers.append("Set-Cookie", inviteCookie(""));
    const request = tx.authRequest!;
    // Grants belong to the person (removing a member revokes theirs); each
    // app (Claude, ChatGPT) gets its own.
    const by = tx.role === "owner" ? "password" : garminId;
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request,
      userId: person,
      metadata: {},
      scope: request.scope,
      props: { person, ...(person === "owner" && { by }) } satisfies GrantProps,
    });
    return page({
      title: "Done",
      above: TICK,
      body: `<p>Now you can ask:</p><p class="say">How did I sleep last night?</p>
<div class="end"><a class="go" href="${escapeHtml(redirectTo)}">Go back to ${escapeHtml(appName(tx))}</a></div>`,
      refresh: redirectTo,
      headers,
    });
  }
  return loggedInPage(headers);
}

/** `/no`: "No" on the pages that connect an app. Changes nothing. */
export function noPage(): Response {
  return page({ title: "OK, nothing was connected.", body: "<p>You can close this page.</p>" });
}

// ── The steps ─────────────────────────────────────────

function render(id: string, tx: SignInTransaction, shown: Shown = {}): Response {
  const form = formTo(tx.kind === "authorize" ? "/authorize" : "/signin", { tx: id });
  const { client } = tx;
  // An app we don't know gets access too: its address stays in sight
  const inTitle = tx.stage === "who" || tx.stage === "only-owner";
  const stranger = client && !client.app && !client.local && !inTitle;
  return stepPage(
    STEPS[tx.stage](tx, form, shown),
    shown,
    stranger ? `<p class="note">For ${escapeHtml(client.host)}</p>` : undefined,
  );
}

type ShowStep = (tx: SignInTransaction, form: Form, shown: Shown) => Step;

const NO = `<a class="quiet" href="/no">No</a>`;

/** The page that asks for access: which app it's for, and when to say no. */
function accessStep({ client }: SignInTransaction, more: string, rest: string): Step {
  const { app, local, name = "", host } = client!;
  const care = app
    ? `<p>Only if you just asked for this in ${app}. ${more}</p>`
    : local
      ? `<p>It calls itself ${escapeHtml(name)}. Only if you just asked for this. ${more}</p>`
      : `<p class="warn">We don't know this app. Go on only if you're setting it up yourself.</p>${more && `<p>${more}</p>`}`;
  return {
    title: `Let ${app ?? (local ? "an app on this computer" : host)} see your Garmin?`,
    body: care + rest,
  };
}

/** Its tools create, change and delete workouts */
const MORE = "It can change your workouts too.";

const STEPS: Record<SignInTransaction["stage"], ShowStep> = {
  // After an error, only what helps with it: they've read the rest
  who: (tx, form, { error }) =>
    accessStep(
      tx,
      error ? "" : MORE,
      form(
        pick("Yes, I set this up", undefined, { name: "as", value: "owner" }) +
          pick("Yes, I was invited", undefined, { name: "as", value: "member" }),
        `<div class="end">${NO}</div>`,
      ),
    ),
  "only-owner": (tx, form, { error, wrong, help = "" }) =>
    accessStep(
      tx,
      error ? "" : MORE,
      `${error && !wrong ? "" : OWN_PASSWORD_HINT}${form(ownPasswordField(wrong), end("Allow", NO + help))}`,
    ),
  passphrase: (_tx, form, { wrong, help = "" }) => ({
    title: "Enter your own password",
    body: `${OWN_PASSWORD_HINT}${form(ownPasswordField(wrong), end("Allow", NO + help))}`,
  }),
  invite: (_tx, form, { wrong, typed }) => ({
    title: "Enter your invitation code",
    body: `<p>It's in the invitation you got.</p>${form(
      field({
        name: "invite",
        label: "Code",
        autocomplete: "off",
        value: typed,
        wrong,
        attributes: `autocapitalize="characters" spellcheck="false"`,
      }),
      end("Next"),
    )}${form("", `<input type="hidden" name="invite" value=""><button class="quiet">I joined before</button>`)}`,
  }),
  garmin: (tx, form, shown) =>
    garminStep(
      form,
      shown,
      tx.role === "member" || isMember(tx.person)
        ? {
            hint: "With your own Garmin account.",
            kept: "is locked away on the server of the person who invited you",
          }
        : { kept: "is locked away on your own server" },
    ),
  mfa: (_tx, form, shown) => codeStep(form, shown),
  switch: (tx, form) => ({
    title: "Use this Garmin account instead?",
    body: `<p>You used another one before. All your assistants will see this one. You may have to connect some again.</p>${form(
      "",
      `<input type="hidden" name="account" value="${escapeHtml(tx.switchTo?.garminId ?? "")}">
<div class="end"><button class="go" name="switch" value="yes">Use this one</button><button class="quiet" name="switch" value="no">Keep the other one</button></div>`,
    )}`,
  }),
};

/** Before the password, the invite or Garmin: still free to answer "who" differently. */
function isWho(stage: SignInTransaction["stage"]): boolean {
  return stage === "who" || stage === "passphrase" || stage === "invite";
}

function isMember(person: Person | undefined): boolean {
  return person !== undefined && person !== "owner";
}

/** Who gets access, in a sentence: "Go back to Claude". */
function appName({ client }: SignInTransaction): string {
  return client?.app ?? (client?.local ? "the app" : (client?.host ?? "your assistant"));
}

/** How to start over, as a sentence. */
function again(tx: SignInTransaction): string {
  return tx.kind === "signin" ? NEW_LINK : `Go back to ${appName(tx)} and connect again.`;
}

// ── What went wrong ───────────────────────────────────

const lockedOut = (ms: number) => `Too many wrong tries. ${waitTitle(ms)}.`;

export function ownPasswordError({
  retryAfterMs,
  forAll,
}: Exclude<PassphraseResult, { ok: true }>): Shown {
  if (retryAfterMs && forAll) {
    return {
      error: `Locked for ${hours(retryAfterMs)}, or until you change your own password.`,
      help: newOwnPassword(
        "Change my password",
        "There were too many wrong tries, perhaps by someone else. ",
      ),
    };
  }
  return {
    error: retryAfterMs ? lockedOut(retryAfterMs) : "That password isn't right. Try again.",
    wrong: !retryAfterMs,
  };
}

function inviteError(retryAfterMs?: number): string {
  return retryAfterMs
    ? lockedOut(retryAfterMs)
    : "That code doesn't work. If it was used, or is over a week old, ask for a new one.";
}

function expiredPage(): Response {
  return stopPage(
    "Please start again",
    "This page was open too long, or in another browser. Go back to your chat and start again.",
    400,
  );
}

function tooManyPage(retryAfterMs: number): Response {
  return stopPage(
    waitTitle(retryAfterMs),
    "There were too many tries from your network.",
    429,
    retryAfterMs,
  );
}

/** Keeps the code of an invitation in the browser that opened it; "" forgets it. */
export function inviteCookie(code: string): string {
  return `${INVITE_COOKIE}=${code}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${code ? 86_400 : 0}`;
}

/**
 * Who's asking, for rate limits: the IP (an IPv6 address's /64, which is what
 * one connection gets), hashed. The records expire within a day.
 */
export async function clientKey(request: Request): Promise<string> {
  return (await sha256Hex(ipNetwork(request.headers.get("CF-Connecting-IP") ?? ""))).slice(0, 32);
}

function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
