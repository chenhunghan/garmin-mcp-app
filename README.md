# garmin-mcp-app

Connect your Garmin watch to Claude (desktop, web and mobile) or ChatGPT. Explore interactive charts.

<sub>Unofficial. Not affiliated with or endorsed by Garmin. Garmin is a trademark of Garmin Ltd.</sub>

<p align="center">
  <img src="https://github.com/user-attachments/assets/62b5ec61-a772-4502-b717-c32c4ea89195" alt="demo" width="600" />
</p>

## Install

[![Install in ChatGPT Desktop](https://img.shields.io/badge/Install%20in%20ChatGPT-Desktop-10a37f?style=for-the-badge)](#chatgpt-desktop-app)

### Claude Desktop

1. Download the latest `.mcpb` file from [Releases](https://github.com/chenhunghan/garmin-mcp-app/releases)
2. Drag it into Claude Desktop to install
3. Ask Claude anything about your Garmin data. The first time it shows a sign-in form: sign in to Garmin, then ask again

### ChatGPT (desktop app)

Requires Node.js 20+.

1. In the ChatGPT desktop app, open **Settings → Plugins → Add marketplace**.
2. Enter `chenhunghan/garmin-mcp-app` as the source and select **Add marketplace**. Leave Git ref and sparse paths empty.
3. Restart ChatGPT, then open the Plugins Directory and select **garmin-mcp-app → Install**.

Once the **garmin-mcp-app** marketplace is added, paste this desktop link into your browser's address bar to open the **garmin-mcp-app** install screen directly.

```text
codex://plugins/install/garmin?marketplace=garmin-mcp-app
```

If you already have the [Codex CLI](https://developers.openai.com/codex), you can add the marketplace and install garmin-mcp-app in one command.

```sh
codex plugin marketplace add chenhunghan/garmin-mcp-app && codex plugin add garmin@garmin-mcp-app
```

**garmin-mcp-app** then appears in the sidebar (daily briefing and performance dashboard) and as a **Training Week** tab in conversations; or just ask "@garmin-mcp-app how am I today?". It runs on your computer, so it works in the desktop app only.

### Other MCP clients (Cursor, VS Code, Claude Code, Codex CLI, …)

Requires Node.js 20+. Add the server to your client's MCP config:

```json
{
  "mcpServers": {
    "garmin": { "command": "npx", "args": ["-y", "garmin-mcp-app"] }
  }
}
```

Or from the command line: `claude mcp add garmin -- npx -y garmin-mcp-app` (Claude Code), `codex mcp add garmin -- npx -y garmin-mcp-app` (Codex CLI).

Clients that support [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps) (e.g. VS Code) show the interactive charts and the sign-in form. Other clients still get every Garmin tool as data. To sign in, they give you a one-time link to a small page on your own computer: open it in a browser on that computer, sign in to Garmin, then ask again.

You sign in once for every assistant on your computer. Signing out in one signs out all of them.

<details>
<summary>On your computer or self-hosted: what differs, and settings</summary>

Both have the same tools and give the same answers. These things differ:

| | On your computer | Self-hosted |
| --- | --- | --- |
| Works in | assistants on this computer, while it's on | Claude and ChatGPT on the web, your phone and your computer |
| Sign-in link | opens on this computer only, while the assistant runs | opens anywhere |
| Garmin accounts | one at a time: signing in with another replaces it | you and your household, each with their own |
| Real map in the 3D replay | yes, when you turn it on | not yet |
| "Today" | your computer's time zone | the time zone of the browser you signed in with |

Settings for the version on your computer, as environment variables in your client's MCP config:

- `GARMIN_TOKEN_PATH`: the folder with your Garmin sign-in and settings (default `~/.garminconnect`). Assistants with the same folder share one sign-in. For a second Garmin account, add the server twice, with another folder for the second.
- `GARMIN_MCP_APP_CACHE`: the folder for downloaded map data and 3D models (default `~/.cache/garmin-mcp-app`).
- `GARMIN_MCP_APP_ASSETS=off`: don't download the 3D models.

</details>

### Claude web and mobile, ChatGPT web: self-host (free)

Run your own garmin-mcp-app on Cloudflare's free plan (no credit card) and add it to Claude. It works in Claude on the web, on your computer and on your phone. One garmin-mcp-app can serve your household: everyone signs in with their own Garmin account and sees only their own data.

Cloudflare will ask you to connect GitHub — it copies garmin-mcp-app into your account, and that copy is what deploys (auto-updates take one extra click after deploying — see below). Tick **Create private Git repository**.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/chenhunghan/garmin-mcp-app)

1. Click **Deploy to Cloudflare** and sign in or sign up. Connect GitHub when asked — Cloudflare copies garmin-mcp-app into your account so updates can deploy automatically.
2. Tick **Create private Git repository** (recommended). Leave the project name, KV namespace, and build/deploy commands exactly as prefilled.
3. Enter **OWNER_PASSPHRASE** — the only thing you need to fill in. Make up a password for this, not your Garmin one, then tap **Deploy**. At least 6 characters are best, and longer is safer.
4. Open your garmin-mcp-app's address when the deploy finishes (`https://garmin-mcp-app.<you>.workers.dev`). It asks which assistant you use and shows how to add it there, one step at a time. When you connect, enter the password you made up and log in to Garmin. (Once you've invited someone, it asks who you are first: choose *Yes, I set this up*.)

**Your household:** open **Settings** (linked from that page), choose **Family**, then **Invite someone**, and send them the invitation. It takes them through the same steps in their own assistant; when they connect, they choose *Yes, I was invited* and log in with their own Garmin account. If they're asked for a code, it's in the invitation. To connect another assistant later, they choose *I joined before* instead. You can remove someone anytime, which deletes their Garmin login and disconnects their assistants.

**Turn on auto-updates (one time):** Cloudflare's copy leaves out the update workflow, so after deploying, open the build log in Cloudflare (Workers & Pages → your Worker → Deployments) and follow the **“One-time step to turn on auto-updates”** link there — it opens GitHub with the file filled in; click **Commit changes** and you're done. From then on, updates install themselves: your copy checks for a new release every day and Cloudflare redeploys it. **Settings → Updates** shows your version. To update right away: GitHub → your copy → Actions → **Update garmin-mcp-app** → Run workflow.

When Garmin's sign-in expires you never need to reconnect: the app shows its sign-in form, and where it can't, the answer carries a one-time sign-in link (valid 10 minutes).

<details>
<summary>Forgot the password, ChatGPT, limits</summary>

- **Forgot the password:** Cloudflare dashboard → your Worker → Settings → Variables and Secrets → change `OWNER_PASSPHRASE`. Apps that are already connected keep working. The same helps when too many wrong tries, also a stranger's, locked it.
- **ChatGPT** (web): open [Plugins](https://chatgpt.com/plugins), press **+**, then **Add custom MCP server**. Give it a name, paste your garmin-mcp-app address, press **I understand and want to continue**, then **Create as a plugin**, and connect the same way. Whether your plan allows custom MCP servers is up to OpenAI.
- **Encryption key:** garmin-mcp-app generates the key that encrypts Garmin sign-ins on first start. To use your own instead, add a `TOKEN_ENCRYPTION_KEY` secret (`openssl rand -hex 32`) before anyone signs in; changing it later means everyone signs in to Garmin again.
- **Updates:** after the one-time step above, the updater replaces every file except `wrangler.jsonc` (merged, so your deployed name and the IDs Cloudflare wrote into it stay) and `.github/`. The workflow template also lives at `docs/update-garmin-mcp-app.yml` in your copy, in case you ever need to add it by hand.
- **Household size:** up to 8 members besides you, each with their own encrypted vault.
- **Free plan limits:** the 3D replay's real map (elevation and OpenStreetMap) isn't available yet.
- **Debugging:** production stores no logs. `npx wrangler tail` shows live requests; `npm run deploy:dev` deploys a separate `garmin-mcp-app-dev` Worker with logs on.

</details>

### Muse (web, iOS, Android): self-host (free)

Run your own garmin-mcp-app on Cloudflare's free plan (no credit card) and
add it to Muse. It works in Muse on the web, on your computer and on
your phone. One garmin-mcp-app can serve your household: everyone signs in
with their own Garmin account and sees only their own data.

**1. Deploy your own garmin-mcp-app**

Cloudflare will ask you to connect GitHub — it copies garmin-mcp-app into your account, and that copy is what deploys (auto-updates take one extra click after deploying — see below). Tick **Create private Git repository**.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/chenhunghan/garmin-mcp-app)

1. Click **Deploy to Cloudflare** and sign in or sign up. Connect
   GitHub when asked — Cloudflare copies garmin-mcp-app into your account
   so updates deploy automatically.
2. Tick **Create private Git repository** (recommended). Leave the
   project name, KV namespace, and build/deploy commands exactly as
   prefilled.
3. Enter `OWNER_PASSPHRASE` — the only thing you need to fill in.
   Make up a password for this, not your Garmin one, then tap **Deploy**. At least 6 characters are best, and longer is safer.
4. Open your garmin-mcp-app address when the deploy finishes — `https://garmin-mcp-app.<you>.workers.dev` — and choose **Muse**. It gives you the message below with your address filled in. Never paste your Garmin password or `OWNER_PASSPHRASE` into Muse chat.

**2. Paste this into Muse — just replace the URL:**

```
Install garmin-mcp-app. My Worker is https://garmin-mcp-app.<you>.workers.dev
Follow https://raw.githubusercontent.com/chenhunghan/garmin-mcp-app/main/docs/muse.md for the setup.
```

Muse reads the setup from that URL, sends you a secure connect link,
and tests it with your daily briefing. Then ask “How am I today?”

<details>
<summary>Household, updates, and what Muse can and can't do</summary>

- **Household:** open **Settings** (linked from your Worker page), choose **Family**, then **Invite someone**, and send them the invitation. They deploy nothing — the invitation gives them the same 2-line prompt for their own Muse. When they connect, they choose *Yes, I was invited* and log in with their own Garmin account. If they're asked for a code, it's in the invitation.
- **Auto-updates:** one-time step after deploying — Cloudflare's copy leaves out the update workflow, so follow the **“One-time step to turn on auto-updates”** link in your Cloudflare build log (Workers & Pages → your Worker → Deployments), then click **Commit changes** in GitHub. After that, updates install themselves within a day of each release. To update right away: GitHub → your copy → Actions → **Update garmin-mcp-app** → Run workflow.
- **Garmin login expired:** ask Muse anything about your Garmin. Its answer carries a one-time link to log in again (valid 10 minutes).
- **What you get:** morning briefing, readiness, sleep, HRV, body battery, trends, training plans, and workout analysis, in text. **What you don't get:** the interactive charts — those need an MCP Apps client such as Claude Desktop or VS Code.
- **Forgot the password:** Cloudflare dashboard → your Worker → Settings → Variables and Secrets → change `OWNER_PASSPHRASE`. Apps already connected keep working. The same helps when too many wrong tries, also a stranger's, locked it.

</details>

## What you can do

Ask Claude about your health, training, and fitness — it reads your Garmin data and shows interactive charts right in the conversation.

- **Start your day** — a morning briefing: readiness, sleep, HRV, body battery and resting HR against your own baselines, with Claude's suggestions. If your assistant has routines, ask it to send you this every morning
- **See your trends** — compare up to 4 metrics over 4 weeks to a year, and ask Claude what changed
- **Plan your week** — Claude designs a week of training from your data, then creates and schedules the workouts on your Garmin calendar
- **Analyze your workouts** — per-km splits (even for single-lap runs), HR zones, and training effect
- **Track your fitness** — training readiness, training load, VO2 Max, race predictions, and 30+ more Garmin metrics
- **Coaching playbooks** — clients that support [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview) (e.g. Claude Code) also get three skills shipped with the server: training review, recovery check, and race readiness

### Your Garmin, coached by Claude

The app frames your data against your own baselines; Claude reads it and suggests what to do. Every view has **Ask Claude** questions built from your numbers, and Claude knows what you're looking at.

**Daily briefing** — _"How am I today?"_

<p align="center">
  <img width="600" alt="Daily briefing: training readiness 72 with its factors, and tiles for sleep, HRV, body battery, resting HR, stress and steps, each compared with a personal baseline" src="docs/images/daily-briefing.png" />
</p>

**Performance dashboard** — _"How has my fitness trended this year?"_

<p align="center">
  <img width="600" alt="Performance dashboard switching from 12 weeks to 1 year: resting HR, HRV with its baseline band, VO2 max and sleep score as small trend charts" src="docs/images/performance-dashboard.gif" />
</p>

**Weekly training plan** — _"Plan my training week"_ (or the `plan-training-week` prompt)

<p align="center">
  <img width="520" alt="Training week: planned workouts paired with completed runs, rest days, and today's long run still to come" src="docs/images/training-week.png" />
</p>

**Per-km splits** — _"Show the splits of my last run"_

<p align="center">
  <img width="600" alt="Per-km splits table with pace bars, the fastest kilometre highlighted, HR and cadence per km" src="docs/images/splits.png" />
</p>

<sub>Screenshots use the built-in demo mode (`npm run dev:ui:demo`): a fictional runner, no real person's data. Light and [dark](docs/images/daily-briefing-dark.png) themes follow Claude Desktop.</sub>

What you can visualize

Plot your activities

<p align="center">
  <img width="600" alt="activities" src="https://github.com/user-attachments/assets/c180a8c5-6b8a-4102-aad2-d64fd98e3a85" />
</p>

Visualize training readiness

<p align="center">
  <img width="600" alt="training readiness" src="https://github.com/user-attachments/assets/42b27fad-f425-4fe7-bd6f-e2816fbe4c12" />
</p>
<details>
<summary>Full list of supported Garmin Connect data</summary>

| Category       | Data                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| Daily health   | Steps, heart rate, sleep stages, stress, body battery (+ events), HRV, respiration, SpO2, floors, hydration |
| Trends         | Resting heart rate, weekly steps, weekly stress, weekly intensity minutes, weigh-ins                        |
| Activities     | List / by date, details, splits, typed splits, HR time-in-zones, chart data, weather, exercise sets, gear   |
| Training       | Training readiness, training status & load, VO2 Max, race predictions, endurance score, hill score          |
| Performance    | Lactate threshold, cycling FTP, HR zones, fitness age, personal records, running tolerance, progress        |
| Devices & gear | Devices, primary training device, last used device, gear, goals, training plans, calendar                   |
| Workouts       | List, create, update, delete, and schedule workouts                                                         |
| Courses        | Create a course from GPX, list and delete saved courses (routes for watch navigation)                      |

</details>

## Privacy & Security

**No data is stored or collected by this app's author.** On your computer (Claude Desktop, ChatGPT desktop, `npx`), your data flows directly between your machine and the Garmin Connect API. Self-hosted, it flows through your own Cloudflare Worker.

<details>
<summary>Learn more</summary>

**On your computer** (`.mcpb`, ChatGPT desktop plugin, `npx`):

- **Your credentials stay private.** You sign in through a secure login form rendered inside Claude Desktop, or on a page of your own computer (below). The login and MFA tools are marked as app-only (`visibility: ["app"]`), meaning Claude (the LLM) cannot call them and **never sees your email, password, or MFA code**.
- **Claude doesn't know who you are.** The LLM only receives the health/fitness data that it asks for (steps, sleep, etc.) — it has no access to your Garmin account credentials, OAuth tokens, or profile (name, email, location).
- **Your password is never sent in plain text.** The login form encrypts it with a single-use key before it passes through Claude Desktop, so it can't leak into host logs.
- **The sign-in page is yours alone.** Where the app can't show its form, the answer has a link to a page that only your computer can open (`127.0.0.1`). It needs the link's one-time address, refuses requests from websites, and closes once you've signed in, or after 10 minutes. Your password goes from that page to Garmin, never through the chat, and nothing is logged.
- **Tokens are stored locally.** OAuth tokens are saved on your machine at `~/.garminconnect/` with restrictive file permissions (`0600`). They are never sent anywhere other than the Garmin Connect API.
- **You can log out anytime.** Logging out clears all saved tokens from your machine, for every assistant on it.

**Self-hosted** (your Cloudflare Worker):

- **Your Worker, your account.** Garmin tokens are encrypted (AES-GCM, with a key generated in your Worker or your own `TOKEN_ENCRYPTION_KEY`) in Durable Objects in **your** Cloudflare account, one per person. The author never sees them.
- **Only you and the people you invite can connect.** You connect with your password (locked for 15 minutes after 5 wrong tries from one network, wrong invite codes included, and for everyone after 50 wrong passwords in 24 hours); a household member joins with a one-time invite code and their own Garmin account, which is how they're recognized afterwards. A Garmin account that wasn't invited is refused.
- **Household members trust the owner.** Each member's data is kept apart, but it sits encrypted in the owner's Cloudflare account, so whoever controls that account could reach it. The invite page says so.
- **Claude and ChatGPT never see your Garmin password.** You type it on your Worker's own sign-in page or in the app's encrypted form; it's used once and never stored.
- **No stored logs.** Production keeps Cloudflare's logs off; nothing logs requests, tool calls or results. Your data passes through your Cloudflare account.

**Either way:** the server never asks Garmin by itself, only when you or your assistant use it. That can be in a routine you've set up, such as a briefing every morning.

garmin-mcp-app uses Garmin Connect's unofficial API, which can change or break, and using it may conflict with Garmin's terms.

</details>

---

<details>
<summary>Developer / Contributor Guide</summary>

## Getting Started

```bash
git clone https://github.com/chenhunghan/garmin-mcp-app.git
cd garmin-mcp-app
npm install
```

`npm install` automatically sets up git hooks via [prek](https://github.com/j178/prek):

- **commit-msg** — enforces [Conventional Commits](https://www.conventionalcommits.org/) via commitlint
- **pre-push** — runs lint, format check, typecheck, and tests (same as CI)

### Troubleshooting: `core.hooksPath`

If `npm install` warns about `core.hooksPath`, prek cannot install git hooks. Fix it by unsetting the local config:

```bash
git config --unset-all --local core.hooksPath
npm run prepare
```

## Development

```bash
npm run dev        # watch-build server + UI
npm run dev:ui     # standalone UI dev at localhost:5173
npm test           # run the server's tests
npm run test:lib   # run garmin-connect tests
npm run test:local # after a build: the command over stdio, compared with the Worker
npm run pack       # build + package .mcpb bundle
```

`npm run dev:ui` opens `http://localhost:5173` with the React UI wired to the real MCP server in-process. You can test login, MFA, and logout against the actual Garmin API without deploying to Claude Desktop.

## Testing in Claude Desktop

Run `npm run build` (one-off) or `npm run dev` (watch mode for live rebuilds), then add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "garmin-mcp-app": {
      "command": "node",
      "args": ["/absolute/path/to/garmin-mcp-app/dist/index.js"]
    }
  }
}
```

Restart Claude Desktop. Ask Claude to check your Garmin auth — it will render the app UI in an iframe and run the real login/MFA flow.

## Architecture

- **MCP Server** (`src/server.ts`) — Node.js server over stdio, registers tools + UI resource; where the app can't be shown, people sign in on a page of the process (`src/signin-page.ts`)
- **React UI** (`src/app.tsx`) — Rendered in host's sandboxed iframe, communicates via `postMessage`
- **garmin-connect** (`packages/garmin-connect/`) — TypeScript client library for Garmin Connect OAuth + API
- **Self-hosted Worker** (`src/worker/`) — the same server over Streamable HTTP behind OAuth on Cloudflare Workers (`npm run dev:worker`, `npm run test:worker`); design notes in [`docs/worker-notes.md`](docs/worker-notes.md)

## Commit Convention

Commits must follow the Conventional Commits format:

```
type(optional-scope): description
```

Allowed types: `feat`, `fix`, `chore`, `docs`, `ci`, `refactor`, `test`

</details>

## Disclaimer

garmin-mcp-app is an independent, open-source project. It is not affiliated with, endorsed by, or sponsored by Garmin Ltd. or its subsidiaries. Garmin and Garmin Connect are trademarks of Garmin Ltd. or its subsidiaries; they are used here only to describe compatibility. The app uses the unofficial Garmin Connect API with your own account.
