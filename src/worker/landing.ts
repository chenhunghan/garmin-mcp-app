/**
 * `/`: how to add this server to an assistant, one step at a time. Public: it
 * shows nothing about the people using the server. Each step is its own
 * address, so the back button works. People who were invited (join.ts) take
 * the same steps, from `/?invited`.
 */
import { keyBytes } from "./crypto.js";
import type { Env } from "./env.js";
import { ask, copyScript, escapeHtml, page, pick } from "../html.js";

export const DISCLAIMER =
  "Unofficial; not affiliated with or endorsed by Garmin. Garmin is a trademark of Garmin Ltd.";

const MUSE_GUIDE = "https://raw.githubusercontent.com/chenhunghan/garmin-mcp-app/main/docs/muse.md";

interface Assistant {
  /** In a sentence: "Claude", "your assistant" */
  name: string;
  /** What to do there after copying. Trusted HTML; the button names are from the assistant's help pages (December 2026) */
  add: string;
  /** Where to do it, when we know the address */
  open?: string;
}

const steps = (...items: string[]) => `<ol>${items.map((i) => `<li>${i}</li>`).join("")}</ol>`;

const ASSISTANTS: Record<string, Assistant> = {
  chatgpt: {
    name: "ChatGPT",
    add: steps(
      "Press <b>+</b>, then <b>Add custom MCP server</b>.",
      "Give it a name and paste the address.",
      "Press <b>I understand and want to continue</b>, then <b>Create as a plugin</b>.",
    ),
    open: "https://chatgpt.com/plugins",
  },
  claude: {
    name: "Claude",
    add: `<p>Easiest on a computer. Then it's on your phone too.</p>${steps(
      "Press <b>+ Add</b>, then <b>Add custom connector</b>.",
      "Paste, and press <b>Continue</b>.",
      "Press <b>Add</b>, then <b>Connect</b>.",
    )}`,
    open: "https://claude.ai/customize/connectors",
  },
  muse: { name: "Muse", add: "<p>Then open the link Muse sends you.</p>" },
  other: {
    name: "your assistant",
    add: "<p>Paste it where your assistant asks for a connector's address.</p>",
  },
};

export async function landing(request: Request, env: Env, version: string): Promise<Response> {
  const missing = await notReady(env);
  if (missing) return missing;
  const { origin, searchParams } = new URL(request.url);
  const key = searchParams.get("for") ?? "";
  const assistant = Object.hasOwn(ASSISTANTS, key) ? ASSISTANTS[key] : undefined;
  if (!assistant) return whichAssistant(version, searchParams.has("invited"));
  return searchParams.get("then") === "add"
    ? addIt(key, assistant)
    : copyIt(key, assistant, origin);
}

function whichAssistant(version: string, invited: boolean): Response {
  const picks = Object.entries(ASSISTANTS).map(([key, a]) =>
    pick(key === "other" ? "Another one" : a.name, undefined, { href: `/?for=${key}` }),
  );
  // Settings are the owner's
  const end = invited
    ? ""
    : `<div class="end"><a class="quiet" href="/owner">Settings</a>${ask(
        "Who made this?",
        `${DISCLAIMER} This is garmin-mcp-app ${escapeHtml(version)}.`,
      )}</div>`;
  return page({
    title: "Which assistant do you use?",
    body: `<div class="fields">${picks.join("")}</div>${end}`,
  });
}

async function copyIt(key: string, { name }: Assistant, origin: string): Promise<Response> {
  const muse = key === "muse";
  const copied = escapeHtml(
    muse
      ? `Install garmin-mcp-app. My Worker is ${origin}\nFollow ${MUSE_GUIDE} for the setup.`
      : `${origin}/mcp`,
  );
  return page({
    title: muse ? "Copy this message" : "Copy your address",
    body: `<p>${name[0]!.toUpperCase()}${name.slice(1)} ${muse ? "needs" : "asks for"} it next.</p><p class="say">${copied}</p>
<div class="end"><a class="go" href="/?for=${key}&amp;then=add" data-copy="${copied}">Copy</a></div>`,
    script: await copyScript(),
  });
}

function addIt(key: string, { name, add, open }: Assistant): Response {
  const again = `<a class="quiet" href="/?for=${key}">Copy it again</a>`;
  return page({
    title: open ? `Add it in ${name}` : `Paste it in ${name}`,
    body: `${add}<div class="end">${
      // A new tab, so the steps stay open
      open ? `<a class="go" href="${open}" target="_blank" rel="noopener">Open ${name}</a>` : ""
    }${again}</div>`,
  });
}

/** What whoever deployed this still has to do before anyone can connect. */
async function notReady(env: Env): Promise<Response | null> {
  const toDo = (title: string, last: string) =>
    page({
      title,
      body: `${steps(
        `In <a href="https://dash.cloudflare.com" target="_blank" rel="noopener">Cloudflare</a>, open this Worker.`,
        "Go to <b>Settings</b>, then <b>Variables and Secrets</b>.",
        last,
      )}<div class="end"><a class="go" href="/">I've done it</a></div>`,
    });
  if (!env.OWNER_PASSPHRASE) {
    return toDo(
      "Make up a password first",
      "Add a secret named <b>OWNER_PASSPHRASE</b>: a password only you know, not your Garmin one, best with at least 6 characters.",
    );
  }
  const key = env.TOKEN_ENCRYPTION_KEY?.trim();
  const badKey =
    !!key &&
    (await keyBytes(key).then(
      () => false,
      () => true,
    ));
  return badKey
    ? toDo(
        "The encryption key is too short",
        "Delete <b>TOKEN_ENCRYPTION_KEY</b>, and this server makes its own. Or set 64 hex characters.",
      )
    : null;
}
