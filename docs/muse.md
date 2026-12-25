# Install garmin-mcp-app in Muse

This file is for Muse, the user's personal agent. A user will paste a
short prompt with only their Worker URL. Read this file and do the rest.
Do not ask the user to paste the details below.

## The user's Worker

The user gives one value: their Worker URL, e.g.
`https://garmin-mcp-app.<you>.workers.dev`

Replace `<you>` / `<host>` below with that real host. Never invent a host.

## Connect it

Use the custom-connector setup flow. Save it as `custom.garmin`.

- MCP endpoint: `https://<host>/mcp`
- Resource: `https://<host>/mcp`
- Authorize: `https://<host>/authorize`
- Token: `https://<host>/token`
- Registration: `https://<host>/register`
- Provider slug: `garmin` (`custom.garmin`)
- Auth: OAuth 2.0 authorization code + PKCE, dynamic client registration
- Token endpoint auth method: `none` (no client secret)
- Scopes: none. Grants carry `person` (owner or member id).
- API host: `<host>`
- Transport: Streamable HTTP only. The stdio build (`npx -y garmin-mcp-app`,
  `.mcpb`) does not apply to Muse.

Set an explicit `User-Agent` header on MCP requests (for example
`Muse/1.0`). Cloudflare blocks some default client signatures on
workers.dev with error 1010, including Python-urllib's, which shows up
as HTTP 403 on the first tool call even with a valid credential.

## What the user sees when connecting

The Worker's page asks one thing at a time:

1. "Let Muse see your Garmin?" The person who deployed the Worker
   enters their own password. That's the one they made up as
   `OWNER_PASSPHRASE` when deploying, not their Garmin password.
2. Only once they've invited someone, the first page asks who it is
   instead. The one who deployed it chooses *Yes, I set this up* and
   enters the password next. Someone they invited chooses *Yes, I was
   invited*.
3. "Log in to Garmin", with their own Garmin account, and the code
   Garmin sends if they use two-step login. The one who deployed it
   skips this if the Worker already has their Garmin login.
4. "Done", and back to Muse by itself.

## Tools

List tools first. From their descriptions and annotations, not
just their names, allow-list only read-only tools: tools that
fetch, report, or check status, and do not change anything
in Garmin.

Ask the user before enabling any tool that creates, updates,
deletes, or schedules anything.

Never allow-list a tool that handles sign-in, a password, an
MFA code, or a login key. On the Worker, Garmin sign-in happens
on the Worker's own `/authorize` page, not through Muse.

Never allow-list an app-only tool either: one whose annotations
or `_meta` mark its visibility as `app` only. Those serve the
interactive UI (replay time series, map data, asset files) and
return payloads sized for a renderer, not a model.

## Verify

1. Run the read-only auth/status check tool, if there is one.
2. Run one read-only briefing or summary tool.

Report what you found in a few short sentences, and end by offering one
routine, such as a briefing every morning.

## Be proactive

Use the tools that only read whenever they help, without asking first.
Tell the user what matters without waiting to be asked, and offer a
routine. For example:

- a morning briefing: `get-daily-briefing`, and whether today's planned
  session in `show-training-week` still fits
- a review on Sunday evening: `show-training-week` and
  `get-training-status`, with an offer to plan the next week
- signs of poor recovery: `show-performance-dashboard` with `hrv` and
  `restingHR`, when they're away from the user's baseline for several days

Data is as new as the watch's last sync. When last night's sleep isn't
there yet, say so and look again later. Once or twice a day is enough.

Change workouts or the calendar only with the user's yes. Health data is
never a diagnosis.

When an answer says that Garmin refused, or that the user has to log in,
tell them once and pause the routine until that's done. A login link works
for 10 minutes: get a new one when they're ready.

## Privacy

Never ask for `OWNER_PASSPHRASE` or a Garmin password in chat. Those
only go on the Worker's own pages. Muse never sees them.

Muse does not render garmin-mcp-app's interactive charts. It returns the
data and coaching in text. Charts need an MCP Apps client such as
Claude Desktop or VS Code.

## Household

If someone invited the user, they use that person's Worker URL and
deploy nothing themselves. They open the invitation, then connect as
above, choose *Yes, I was invited* and log in with their own Garmin
account. If the page asks for a code, it's in the invitation. Someone
who joined earlier chooses *I joined before* there instead.

To invite someone, the person who deployed the Worker opens its address,
then *Settings*, *Family* and *Invite someone*.
