/**
 * `/join?code=…`: the page an invitation opens. Says who invited you and who
 * keeps your login, then goes on to the same steps as everyone's (landing.ts).
 * Opening it doesn't use the invitation up (link previews); joining does. The
 * browser keeps the code in a cookie, so nobody types it when they connect
 * from this browser.
 */
import { clientKey, inviteCookie, shortName } from "./authorize.js";
import { vaultOf, type Env } from "./env.js";
import { ask, page } from "../html.js";
import { waitTitle } from "../signin-forms.js";
import { normalizeInviteCode } from "./vault.js";

/** Invitations one IP may open per 10 minutes: guessing codes here gets nowhere. */
const VIEWS_PER_IP = 30;

export async function joinPage(request: Request, env: Env): Promise<Response> {
  const vault = vaultOf(env);
  const limit = await vault.rateLimit(`join:${await clientKey(request)}`, VIEWS_PER_IP, 600_000);
  if (!limit.ok) {
    return page({
      title: waitTitle(limit.retryAfterMs),
      body: "<p>Too many invitations were opened from your network.</p>",
      status: 429,
    });
  }
  const code = new URL(request.url).searchParams.get("code") ?? "";
  const invite = await vault.findInvite(normalizeInviteCode(code));
  if (!invite) {
    return page({
      title: "This invitation doesn't work any more",
      body: `<p>Each one works once, for a week. Ask for a new one.</p>
<div class="end"><a class="quiet" href="/?invited">I joined before</a></div>`,
      status: 410,
    });
  }
  const owner = await vault.getName();
  return page({
    title: owner ? `${shortName(owner)} invited you` : "You're invited",
    body: `<p>Ask your assistant about your Garmin. Only you see it in your chats.</p>
<p>Your Garmin login is kept on ${owner ? "a server they run" : "the server of whoever invited you"}, so join only if you trust them.</p>
<div class="end"><a class="go" href="/?invited">Start</a>${ask(
      "How do I leave?",
      "Remove it in your assistant, and ask the person who invited you to remove you. That deletes your login from their server.",
    )}</div>`,
    headers: { "Set-Cookie": inviteCookie(invite.code) },
  });
}
