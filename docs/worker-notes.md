# Self-hosted Worker: design notes

garmin-mcp-app also runs as a Cloudflare Worker that each user deploys to their own
account, for themselves and optionally their household (Deploy button → `wrangler.jsonc` at the repo root). It
serves the same `createServer()` as the stdio build, with `remoteDeps()` instead
of `localDeps()`. The stdio channels (`.mcpb`, ChatGPT desktop plugin, npm,
MCP Registry) are unchanged: `dist/` is still stdio-only and a test checks that
the stdio bundle contains nothing from `src/worker/`.

## Layout

| File | Role |
| --- | --- |
| `src/deps.ts` | `ServerDeps`: everything that depends on where the server runs. Tools never import a Garmin client, `node:*` or local-only modules (`tests/deps.test.ts`). |
| `src/local-deps.ts` | stdio: `~/.garminconnect`, `~/.cache/garmin-mcp-app`, in-memory login key, sign-in page on 127.0.0.1 (`src/signin-page.ts`). |
| `src/worker/index.ts` | `OAuthProvider` (per request origin) → `/mcp` (`createMcpHandler`, stateless, for the token's person), `/authorize`, `/signin`, `/owner`, `/join`, `/`. |
| `src/worker/vault.ts`, `vault-do.ts` | SQLite Durable Objects of one class, sealed with AES-GCM: `owner` (the owner's Garmin data, plus what the server shares: sign-ins, links, invites, members, sessions, rate limits), `member:<id>` (a member's Garmin data), `keyring` (the generated key). Plain class + thin DO wrapper, so it's unit-tested in Node. |
| `src/worker/authorize.ts` | Who (owner or invited)? Not asked while only the owner can connect. Owner: password → Garmin → MFA. Member: invite code (first time, from a cookie when the invitation was opened in this browser) → Garmin → MFA, recognized by Garmin `profileId`. One-time `/signin` links reuse the Garmin steps for one person. |
| `src/html.ts`, `src/signin-forms.ts` | The pages' design and parts, one question per page, and the Garmin steps with their words and limits. The stdio build's own sign-in page uses them too. |
| `src/worker/signin.ts` | Signs in with in-memory tokens and reads the Garmin `profileId`; `keep()` saves to a vault only if that vault is unclaimed or the same account. |
| `src/worker/owner.ts`, `join.ts`, `landing.ts` | Settings (password, 30-min session, CSRF token: household, invites, removal, update check), invitation page, steps to add it to an assistant. |
| `src/worker/deps.ts` | `remoteDeps()`: vault token storage, Cache API caches, app from `ASSETS`, request budget 40, time zone. |

## Decisions taken while implementing

- **OAuth provider 1.2 needs an absolute `resourceMetadata.resource`**, but every
  deployment has its own URL. The provider is built per request origin
  (`${origin}/mcp`), as its migration guide suggests for multi-hostname Workers.
- **Grant lifetime:** refresh tokens idle out after 60 days (`refreshTokenIdleTTL`),
  so a connector that's used never has to reconnect.
- **CIMD on** (`global_fetch_strictly_public` + `clientIdMetadataDocumentEnabled`)
  next to dynamic client registration.
- **The Garmin step is skipped** at `/authorize` when the vault already has
  tokens: connecting a second client (ChatGPT after Claude) needs only the passphrase.
- **Browser binding:** each sign-in is a vault record keyed by a random id in
  the form, plus a `__Host-` cookie whose SHA-256 is stored with it. The first
  page names who gets access by the redirect address (from `describeConsent`):
  "Claude" for its callback, "an app on this computer" for a loopback address
  (with the name it gives itself), and anything else by its host with a warning,
  which then stays on every step. A name an app gives itself is never shown as who it is.
  The whole address is compared: a host alone would also cover callbacks there
  that anyone can set up. OAuth errors are redirected only to those callbacks and
  to the user's own computer, so the server isn't an open redirect.
- **Owner or invited is asked first,** together with the consent, so nobody who was
  invited sees a password field and types their Garmin password into it. Opening an
  invitation keeps its code in a cookie for a day (`__Host-rc-invite`, HttpOnly, Strict),
  so in the same browser nobody types it. The cookie is only read when someone says they
  were invited, counts toward the lockout like a typed code, and is dropped once it's
  used or wrong. Opening the invitation, or a link preview, never uses it up. A step's
  form sent again (a double click, an old page) isn't taken for a wrong password or
  for "I joined before".
- **Not asked while there's one answer:** with no member and no open invitation
  (`onlyOwner`), the page that asks for access takes the owner's password itself. When
  someone is invited while that page is open, or an invitation this browser opened was
  cancelled since, a wrong password there leads to the question. (The Strict cookie comes
  along with the form, not when the assistant's site leads here.) So a stranger with a
  connect link can tell whether anyone else is on the server or invited, but not who.
- **Password managers:** Garmin's login and the owner's password are two logins on one
  site, and every Worker of the account counts as the same site (`workers.dev` is a
  public suffix). So the owner's password carries a user name nobody types, "My Garmin
  server", and a form with a password has exactly one button.
- **Nothing written for strangers:** before the passphrase is right (or, for a
  one-time link, the owner's Garmin sign-in succeeded) a visit only creates its
  10-minute sign-in record. The browser's time zone rides in that record and
  is saved when the sign-in finishes.
- **Rate limits in the vault, per IP (hashed):** wrong passphrases lock out the
  IP that sent them, not the owner (5 per 15 min; everyone together: below); starting sign-ins (20 per
  10 min, counted before a client's metadata URL is fetched); client registrations
  (10 per hour per IP, 15 per hour in all — each writes to KV, whose free plan
  allows 1,000 writes a day that token refreshes also need).
- **Wrong passphrases from everyone: 50 in any 24 hours** (`checkPassphrase`, kept as
  their times), then none is accepted until the first of them is a day old. Without it
  a short password could be guessed from many addresses. The page says for how long and
  how to end it: a new `OWNER_PASSPHRASE` clears both lockouts, since a stranger can
  cause this one again and again (the vault keeps an HMAC of the passphrase to notice
  that). Connected assistants, open settings, one-time links and invitations go on.
  No minimum length is enforced: an update must not refuse a password in use.
- **Garmin logins are reserved before they're made** (`reserveGarminLogin`), so
  guesses sent together can't pass the limit: 5 per sign-in, 5 per one-time link
  across every tab that opens it, and 20 in any 15 minutes for the server. A login
  over the limit is refused without ending the sign-in or the link, since one made
  before it may still finish. The member path asks for no password, so anyone can
  reach the Garmin step there: those logins have their own 20, so strangers can't use
  up those of the owner, of people joining with an invite or of one-time links. They
  can use up a returning member's for 15 minutes; a new invite gets the member in.
- **A step is saved only if no other was since its request loaded the sign-in**
  (`updateSignIn` counts them), so a slow request can't undo a newer step or bring an
  ended sign-in back. Two that both
  finish (a double click) both get a code, and the browser follows the second. The
  OAuth library lets a new grant replace the app's older ones, so in the rare case
  that the first request finishes last, that code no longer works and the person
  connects again.
- **Plain HTTP is moved to HTTPS** in the Worker: `workers.dev` answers both.
- **One-time links are used up by signing in, not by opening them:** link
  previews, scanners and reloads would otherwise spend them. A sign-in claims
  the link before it keeps the account (released if it fails), so two tabs
  can't both finish with one link.
- **Switching the Garmin account:** the first account to sign in becomes the
  owner. On `/authorize` (passphrase already checked) signing in with another
  account offers to switch to it; a one-time link refuses it. The switch
  (`moveTo`) and keeping any sign-in (`keepAccount`) are one Durable Object call
  each, so the server never says one account and reads another's data, and each
  looks again for a member with that account: the page may have been open for minutes.
  Assistants connected with the old account's Garmin login alone (Household) end with it.
- **A changed TOKEN_ENCRYPTION_KEY** makes the sealed records unreadable: they're
  dropped (sign in to Garmin again), while a short key fails loudly and the
  `/` says so.
- **Generated key:** without `TOKEN_ENCRYPTION_KEY` (or with an empty one, as the
  Deploy button may set), the `keyring` Durable Object creates 32 random bytes on
  first use and every vault asks it for them. Deploying asks only for the
  password. It protects less than a secret would (the key sits in the same
  account's storage), but anyone who controls the account could deploy code that
  reads a secret too.
- **Household:** grants carry `props.person` ("owner" or a member id, also the
  grant's `userId`); grants from before households have no props and are the
  owner's: they took the password. The owner's also say how they were made
  (`props.by`): with the password, or with the Garmin account that was the owner's
  then. The latter count only while it still is, checked on every renewal and every
  request, there once more after reading the tokens (the server may move in between). 0.13 to 0.17 didn't say: those count until the next switch, or until the
  owner chooses Your Garmin → Disconnect all assistants in the settings, which also
  helps where the server was switched before the update. A member joins with a one-time invite (8 characters, 40 bits, a week,
  sealed at rest; wrong codes count toward the per-IP passphrase lockout) and is
  recognized afterwards by their Garmin account, so they have no password. The
  owner's Garmin account on the member path is the owner (Garmin credentials
  already give its data); a member's account can't become the owner's or
  another member's. Removing a member wipes their vault, revokes their grants and
  takes them off the list last (the MCP handler refuses tokens of people not on
  it), so a removal that stopped halfway can be done again from Family. The wiped vault keeps a "removed" marker, so a sign-in still
  running can't store anything in it. Joining checks the
  invite, adds the member and uses the invite up in one Durable Object call
  (`joinWithInvite`), so two people can't join with one invite. At most 8
  members and 5 open invites.
- **Token races:** `tokenGeneration` is bumped when tokens are stored or
  cleared. A refresh (the vault's own, or a request's client after a 401,
  through `saveRefreshedTokens`) records it before loading the tokens and
  checks it after sealing, right before the put, since a WebCrypto await lets
  other requests in; so a refresh never undoes a logout, an account switch or
  a new sign-in. Reading the tokens reads again when the generation changed
  while they were decrypted, so no read hands out tokens deleted or replaced
  meanwhile. When the vault refuses a client's refresh because its account was
  signed out or replaced, the client drops its tokens and the request fails
  instead of carrying on with that account. A logout also ends a login or code
  that's still at Garmin: `clearTokens` notes the time, and `keepAccount` refuses
  what was sent before it.
- **Updates:** `.github/workflows/update-garmin-mcp-app.yml` runs in copies only
  (`github.repository` check): daily, it copies the latest release tag over the
  copy (not `.github/`, since `GITHUB_TOKEN` can't change workflows), merges
  `wrangler.jsonc` with the new release's `scripts/merge-wrangler.mjs` and pushes;
  Workers Builds redeploys. The script tries a three-way merge (yours / the release
  you had / the new one). If that clashes, can't be done or loses the copy's name or
  resource IDs, it takes the release's file and writes those back in. So a release
  change is never dropped, but the owner's own edits to `wrangler.jsonc` can be. The
  workflow in a copy never updates, so anything that may need fixing later belongs in
  a script that ships with the release. `tests/updater.test.ts` runs the workflow's
  own steps against fake releases. Upstream CI and release jobs skip copies.
  Cloudflare's Deploy-button copy drops `.github/` entirely (verified 2026-12-14; undocumented), so copies
  start with no updater: the workflow is duplicated at
  `docs/update-garmin-mcp-app.yml` (test-enforced identical) and the build prints
  a prefilled GitHub editor link when the workflow is missing
  (`scripts/update-bootstrap.mjs`) for a one-time commit.
- **The last step is a page, not a redirect:** browsers check `form-action` at every
  redirect after a form post, and a chat app's return page may redirect again. So
  "Done" goes on by itself (meta refresh) and `form-action` stays `'self'`.
- **Sign-in through the AuthAdapter.** `garmin-login`/`garmin-submit-mfa` call
  `deps.auth.login/submitMfa`; remotely the tokens must not reach the vault before
  the owner check, so the login can't go through the shared client.
- **Tools never wait for a sign-in**, here or in the stdio build:
  `signInRequired()` gives a `SignInRequiredError` and `withAuth` turns it into
  the existing `not_authenticated` error (the app shows its form) with the
  one-time link in the text. Data-only tools and workout tools put the link in
  their message.
- **Token refresh is serialized in the vault:** `freshTokens()` refreshes an
  expiring OAuth2 token once for concurrent requests.
- **Time zone:** Workers run in UTC, so "today" (briefing, dashboard, training
  week) would be wrong for most users. The owner's browser time zone
  (`request.cf.timezone`) is recorded whenever they open `/authorize` or a
  sign-in link; MCP requests come from Claude's/OpenAI's servers, so they can't
  be used for this.
- **`resourceMeta` / Claude `ui.domain`: not sent.** The app makes no network
  requests and is fully self-contained, so it needs no dedicated origin; the
  resource keeps `resourceDomains: []`, `connectDomains: []`.
- **Free-plan limits:** the dashboard fetches the metrics whose worst-case
  requests fit in 40 (`metricRequests`: one per 28-day page for paged metrics,
  shared sleep pages counted once) and returns the rest in `deferred`, which the
  view requests next. `app.html` is decoded once per isolate. The replay's real map is off
  (`realMapUnavailable`): it fans out to dozens of tile requests and decodes them
  on the CPU. Moving it into the browser is future work (needs CSP `connectDomains`).
- **Cache API is best-effort:** on `*.workers.dev` it stores nothing, so map data
  and replay assets are fetched each time (assets from the GitHub release,
  SHA-256 checked).
- **Tests run in Vitest 5:** `@cloudflare/vitest-pool-workers` needs Vitest 4, so
  `tests/worker/` bundles the Worker with `wrangler deploy --dry-run` and runs it
  in Miniflare (via `convertV4MiniflareOptions`; wrangler 4.15x ships Miniflare 5
  beta) with a fake Garmin as `outboundService`.
- **Typecheck:** `tsconfig.worker.json` uses workers types plus Node types (the
  client's lazily imported file storage); the Worker's own code imports no
  `node:*` (guarded by `tests/deps.test.ts`).
- **OAuth1 signing** moved to WebCrypto (`signRequest`), byte-identical to the
  `createHmac` signatures (tested); `FileTokenStorage` is loaded lazily and
  exported from `garmin-connect/node`.

## Verified (agent)

- S2: `createMcpHandler` + `registerAppResource` in workerd: `tools/list`,
  `resources/read` (app.html from ASSETS) and tool calls over Streamable HTTP
  (`npm run test:worker`).
- S3: Worker script 392 KiB gzipped with `app.html` (6.5 MB) as a static asset;
  CI fails above 3 MB.

## Needs a person (before release)

- [x] S1: Garmin sign-in works from Cloudflare (2026-11-11, `garmin-mcp-app-dev`, connected from
      Claude Code): passphrase → Garmin sign-in → token, then briefing, readiness,
      dashboard (52 weeks), training week, replay and a data-only tool all answered
      with real data. No failed invocation; `/mcp` calls used 6–69 ms CPU, `/authorize` up to 19 ms.
- [ ] S4: Deploy button from the repo root on a free account without a card (npm workspaces, `npm run build`).
- [ ] S5: UI rendering on Claude web, Claude desktop (remote connector), Claude iOS/Android, ChatGPT web; text fallback everywhere.
- [ ] Wrong passphrase rejected, lockout, second Garmin account rejected (also covered by `test:worker`).
- [ ] Household on real devices: invite from the settings on a phone, a second person joins from Claude iOS/Android, sees only their data; removal disconnects them.
- [ ] The updater in a real copy: daily run, manual run, Workers Builds redeploys after its push.
- [ ] Garmin token revoked → sign-in form where the UI renders, working one-time link elsewhere, no reconnect.
- [ ] No tool exceeds the free plan's CPU limit (replay data, briefing), nor
      `resources/read` of the 6.5 MB `app.html` (serializing it took 14–19 ms
      on a laptop; the test serves a stub).
- [ ] `.mcpb` and ChatGPT desktop plugin behave exactly as v0.10.0.
- [ ] Production Worker shows no stored logs; `garmin-mcp-app-dev` does.
- [ ] Signing in remotely doesn't sign out local clients (separate tokens).

## Found while checking

- **The `cf` CLI (1.0 beta) can't deploy this repo as it is:** `cf deploy` refuses an npm
  workspace root and reads only `cloudflare.config.ts`, where Durable Objects are declared
  as `exports` instead of `migrations`. The S1 check deployed a wrangler-built bundle from a
  folder outside the repo with a converted config.
- **`wrangler.jsonc` deploys from the repo root** (2026-11-11, `wrangler deploy --env dev`
  under a throwaway name, with `--secrets-file .dev.vars`): KV provisioned, migration
  applied, landing page, metadata, `/register` and the `/authorize` page answered. The
  Deploy button itself (S4) is still unchecked. Both test Workers were deleted afterwards.
- **`/app` is public:** the static asset `app.html` is served without a token at `/app`
  (6.5 MB). It holds no data, only the open-source UI.
- **CPU on the free plan:** several `/mcp` calls took 16–69 ms CPU and still ended `ok`.
  Whether the free plan's limit lets that through every time is not settled.
- **Claude Code shows the model only `structuredContent`:** a view tool's result read
  `{"view":"briefing","args":{…}}` there, without the data in the text block. Fixed: the
  view routing is left out for Claude Code alone (`src/tools/view.ts`); it sends its name
  and capabilities with each request, so this works on the stateless Worker too.

## Later

- Keep `wrangler.jsonc` stable, migrations append-only, never rename bindings or
  `GarminVault`: on a clash the updater takes the release's file, so an owner's own
  edits to it are lost. Copies whose workflow predates `scripts/merge-wrangler.mjs`
  still drop a release change in the same hunk as their name/IDs, until the owner
  replaces the workflow with `docs/update-garmin-mcp-app.yml`.
- Check with a real Deploy-button copy: Actions enabled, the updater's push
  triggers Workers Builds, scheduled runs keep running.
- Real map in the browser; hardening the sign-in pages against look-alike sites.
