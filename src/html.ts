/** Server-rendered pages, one question each: no scripts but the two here, allowed by their hashes, and nothing third-party. */

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

const STYLE = `
:root { color-scheme: light dark; --main: #0b6b62; --on-main: #fff; --bg: #e9f6f3; --around: #e2e9e7; --field: #fff;
  --fg: #16181d; --soft: #454b57; --line: #7a8291; --bad: #a4161a; --note: #ffe9a8; --on-note: #4a3800; }
@media (prefers-color-scheme: dark) { :root { --main: #7fd8cb; --on-main: #05231f; --bg: #141d1b; --around: #0b1110;
  --field: #1f2c29; --fg: #eef0f4; --soft: #bac1ce; --line: #8790a0; --bad: #ff9a94; --note: #4d3c00; --on-note: #ffedb8; } }
* { box-sizing: border-box; }
/* Sizes in rem follow the text size people set in their browser, or on their iPhone */
@media (hover: none) { @supports (font: -apple-system-body) { html { font: -apple-system-body; } } }
body { margin: 0; background: var(--bg); color: var(--fg); font-size: 1.0625rem; line-height: 1.45;
  font-family: ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { display: flex; flex-direction: column; max-width: 27.5rem; margin: 0 auto; padding: clamp(28px, 8vh, 64px) 24px 32px; }
form { display: contents; }
h1 { font-size: 1.75rem; line-height: 1.2; letter-spacing: -0.01em; margin: 0; text-wrap: balance; overflow-wrap: anywhere; }
p { margin: 12px 0 0; color: var(--soft); text-wrap: pretty; overflow-wrap: anywhere; }
b { color: var(--fg); }
a { color: inherit; }
ol { margin: 14px 0 0; padding-left: 1.5em; color: var(--soft); } li { margin: 8px 0; padding-left: 4px; overflow-wrap: anywhere; }
.fields { margin-top: 22px; display: grid; gap: 14px; }
label { display: block; margin-bottom: 6px; font-weight: 600; }
input { width: 100%; min-height: 3.4rem; padding: 8px 16px; border: 1.5px solid var(--line); border-radius: 16px;
  background: var(--field); color: var(--fg); font: inherit; font-size: 1.1875rem; }
input[type="file"] { padding: 14px 16px; font-size: 1rem; }
input[aria-invalid] { border: 2.5px solid var(--bad); }
/* For password managers: which login this is. Not display: none, which some of them skip */
input.whose { position: absolute; width: 1px; height: 1px; min-height: 0; padding: 0; border: 0; opacity: 0; pointer-events: none; }
:focus-visible { outline: 3px solid var(--main); outline-offset: 2px; }
.pick { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: 3.6rem;
  padding: 10px 18px; border: 2px solid transparent; border-radius: 16px; background: var(--field); color: var(--fg); text-align: left;
  text-decoration: none; font: inherit; font-size: 1.1875rem; font-weight: 600; cursor: pointer; overflow-wrap: anywhere; }
.pick::after { content: ""; flex: none; width: 9px; height: 9px; border: solid var(--line); border-width: 2.5px 2.5px 0 0; transform: rotate(45deg); }
.pick small { display: block; font-size: 1rem; font-weight: 400; color: var(--soft); }
.end { margin-top: 26px; display: grid; gap: 6px; }
.go { display: grid; place-items: center; width: 100%; min-height: 3.5rem; padding: 8px 20px; border: 2px solid transparent; border-radius: 99px;
  background: var(--main); color: var(--on-main); text-align: center; text-decoration: none; font: inherit; font-size: 1.1875rem; font-weight: 700; cursor: pointer; }
.quiet { display: grid; place-items: center; width: 100%; min-height: 2.75rem; margin: 0; padding: 0; border: 0; background: none; color: var(--soft);
  text-align: center; text-decoration: underline; text-underline-offset: 3px; font: inherit; font-size: 1rem; cursor: pointer; }
form + form .quiet { margin-top: 6px; }
/* A button whose answer is on its way (BUSY_SCRIPT): its own words stay in their place, unseen, so it keeps its size and its name */
button[aria-disabled] { position: relative; cursor: progress; } .was { opacity: 0; }
.busy { position: absolute; inset: 0; display: flex; flex-wrap: wrap; place-content: center; align-items: center; gap: 0 0.6em;
  /* However large the text is set, a long word fits a phone */ font-size: min(1em, 10vw); }
@media (prefers-reduced-motion: no-preference) {
  .busy::before { content: ""; flex: none; width: 1em; height: 1em; border: 2.5px solid; border-right-color: transparent; border-radius: 50%; animation: turn 1s linear infinite; }
  @keyframes turn { to { transform: rotate(1turn); } }
}
.told { position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); }
.still { margin: 6px 0; font-size: 1rem; text-align: center; }
details.quiet { display: block; text-decoration: none; } details.quiet summary { min-height: 2.75rem; display: grid; place-items: center; list-style: none; cursor: pointer;
  text-decoration: underline; text-underline-offset: 3px; }
details.quiet summary::-webkit-details-marker { display: none; }
details.quiet p { margin: 0 0 10px; text-align: left; font-size: 1rem; }
.error { margin: 14px 0 0; color: var(--bad); font-weight: 600; }
.note { align-self: flex-start; margin: 0 0 14px; padding: 4px 12px; border-radius: 99px; background: var(--note); color: var(--on-note); font-size: 0.9375rem; font-weight: 600; }
.warn { margin-top: 16px; padding: 12px 16px; border-radius: 16px; background: var(--note); color: var(--on-note); }
.big { margin: 16px 0 0; color: var(--fg); font-size: 2.125rem; line-height: 1.15; font-weight: 700; }
.big + p { margin-top: 2px; }
.say { margin-top: 14px; padding: 14px 16px; border-radius: 18px 18px 18px 5px; background: var(--field); color: var(--fg); font-size: 1.125rem; user-select: all; }
.tick { width: 60px; height: 60px; margin: 8px 0 22px; border-radius: 50%; background: var(--main); display: grid; place-items: center; }
.tick::after { content: ""; width: 13px; height: 25px; border: solid var(--on-main); border-width: 0 5px 5px 0; transform: translateY(-4px) rotate(45deg); }
@media (forced-colors: active) { .tick { display: none; } }
@media (min-width: 600px) and (min-height: 620px) {
  body { background: var(--around); min-height: 100vh; display: grid; place-items: center; }
  main { width: min(25rem, 100% - 48px); min-height: 35rem; margin: 24px; padding: 36px 30px 24px; border-radius: 28px; background: var(--bg); }
  .end { margin-top: auto; padding-top: 26px; }
}
`;

/**
 * Links with `data-copy` copy that text, then go on. One script for every page,
 * allowed by its hash. Where a browser refuses to copy, or can't (some apps'
 * own), it selects the text to copy by hand, and the next press goes on.
 */
const COPY_SCRIPT = `document.querySelectorAll("a[data-copy]").forEach(function(b){b.setAttribute("aria-live","polite");b.addEventListener("click",function(e){if(b.dataset.byHand)return;e.preventDefault();new Promise(function(done){done(navigator.clipboard.writeText(b.dataset.copy))}).then(function(){b.textContent="Copied";setTimeout(function(){location.href=b.href},500)},function(){b.dataset.byHand="1";b.textContent="I copied it";getSelection().selectAllChildren(document.querySelector(".say"))})})})`;
let copyHash: string | undefined;

/** The `script` option for pages with copy buttons. */
export async function copyScript(): Promise<{ source: string; sha256: string }> {
  return { source: COPY_SCRIPT, sha256: (copyHash ??= await sha256Base64(COPY_SCRIPT)) };
}

/**
 * On every page with a form: the pressed button says that its answer is on its
 * way, and a second press sends nothing. The words are the button's own
 * `data-busy` (see `takesLong`) or the page's. A screen reader hears them once,
 * from a status beside the button, whose name stays as it was. Not `disabled`:
 * that would lose the focus and the button's value. Without scripts, and after
 * the browser's Back or Stop, it's a button like any other.
 */
const BUSY_SCRIPT = `
(() => {
  const statuses = new Map();
  const { navigation } = window;
  let sent, late, stuck;
  const element = (name, className) => Object.assign(document.createElement(name), { className });
  const restore = () => {
    clearTimeout(late);
    clearTimeout(stuck);
    if (!sent) return;
    const { button, was, status } = sent;
    sent = undefined;
    button.removeAttribute("aria-disabled");
    button.replaceChildren(...was.childNodes);
    status.className = "told";
    status.textContent = "";
  };
  for (const button of document.querySelectorAll("form button")) {
    const status = element("p", "told");
    status.setAttribute("role", "status");
    button.after(status);
    statuses.set(button, status);
  }
  addEventListener("submit", (event) => {
    if (sent) return event.preventDefault();
    const button = event.submitter ?? event.target.querySelector("button");
    const { busy = document.body.dataset.busy, still } = button.dataset;
    const status = statuses.get(button), was = element("span", "was"), now = element("span", "busy");
    was.append(...button.childNodes);
    now.setAttribute("aria-hidden", "true");
    now.textContent = status.textContent = busy;
    button.append(was, now);
    button.setAttribute("aria-disabled", "true");
    sent = { button, was, status };
    if (still) late = setTimeout(() => {
      status.className = "still";
      status.textContent = still;
    }, 8000);
    // An older browser doesn't tell when the person stops the page
    if (!navigation) stuck = setTimeout(restore, 30000);
  });
  addEventListener("pageshow", restore);
  navigation?.addEventListener("navigateerror", restore);
})();
`;
/** Of BUSY_SCRIPT, for `page`, which can't wait for it to be counted. After a change, tests/html.test.ts says the new one. */
const BUSY_SHA256 = "/EsH5VOk4QmdnBYJX5eIK+GUVkHqMkdnUzaj6vgrAKg=";

/** For a `<button`: what it says while its answer is on its way, and beside it if that takes more than 8 seconds. */
export const takesLong = (busy: string, still: string): string =>
  ` data-busy="${escapeHtml(busy)}" data-still="${escapeHtml(still)}"`;

export interface Field {
  name: string;
  label: string;
  type?: string;
  value?: string;
  /**
   * What it is, for password managers and phones: "username",
   * "current-password", "new-password", "one-time-code", … or "off" for what
   * nobody saves. Never "off" for a PIN or password: remembering it, or typing
   * it from paper, is what many people can't do (WCAG 2.2, 3.3.8).
   */
  autocomplete: string;
  /** What was wrong with it, on the page as `error`: the field is marked, read out with the error, and gets the cursor */
  wrong?: boolean;
  /** Trusted HTML, such as `inputmode="numeric"` */
  attributes?: string;
  optional?: boolean;
}

export function field(o: Field): string {
  return `<div><label for="${o.name}">${escapeHtml(o.label)}</label><input id="${o.name}" name="${o.name}" type="${o.type ?? "text"}"${
    o.value ? ` value="${escapeHtml(o.value)}"` : ""
  } autocomplete="${o.autocomplete}"${o.optional ? "" : " required"}${o.wrong ? ` aria-invalid="true" aria-describedby="error" autofocus` : ""}${
    o.attributes ? ` ${o.attributes}` : ""
  }></div>`;
}

/**
 * Says which login a password on its own is, so a password manager saves and
 * offers it under this name. All servers on one Cloudflare account count as
 * one site to it (workers.dev is a public suffix), so the name says which.
 */
export function whose(name: string): string {
  return `<input class="whose" name="username" value="${escapeHtml(name)}" autocomplete="username" readonly tabindex="-1" aria-hidden="true">`;
}

/**
 * The owner's own password, and the line that tells it apart from Garmin's,
 * which people type here otherwise. The same words wherever it's asked.
 */
export const OWN_PASSWORD_HINT = "<p>The password you made up, not Garmin's.</p>";

export function ownPasswordField(wrong = false): string {
  return (
    whose("My Garmin server") +
    field({
      name: "passphrase",
      label: "Your own password",
      type: "password",
      autocomplete: "current-password",
      wrong,
    })
  );
}

/** For whoever can't use their own password: how to set another, to open. */
export const newOwnPassword = (question: string, why = ""): string =>
  ask(
    question,
    `${why}In Cloudflare, open this Worker, then Settings, then Variables and Secrets. Change <b>OWNER_PASSPHRASE</b> to a new password. Assistants stay connected.`,
  );

/** One answer to choose: a link, or a button that sends `name=value`. */
export function pick(
  label: string,
  small: string | undefined,
  to: { href: string } | { name: string; value: string },
): string {
  const text = `<span>${escapeHtml(label)}${small ? `<small>${escapeHtml(small)}</small>` : ""}</span>`;
  return "href" in to
    ? `<a class="pick" href="${escapeHtml(to.href)}">${text}</a>`
    : `<button class="pick" name="${to.name}" value="${escapeHtml(to.value)}">${text}</button>`;
}

/** Details on request: a quiet question under the button that opens a short answer. `answer` is trusted HTML. */
export function ask(question: string, answer: string): string {
  return `<details class="quiet"><summary>${escapeHtml(question)}</summary><p>${answer}</p></details>`;
}

export interface PageOptions {
  /** The question or message, as the page's one heading. Plain text. */
  title: string;
  /** Trusted HTML under the heading: escape every value interpolated into it */
  body?: string;
  /** What went wrong, plain text: under the heading, and first in the tab's title */
  error?: string;
  /** Trusted HTML above the heading: a note such as "Practice", or `TICK` */
  above?: string;
  status?: number;
  /**
   * Go on to this address by itself, at once (meta refresh): a wait that can't
   * be stopped fails WCAG 2.2.1. Used to send people back to
   * their chat app: a redirect from a form post would be checked against
   * form-action at every hop, and chat apps' return pages redirect again.
   */
  refresh?: string;
  /** Another inline script, allowed by its hash */
  script?: { source: string; sha256: string };
  headers?: ConstructorParameters<typeof Headers>[0];
}

export const TICK = `<div class="tick"></div>`;

export function page(o: PageOptions): Response {
  const scripts = [
    ...(o.body?.includes("<form") ? [{ source: BUSY_SCRIPT, sha256: BUSY_SHA256 }] : []),
    ...(o.script ? [o.script] : []),
  ];
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    ...(scripts.length
      ? [`script-src ${scripts.map((s) => `'sha256-${s.sha256}'`).join(" ")}`]
      : []),
  ].join("; ");
  const headers = new Headers(o.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", csp);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  // Keep one-time sign-in tokens out of Referer headers
  headers.set("Referrer-Policy", "no-referrer");
  const title = escapeHtml(o.title);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">${
    o.refresh ? `\n<meta http-equiv="refresh" content="0;url=${escapeHtml(o.refresh)}">` : ""
  }
<title>${o.error ? "Error: " : ""}${title}</title><style>${STYLE}</style></head>
<body data-busy="One moment…"><main>${o.above ?? ""}<h1>${title}</h1>${o.error ? `<p class="error" id="error" role="alert">${escapeHtml(o.error)}</p>` : ""}${o.body ?? ""}</main>${scripts.map((s) => `<script>${s.source}</script>`).join("")}</body></html>`;
  return new Response(html, { status: o.status ?? 200, headers });
}

export async function sha256Base64(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  let bin = "";
  for (const b of d) bin += String.fromCharCode(b);
  return btoa(bin);
}
