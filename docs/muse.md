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

Report what you found in a few short sentences.

## Privacy

Never ask for `OWNER_PASSPHRASE` or a Garmin password in chat. Those
only go on the Worker's own pages. Muse never sees them.

Muse does not render garmin-mcp-app's interactive charts. It returns the
data and coaching in text. Charts need an MCP Apps client such as
Claude Desktop or VS Code.

## Household

If the user says they are a household member, they use the owner's
Worker URL, choose *I'm a household member* on the Worker page, enter
the invite code, and sign in with their own Garmin account. They deploy
nothing themselves.
