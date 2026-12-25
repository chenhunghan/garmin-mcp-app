# garmin-mcp-app

MCP App server with interactive React UI for Garmin Connect integration.

## Key concepts

- `ui://` URIs are opaque identifiers, not real URLs — the host fetches them as MCP resources
- `vite-plugin-singlefile` inlines all app JS/CSS — including React, Recharts and `@modelcontextprotocol/ext-apps` — into one self-contained `dist/app.html` (no CDN, so it works in ChatGPT's stricter sandbox and offline)
- Tools declare `_meta.ui.resourceUri` to link a UI to a tool invocation
- App ↔ Server communication: `app.callServerTool()` (app-initiated) and `app.addEventListener("toolresult", …)` (server-pushed)
- SDK: `@modelcontextprotocol/ext-apps` 2.x on the split MCP SDK 2.x packages — `McpServer` / `StdioServerTransport` from `@modelcontextprotocol/server`, `Client` / `InMemoryTransport` from `@modelcontextprotocol/client` (the old `@modelcontextprotocol/sdk` package is not used). Tool `inputSchema` / prompt `argsSchema` are `z.object(...)` (raw shapes are deprecated, removed in 3.0). Node 20+.
- See: https://modelcontextprotocol.io/docs/extensions/apps

## Self-hosted Worker (remote MCP)

The same server also runs as a Cloudflare Worker each user deploys to their own account (`wrangler.jsonc` at the root, Deploy button in the README), for themselves and optionally a household (invited members, each with their own Garmin account and vault). Design notes and the open HUMAN checks: `docs/worker-notes.md`.

- **Two entries, one server:** `src/index.ts` (stdio) → `createServer(version, localDeps())`; `src/worker/index.ts` → `createServer(version, await remoteDeps(env, origin, grant))` per request behind `@cloudflare/workers-oauth-provider`.
- **`ServerDeps` rule** (`src/deps.ts`): tools and `server.ts` get the Garmin client, settings, map fetch, assets, app HTML, sign-in, request budget and time zone from `deps` — never import `getClient`, `node:*`, `settings.ts`, `signin-page.ts`, `login-key.ts`, `geo/fetch.ts`, `asset-store.ts` (`tests/deps.test.ts`). A tool uses the client `withAuth` hands it, not `deps.getClient()`: it stays with one account until the tool is done. `src/worker/` imports no `node:*`, never uses `console`, and the stdio bundle contains none of it.
- **Signing in:** without a sign-in every tool answers at once with `deps.auth.signInRequired()`: a `SignInRequiredError` with a one-time link, to the Worker's `/signin` or to a page of the stdio process on 127.0.0.1 (`src/signin-page.ts`, open only while someone may sign in). `withAuth` answers `not_authenticated` and the app shows its form. Both pages take their forms, words and limits from `src/signin-forms.ts`.
- **Remote state:** all of it is sealed in `GarminVault` Durable Objects: `owner` (owner's tokens + shared state: sign-ins, links, invites, members, sessions, lockout), `member:<id>` (a member's tokens, settings, time zone), `keyring` (the generated key used when `TOKEN_ENCRYPTION_KEY` isn't set). Grants carry `props.person`; `remoteDeps(env, origin, grant)` picks the vault.
- **Pages** (for people who aren't technical): one question per screen, few words, at most two fields, one main button; details behind `ask()`. `/` steps to add it to an assistant, `/authorize` and `/signin` connecting, `/join?code=` an invitation, `/owner` settings (Garmin, family, updates). `OWNER_PASSPHRASE` is "Your own password … not Garmin's" (`ownPasswordField`), because people type their Garmin password there. They must work with password managers and screen readers (WCAG 2.2 AA): every field has `autocomplete`, and a form with a password has exactly one button, since some managers press it. `tests/worker/pages.test.ts`, and `tests/signin-page.test.ts` for the one on people's own computers, meet every page and check this (`PAGES_OUT=file.jsonl` saves them): a new page or error goes there too. A pressed button says that its answer is on its way, and a second press sends nothing: `BUSY_SCRIPT` in `src/html.ts`, on every page with a form, allowed by the hash beside it. One that waits for Garmin has words of its own (`takesLong`). It's only for the eyes: every form works without it, and the server handles two presses by itself. No test runs it, so try a change to it in a browser.
- **Updates:** `.github/workflows/update-garmin-mcp-app.yml` runs only in users' copies; upstream CI/release jobs are guarded with `github.repository == 'chenhunghan/garmin-mcp-app'`. Cloudflare's Deploy-button copy drops `.github/`, so the workflow is duplicated at `docs/update-garmin-mcp-app.yml` (a test keeps them identical) and `scripts/build.mjs` prints a prefilled GitHub editor link in the build log when the workflow is missing (`scripts/update-bootstrap.mjs`).
- **Compatibility invariants** (stdio channels must not change): `dist/index.js` + `dist/app.html` only in `dist/` (`build/worker-assets/` holds the Worker's copy); tool names, schemas and app-only visibility; `~/.garminconnect` / `GARMIN_TOKEN_PATH`, `GARMIN_MCP_APP_CACHE`, `garmin-mcp-app-settings.json`; the in-memory RSA login key; demo mode; `openai/*` `_meta`; empty resource CSP; `pack`, `pack:validate`, `pack:chatgpt` in CI.
- **wrangler.jsonc:** keep changes rare (deployed copies get resource IDs written into it), migrations append-only, never rename bindings or `GarminVault`; production logs off, `env.dev` on.
- Commands: `npm run dev:worker` (build + `wrangler dev`, secrets in `.dev.vars`, see `.dev.vars.example`), `npm run test:worker` (Miniflare, fake Garmin), `npm run test:local`, `npm run deploy` / `deploy:dev`.
- **Same behavior in both:** `npm run test:local` (after `npm run build`) starts `dist/index.js` over stdio against an imitation of Garmin (`tests/support/garmin.ts`), and calls every tool on it and on the Worker (`tests/local/parity.test.ts`): the same tools, descriptions, schemas, answers and sign-in pages. A difference made on purpose goes in `ON_PURPOSE` there, with its reason. `TEST_NODE=/path/to/node` runs the command with another Node.js.
- **No background work:** in both, the server itself has no schedule, polling or keep-alive for Garmin. A call from an assistant, also in a routine, is a person's use, and `INSTRUCTIONS` in `src/server.ts` and `docs/muse.md` tell assistants to be proactive and to read without asking first (`tests/instructions.test.ts`).

## Monorepo

### Dev UI (`npm run dev:ui`)

Runs the React UI standalone in a browser at `localhost:5173`, wired to the MCP server running in-process. This lets you test MCP app against the actual MCP server connecting to Garmin API without deploying to Claude Desktop.

**Debugging the dev UI with agent-browser:**

Use the `agent-browser` skill to inspect and interact with the dev UI:

This is the preferred way to debug the MCP app UI during development — it can read elements, check auth state, interact with forms, and inspect console logs without needing a real browser window.

### garmin-connect library

- OAuth 1.0a → OAuth 2.0 token exchange flow with Garmin SSO
- `GarminClient` — main entry point
- `FileTokenStorage` (`garmin-connect/node`, loaded lazily so the client runs on Workers) — persists tokens to `~/.garminconnect/`; OAuth1 is signed with WebCrypto
- Every assistant on a computer runs its own process with the same token files. The client loads them on every tool call (`resume()`), so a sign-in, sign-out or refresh in one counts in all. Changes go through `FileTokenStorage` only: it takes turns with a lock file, replaces whole files, and keeps a refreshed token only if nobody signed out or in meanwhile. A file that can't be read is a `GarminStorageError`, never "signed out"
- Tests: `vitest` (`npm run test:lib`)

### Garmin Connect API

Base URL: `https://connectapi.garmin.com/`

In development, by default, tokens are saved at `~/.garminconnect/oauth2_token.json`. To test API endpoints directly with curl:

```bash
TOKEN=$(python3 -c "import json; print(json.load(open('$HOME/.garminconnect/oauth2_token.json'))['access_token'])")

# Profile
curl -H "Authorization: Bearer $TOKEN" "https://connectapi.garmin.com/userprofile-service/socialProfile"
```

Key gotchas:

- Some endpoints use `?date=` query params (heart rate, sleep, summary); path params return 403
- Steps endpoint uses `/{start}/{end}` date range format
- Stress endpoint uses `/{date}` path param (works fine)
- Workout DELETE returns 204 No Content (no JSON body)
- Workout JSON: build it with `buildWorkout()` (`packages/garmin-connect/src/workout-builder.ts`, used by `create-structured-workout`) rather than by hand — it handles step/condition/target IDs, depth-first `stepOrder`, `childStepId`, and pace targets in m/s (`targetValueOne` = slower pace)
- Calendar (`getCalendar`) activity items: `duration` is in milliseconds, `distance` in centimeters; a month's response also includes the neighbouring days of its grid, so de-duplicate by item id when fetching two months
- Training effect (aerobic/anaerobic) is included in `get-activity-details` response under `summaryDTO.trainingEffect` and `summaryDTO.anaerobicTrainingEffect`
- API paths match Python [garth](https://github.com/matin/garth) library — use it as reference for new endpoints; [python-garminconnect](https://github.com/cyberjunky/python-garminconnect) has the broadest endpoint list
- Garmin **omits keys that don't apply** instead of sending null (e.g. no elevation/GPS keys on treadmill runs) — don't assume every activity has the same fields
- Some endpoints return **204 No Content** when there's no data for a date (endurance/hill score for a single day) — `connectapi` returns `undefined`
- IDs are numbers in most responses (`activityId`, `workoutId`) but `deviceId` is a string inside activity details — tool input schemas accept `string | number` for IDs
- `/device-service/deviceregistration/devices/usage` was retired (404); last-used device is `/device-service/deviceservice/mylastused`
- 429 → `GarminRateLimitError`; other non-2xx → `GarminApiError` with `.status`
- A change (POST, PUT, DELETE) that was sent without a clear answer (5xx, 408, lost connection, unreadable body) → `GarminUnconfirmedError`: Garmin may have made it, so nothing repeats it and the tool says where to look first (`change()` in `src/tools/workouts.ts`). When one of two changes was made, the answer names what exists. `fetch` repeats a change by itself only in Node after a 421 (a refusal) and on Workers for a DELETE when a used connection breaks off (so a 404 to one says "already gone")

## Testing

- `npm run test:lib` — library tests (SSO flow with mocked fetch + every endpoint against recorded fixtures)
- `npm test` — calls every MCP tool through an in-memory MCP client against the recorded fixtures
- Both run in CI and are fully offline: [MSW](https://mswjs.io) serves sanitized recordings from `packages/garmin-connect/tests/fixtures/`, matched by exact method + URL, so the tests also check that each method builds the right request

### Live API check (manual, before releases)

`npm run test:live` calls every read-only endpoint on the real Garmin API and validates the responses against the zod schemas in `packages/garmin-connect/tests/schemas.ts`. It is deliberately careful so it can't get an account blocked:

- uses saved tokens in `~/.garminconnect` only — **never signs in** (sign in through the app first)
- one request at a time, 2 s apart, read-only endpoints only
- stops on the first 429 or 403
- never runs in CI or on a schedule

Raw responses land in `packages/garmin-connect/.live-capture/` (gitignored, contains personal data — never commit it). To refresh the offline tests from a live run:

```bash
npm run test:live                                  # capture + validate
npm run schemas:generate -w packages/garmin-connect # only if Garmin changed a shape on purpose
npm run fixtures:update  -w packages/garmin-connect # sanitize captures into fixtures
```

`fixtures:update` scrubs identity (IDs, name, email, GUID, displayName — also inside URLs), GPS, place names (Garmin names activities after the location), device serials, birth date/height/weight, and trims time series to 20 samples; it fails if any identifying value survives. It then **replaces every value with synthetic data** (`tests/live/synthesize.ts`): per-field random scaling (forced ≥15% away from 1) plus noise for metrics, every timestamp replaced by a uniformly random instant in the capture window, independent of the real value (shifted timestamps leaked the time zone: Garmin repeats the same instant across many fields), fixed placeholder weight/height, generic device/gear/settings strings and health labels — so fixtures keep Garmin's structure and types but not the account's values. Randomness is unseeded on purpose, so each `fixtures:update` produces different values. **Still review the fixture diff before committing** — the check only knows the identity values it collected.

When a live schema check fails, decide whether Garmin changed (update the client/UI, then regenerate) or the schema was too strict for your data (e.g. a field only some activity types have).

### Adding an endpoint

1. Add the method to `packages/garmin-connect/src/client.ts`
2. Add a case to `packages/garmin-connect/tests/live/endpoints.ts`
3. Add a tool (data-only tools go in `src/tools/insights.ts`) and its args in `tests/support/tool-args.ts` — a test fails if a tool has neither args nor an exclusion reason
   Then `npx vitest run tests/manifest.test.ts -u` lists it in `manifest.json`
4. `npm run test:live`, then `schemas:generate` and `fixtures:update`, and review the fixture diff

## View routing (tool → chart)

All tools share a single `ui://garmin-mcp-app/app.html` resource. The app uses `structuredContent.view` in tool responses to decide which chart to render, and `structuredContent.args` to show **what Claude asked for** (a specific date or activity) instead of today/latest.

### Which tools open the UI

- **Tool with a UI and a view** (`registerAppTool` + `_meta.ui.resourceUri`, view passed to `withAuth`) → Claude Desktop opens the panel and the app renders that chart.
- **Data-only tool** (plain `server.registerTool`, e.g. everything in `src/tools/insights.ts`) → no panel; Claude just gets the data. The app can still call it via `callServerTool` (MCP Apps visibility defaults to `["model", "app"]`).
- Never register a UI tool without a view: it opens an empty "Connected to Garmin" panel. `tests/tools.test.ts` fails if any UI tool returns no view.

### How it works

1. **Server** (`src/tools/data.ts`, `src/tools/workouts.ts`) — pass a view and the call's arguments to `withAuth()`:

   ```ts
   async ({ date }) => withAuth((client) => client.getSleepData(date), "sleep", { date }),
   ```

   This adds `structuredContent: { view: "sleep", args: { date } }` to the tool response — for every client except Claude Code (`viewRouting` in `src/tools/view.ts`): it gives the model `structuredContent` *instead of* the text when both are there, so the model read `{"view":…}` and none of the data. The exception is deliberately narrow (`clientInfo.name` in `TEXT_ONLY_CLIENTS` and no MCP Apps capability announced): a host that renders the app must never lose its routing. Several tools can share a view (e.g. `get-hrv` and `get-training-status` → `training`; `get-body-battery` → `heart-rate`; `get-vo2-max` → `race-predictions`; all workout tools → `workouts`; `show-training-week` → `week`). Workout step rendering/formatting is shared in `src/components/workout-steps.tsx`.

2. **App** (`src/app.tsx`) — a `toolresult` listener (registered in `onAppCreated`, before connect) sets `visibleCharts` and `toolArgs`:

   ```ts
   app.addEventListener("toolresult", (params) => {
     const sc = params.structuredContent as Record<string, unknown> | undefined;
     if (typeof sc?.view === "string" && VALID_VIEWS.has(sc.view)) {
       setToolArgs(sc.args as ToolArgs);
       setVisibleCharts(new Set([sc.view]));
     }
   });
   ```

   Use `addEventListener`; the `app.ontoolresult = …` setters are deprecated (ext-apps 1.4+).

3. **Render** — charts get the args: `<SleepChart callTool={callTool} args={toolArgs} />`. Helpers in `src/lib/tool-args.ts`:
   - `anchorDate(args)` — last day a range chart shows (requested `endDate`/`date`, else today); range pickers count back from it
   - `anchorSuffix(args, "range" | "day")` / `rangeLabel(label, args)` — say which day is shown when it isn't today ("Sleep · to Sun 20 Sept", "7 days" instead of "Last 7 days")
   - `resolveActivity(callTool, args)` (`src/lib/activity.ts`) — the requested activity, else the latest; includes the date, since Garmin auto-names many activities identically

4. **Expensive views render the tool result itself** — `app.tsx` also parses the result's text into `toolData`; `DashboardView` gets it as `data` so opening the panel doesn't repeat Claude's Garmin requests, and only calls the tool again when the user changes the filters (missing metrics only, cached per range).

Long-range series (`packages/garmin-connect/src/series.ts`, used by `show-performance-dashboard`): `fetchMetricSeries` returns `{ date, value, low?, high? }[]` + a summary per metric, daily for ≤ 12 weeks and weekly beyond. Verified limits: HRV, resting HR, VO₂ max, training status and weight answer a whole year in one request; sleep stats, body battery, daily steps/stress need 28-day pages (Garmin answers 400 beyond); there is no weekly sleep endpoint.

Dates: use `formatDate`/`parseDate` from `src/lib/dates.ts` (local calendar days). Never `toISOString().slice(0, 10)` — it prints UTC and lands on the previous day east of UTC.

### Adding a new chart

1. Create `src/my-chart.tsx` with `export function MyChart({ callTool, args })` (same prop pattern as `StepsChart`); anchor dates on `anchorDate(args)`
2. Add `"my-view"` to `VALID_VIEWS` in `src/app.tsx` (and to the dev UI's all-charts set)
3. Add the conditional render: `{visibleCharts?.has("my-view") && <MyChart callTool={callTool} args={toolArgs} />}`
4. In `src/tools/data.ts`, pass `"my-view"` and the arguments to `withAuth()` for the relevant tool
5. Add `src/my-chart.tsx` to `tsconfig.json` exclude list and `tsconfig.app.json` include list

### Dev UI vs Claude Desktop

The `__DEV_UI__` compile-time flag (set in `vite.config.dev.ts`) controls the default:

- **`npm run dev:ui`** → `__DEV_UI__ = true` → all charts shown immediately (no host tool calls)
- **`npm run dev:ui` with `?tool=<name>&args=<json>`** → simulates Claude calling that tool: the real tool runs and its result is delivered to the app like Claude Desktop does, so routing and args can be tested in a browser, e.g. `http://localhost:5173/?tool=get-activity-splits&args={"activityId":123}`
- **Production build** → `__DEV_UI__ = false` → `visibleCharts` starts as `null`, waits for the tool result

## MCP App in Claude Desktop

### Testing with Claude Desktop

`npm run dev` works with Claude Desktop — it watch-builds both `dist/app.html` (Vite) and `dist/index.js` (esbuild). After changes, use **Developer > Reload MCP Configuration** in Claude Desktop to restart the server process. To trigger the MCP App UI, ask Claude to use any Garmin tool (e.g. "show my steps").

### Debugging

**Server logs:** `~/Library/Logs/Claude/mcp-server-garmin-mcp-app.log` — shows all JSON-RPC messages between Claude Desktop and the MCP server. Key things to look for:

- `resources/read` response — verify `app.html` content has JS (64K+, not just 16K of CSS)
- `_meta.ui.csp` — verify CSP domains are included in the response
- `tools/call` from the app (e.g. `garmin-check-auth`) — confirms the React app connected via `useApp()`

**Client-side errors:** Enable Developer Mode (Help > Troubleshooting), then open DevTools (Cmd+Option+I). Check Console for:

- CSP violations (`connect-src`, `script-src`) — the app must not load anything external; the resource declares no CSP domains

### Build: Vite singlefile, fully bundled

`vite-plugin-singlefile` inlines all JS/CSS — React, Recharts and ext-apps included — into one self-contained `dist/app.html` (~1 MB). The `flattenAppHtml` Vite plugin moves `dist/src/app.html` → `dist/app.html` after each build (including watch mode).

**Gotchas:**

- Don't externalize dependencies to a CDN (esm.sh etc.): ChatGPT's sandbox is stricter, and the old esm.sh setup also caused `z.custom is not a function` Zod mismatches for ext-apps. If something external is ever unavoidable, declare its domain in the resource `_meta.ui.csp` (`resourceDomains` + `connectDomains`, see `src/server.ts`).

## Naming and trademarks

The user-facing product name is **garmin-mcp-app** (Claude extension `display_name`, ChatGPT marketplace name, MCP server `title`); including the ChatGPT plugin, whose `displayName` is also the composer @-mention (`@garmin-mcp-app`) — never "Garmin" alone, which would imply an official Garmin product. Describing compatibility is fine ("Connected to Garmin", "for Garmin users"). Don't use Garmin's logo or artwork (the icon is an original generic watch). Keep the disclaimer in the README and plugin/extension descriptions: "Unofficial. Not affiliated with or endorsed by Garmin. Garmin is a trademark of Garmin Ltd." Internal plugin/server IDs (`garmin`) are not the product name.

## Rules that load with their files

`.claude/rules/` holds the details for the run replay and real map (`run-replay.md`), UI, theming and charts (`ui.md`), demo mode (`demo-mode.md`) and the ChatGPT plugin (`chatgpt-plugin.md`). They load when matching files are read; read them first when planning such work.

- **Host-neutral UI**: never hardcode "Claude" in user-visible text. `useAppActions().assistantName` comes from the host (`app.getHostVersion()`): "Claude", "ChatGPT", or null → plain "Ask". Preview in the dev UI with `?host=ChatGPT`.

## Reference implementation

[excalidraw/excalidraw-mcp](https://github.com/excalidraw/excalidraw-mcp) — well-maintained MCP App with a similar architecture (Vite singlefile). Useful to compare when debugging Claude Desktop rendering issues.
