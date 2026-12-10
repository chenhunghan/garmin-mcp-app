# Install Run Coach in Muse

This file is for Muse, the user's personal agent. A user will paste a
short prompt with only their Worker URL. Read this file and do the rest.
Do not ask the user to paste the details below.

## The user's Worker

The user gives one value: their Worker URL, e.g.
`https://run-coach.<you>.workers.dev`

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

## Tools

List tools first, then allow-list the read tools:

`get-daily-briefing`, `get-training-context`, `get-training-readiness`,
`get-training-status`, `get-steps`, `get-heart-rates`, `get-sleep`,
`get-stress`, `get-hrv`, `get-body-battery`, `get-activities`,
`get-vo2-max`, `get-race-predictions`, and the other `get-*` tools.

Ask the user before enabling any workout write tools
(`create-workout`, `create-structured-workout`, `update-workout`,
`delete-workout`, `schedule-workout`, `unschedule-workout`).

Do NOT allow-list `garmin-login`, `garmin-submit-mfa`, or
`garmin-get-login-key`. On the Worker, Garmin sign-in happens on the
Worker's own `/authorize` page, not through Muse.

## Verify

1. `garmin-check-auth`
2. `get-daily-briefing`

Report what you found in a few short sentences.

## Privacy

Never ask for `OWNER_PASSPHRASE` or a Garmin password in chat. Those
only go on the Worker's own pages. Muse never sees them.

Muse does not render Run Coach's interactive charts. It returns the
data and coaching in text. Charts need an MCP Apps client such as
Claude Desktop or VS Code.

## Household

If the user says they are a household member, they use the owner's
Worker URL, choose *I'm a household member* on the Worker page, enter
the invite code, and sign in with their own Garmin account. They deploy
nothing themselves.
