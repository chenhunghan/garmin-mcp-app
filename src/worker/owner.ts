/**
 * `/owner`: the owner's settings, behind their own password. A short list
 * (their Garmin, the family, updates); each line opens one question. A sign-in
 * lasts 30 minutes (a `__Host-` cookie whose hash the vault keeps); every form
 * that changes something also carries a token derived from it. Removing a
 * member deletes their vault and revokes their apps' grants.
 */
import { clientKey, ownPasswordError, shortName } from "./authorize.js";
import { personVault, vaultOf, type Env, type Person } from "./env.js";
import {
  OWN_PASSWORD_HINT,
  ask,
  copyScript,
  escapeHtml,
  ownPasswordField,
  page,
  pick,
} from "../html.js";
import { LIMITS, formatInviteCode, type Invite, type Latest, type Member } from "./vault.js";

const COOKIE = "__Host-rc-owner";
const PACKAGE_URL =
  "https://raw.githubusercontent.com/chenhunghan/garmin-mcp-app/main/package.json";
const UPDATES_GUIDE =
  "https://github.com/chenhunghan/garmin-mcp-app#claude-web-and-mobile-chatgpt-web-self-host-free";

const FAMILY = "/owner?see=family";
/** Nothing to do here: back to the list. `quiet`: another choice under it */
const ok = (quiet = "") => `<div class="end"><a class="go" href="/owner">OK</a>${quiet}</div>`;

/** Keeps the Worker running for this after its answer: ctx.waitUntil */
type After = (work: Promise<unknown>) => void;

export async function handleOwner(
  request: Request,
  env: Env,
  version: string,
  after: After,
): Promise<Response> {
  const vault = vaultOf(env);
  const session = cookie(request, COOKIE) ?? "";
  const signedIn = await vault.checkSession(session);

  if (request.method === "POST") {
    const form = await request.formData().catch(() => null);
    if (!form) return new Response("Not a form from this page", { status: 400 });
    const action = String(form.get("action") ?? "");
    if (action === "login") return login(request, env, String(form.get("passphrase") ?? ""));
    if (!signedIn || String(form.get("csrf") ?? "") !== (await csrfToken(session))) {
      return redirect("/owner");
    }
    const id = String(form.get("id") ?? "");
    switch (action) {
      case "logout":
        await vault.endSession(session);
        return redirect("/owner", clearCookie());
      case "invite": {
        const invite = await vault.createInvite();
        return redirect(invite ? `/owner?invite=${invite.id}` : `${FAMILY}&full`);
      }
      case "cancel-invite":
        await vault.cancelInvite(id);
        return redirect(FAMILY);
      case "remove":
        await removeMember(env, id);
        return redirect(FAMILY);
      case "disconnect":
        // Revoking takes a while to reach everywhere: this ends the old ones at once
        await vault.endOldGrants();
        await revokeGrants(env, "owner");
        return redirect("/owner?see=disconnected");
    }
    return redirect("/owner");
  }

  if (!signedIn) return loginPage();
  const { searchParams, origin } = new URL(request.url);
  const csrf = await csrfToken(session);
  /** A form with one button, for what changes something */
  const button = (action: string, label: string, cls: "go" | "quiet", id = "") =>
    `<form method="post" action="/owner">${Object.entries({ csrf, action, ...(id && { id }) })
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`)
      .join("")}<button class="${cls}">${label}</button></form>`;

  const invite = searchParams.get("invite");
  if (invite) {
    const open = (await vault.listInvites()).find((i) => i.id === invite);
    return open ? invitePage(open, origin, button) : redirect(FAMILY);
  }
  const person = searchParams.get("person");
  if (person) {
    const member = await vault.getMember(person);
    return member ? removePage(member, button) : redirect(FAMILY);
  }
  switch (searchParams.get("see")) {
    case "garmin":
      return garminPage(env);
    case "disconnect":
      return disconnectPage(button);
    case "disconnected":
      return page({
        title: "All assistants are disconnected",
        body: `<p>Connect the ones you use again.</p>
<div class="end"><a class="go" href="/">Start</a><a class="quiet" href="/owner">Not now</a></div>`,
      });
    case "family":
      return familyPage(env, searchParams.has("full"), button);
    case "updates":
      return updatesPage(version, await latestVersion(env, after));
  }
  return settings(env, version, button, after);
}

type Button = (action: string, label: string, cls: "go" | "quiet", id?: string) => string;

async function login(request: Request, env: Env, passphrase: string): Promise<Response> {
  const vault = vaultOf(env);
  const check = await vault.checkPassphrase(passphrase, await clientKey(request));
  if (!check.ok) return loginPage(ownPasswordError(check.retryAfterMs));
  const secret = await vault.createSession();
  return redirect(
    "/owner",
    `${COOKIE}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${LIMITS.sessionMs / 1000}`,
  );
}

function loginPage({ error, wrong }: { error?: string; wrong?: boolean } = {}): Response {
  return page({
    title: "Settings",
    error,
    body: `${OWN_PASSWORD_HINT}<form method="post" action="/owner"><input type="hidden" name="action" value="login">
<div class="fields">${ownPasswordField(wrong)}</div><div class="end"><button class="go">Next</button>${ask(
      "I forgot it",
      "In Cloudflare, open this Worker, then Settings, then Variables and Secrets. Change <b>OWNER_PASSPHRASE</b> to a new password. Assistants stay connected.",
    )}</div></form>`,
    status: error ? 400 : 200,
  });
}

async function settings(
  env: Env,
  version: string,
  button: Button,
  after: After,
): Promise<Response> {
  const vault = vaultOf(env);
  const [tokens, members, latest] = await Promise.all([
    vault.loadTokens(),
    vault.listMembers(),
    latestVersion(env, after),
  ]);
  const others = members.length;
  const update =
    latest && newer(latest.version, version)
      ? `Version ${latest.version} is out`
      : latest?.recent
        ? "Up to date"
        : `Version ${version}`;
  return page({
    title: "Settings",
    body: `<div class="fields">${
      pick("Your Garmin", tokens ? "Connected" : "Not connected", { href: "/owner?see=garmin" }) +
      pick("Family", others ? `You and ${others} more` : "Only you", { href: FAMILY }) +
      pick("Updates", update, { href: "/owner?see=updates" })
    }</div><div class="end">${button("logout", "Close settings", "quiet")}</div>`,
  });
}

async function garminPage(env: Env): Promise<Response> {
  const vault = vaultOf(env);
  const [tokens, name, account] = await Promise.all([
    vault.loadTokens(),
    vault.getName(),
    vault.getOwner(),
  ]);
  const disconnect = `<a class="quiet" href="/owner?see=disconnect">Disconnect all assistants</a>`;
  return tokens
    ? page({
        title: "Your Garmin is connected",
        body: `${name ? `<p>As ${escapeHtml(shortName(name))}.</p>` : ""}${ok(`<a class="quiet" href="/">Add another assistant</a>${disconnect}`)}`,
      })
    : page({
        title: "Your Garmin isn't connected",
        body: `<p>Add this to your assistant, and you log in to Garmin on the way.</p>
<div class="end"><a class="go" href="/">Start</a><a class="quiet" href="/owner">Not now</a>${account ? disconnect : ""}</div>`,
      });
}

/** Also for whoever connected with a Garmin account that was the owner's once: Family doesn't show them. */
function disconnectPage(button: Button): Response {
  return page({
    title: "Disconnect all assistants?",
    body: `<p>They can't see your Garmin until you connect them again. Your family's stay connected.</p>
<div class="end">${button("disconnect", "Disconnect", "go")}<a class="quiet" href="/owner?see=garmin">Keep them</a></div>`,
  });
}

async function familyPage(env: Env, full: boolean, button: Button): Promise<Response> {
  const vault = vaultOf(env);
  const [members, invites, day] = await Promise.all([
    vault.listMembers(),
    vault.listInvites(),
    dayFormat(env),
  ]);
  const people = members.map((m) =>
    pick(shortName(m.name ?? "Family member"), `Joined ${day(m.joinedAt)}`, {
      href: `/owner?person=${encodeURIComponent(m.id)}`,
    }),
  );
  const waiting = invites.map((i) =>
    pick("Invitation", `Until ${day(i.exp)}`, { href: `/owner?invite=${i.id}` }),
  );
  const list = [...people, ...waiting].join("");
  return page({
    title: "Family",
    error: full ? `${LIMITS.maxInvites} invitations are waiting. Cancel one first.` : undefined,
    body: `${full ? "" : "<p>Everyone sees only their own Garmin.</p>"}${list && `<div class="fields">${list}</div>`}
<div class="end">${
      members.length < LIMITS.maxMembers
        ? button("invite", "Invite someone", "go")
        : `<p>${LIMITS.maxMembers} people have joined, which is the most.</p>`
    }<a class="quiet" href="/owner">Back</a></div>`,
  });
}

/** One open invitation, just made or still waiting: the message to send. */
async function invitePage(invite: Invite, origin: string, button: Button): Promise<Response> {
  // The code by itself too: their assistant may open another browser than this link does
  const message = escapeHtml(
    `Ask your assistant about your own Garmin: ${origin}/join?code=${invite.code} (code ${formatInviteCode(invite.code)})`,
  );
  return page({
    title: "Invite someone",
    body: `<p>Send this to one person. They see only their own Garmin.</p><p class="say">${message}</p>
<div class="end"><a class="go" href="${FAMILY}" data-copy="${message}">Copy the invitation</a>${button("cancel-invite", "Cancel the invitation", "quiet", invite.id)}</div>`,
    script: await copyScript(),
  });
}

function removePage(member: Member, button: Button): Response {
  return page({
    title: `Remove ${member.name ? shortName(member.name) : "this person"}?`,
    body: `<p>Their Garmin login is deleted here, and their assistants are disconnected. Nothing changes in Garmin. You can invite them again.</p>
<div class="end">${button("remove", "Remove", "go", member.id)}<a class="quiet" href="${FAMILY}">Keep</a></div>`,
  });
}

/** A newer version stays true however old the answer is; "up to date" doesn't. */
function updatesPage(version: string, latest: Latest | null): Response {
  if (latest && newer(latest.version, version)) {
    return page({
      title: `Version ${latest.version} is out`,
      body: `<p>You have ${escapeHtml(version)}. New ones come by themselves within a day.</p>${ok(
        ask(
          "It didn't come",
          `Updates may not be turned on: <a href="${UPDATES_GUIDE}">see how</a>. To update now, open your copy on GitHub, then <b>Actions</b>, <b>Update garmin-mcp-app</b> and <b>Run workflow</b>.`,
        ),
      )}`,
    });
  }
  return page({
    title: latest?.recent ? "You're up to date" : `You have version ${version}`,
    body: `<p>${latest?.recent ? `You have version ${escapeHtml(version)}. ` : ""}New ones come by themselves.</p>${ok()}`,
  });
}

/** Days as the owner's calendar has them. */
async function dayFormat(env: Env): Promise<(ms: number) => string> {
  const timeZone = await vaultOf(env).getTimeZone();
  const format = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    ...(timeZone && { timeZone }),
  });
  return (ms) => format.format(ms);
}

/** Deletes the member, their vault, and every grant their apps hold. */
export async function removeMember(env: Env, id: string): Promise<void> {
  const vault = vaultOf(env);
  if (!(await vault.getMember(id))) return;
  await personVault(env, id).wipe();
  await revokeGrants(env, id);
  // Off the list last: if this stops halfway, Family still has the button to go on
  await vault.removeMember(id);
}

/** Ends every connection that a person's assistants have. */
async function revokeGrants(env: Env, person: Person): Promise<void> {
  let cursor: string | undefined;
  do {
    const grants = await env.OAUTH_PROVIDER.listUserGrants(person, cursor ? { cursor } : undefined);
    for (const grant of grants.items) await env.OAUTH_PROVIDER.revokeGrant(grant.id, person);
    cursor = grants.cursor;
  } while (cursor);
}

/**
 * The latest release this server knows of. No page waits for GitHub: when the
 * answer isn't recent, a new one is fetched meanwhile, for the next page.
 */
async function latestVersion(env: Env, after: After): Promise<Latest | null> {
  const latest = await vaultOf(env).getLatest();
  if (!latest?.recent) after(askGitHub(env));
  return latest;
}

/** Keeps main's version (package.json) in the owner's vault. */
async function askGitHub(env: Env): Promise<void> {
  try {
    const res = await fetch(PACKAGE_URL, {
      headers: { "User-Agent": "garmin-mcp-app-self-hosted" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return;
    const { version } = (await res.json()) as { version?: unknown };
    if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)) {
      await vaultOf(env).setLatest(version);
    }
  } catch {
    // Offline or GitHub is down: what's known stays, and the next page asks again
  }
}

/** Whether version `a` is newer than `b` (x.y.z). */
export function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

async function csrfToken(session: string): Promise<string> {
  const d = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`csrf:${session}`)),
  );
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function redirect(location: string, setCookie?: string): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  if (setCookie) headers.set("Set-Cookie", setCookie);
  return new Response(null, { status: 303, headers });
}

function clearCookie(): string {
  return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
