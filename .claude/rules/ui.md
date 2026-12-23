---
paths:
  - "src/**/*.tsx"
  - "src/app.css"
  - "src/briefing-model.ts"
  - "src/tools/briefing.ts"
---

# UI

## Host theme integration

The app uses `useHostStyles` from `@modelcontextprotocol/ext-apps/react` to receive the host's theme and CSS variables at runtime. The host (e.g. Claude Desktop) sends `hostContext` during `ui/initialize` with:

- `theme` — `"light"` or `"dark"`, applied via `data-theme` attribute on `<html>`
- `styles.variables` — CSS variables like `--color-background-primary`, set on `<html>` via `style.setProperty()`

In `src/app.css`, shadcn variables are mapped to host variables with OKLCH fallbacks:

```css
--background: var(--color-background-primary, oklch(1 0 0));
--foreground: var(--color-text-primary, oklch(0.145 0 0));
```

This way all shadcn components automatically use the host's palette when embedded, and fall back to hardcoded values in standalone dev UI. The mapping table is documented in the CSS comment block in `src/app.css`.

Dark mode uses `[data-theme="dark"]` selector (not `.dark` class) to match what `applyDocumentTheme()` from ext-apps sets. The chart.tsx `THEMES` map is also updated to match.

Host variables use `light-dark()` CSS function (resolved via `color-scheme` set by `useHostStyles`). The body uses `background-color: transparent` so the host's actual background shows through the iframe. Card and popover backgrounds map to `--color-background-ghost` (transparent when embedded, solid in dev UI fallback) so `<Card>` wrappers blend seamlessly with the host. Card border uses `border-border/50` and no shadow for a subtle appearance when embedded.

## Dark mode guidelines

The host sets `data-theme="dark"` on `<html>` at runtime. All UI must adapt correctly.

**1. Use shadcn Tailwind classes wherever possible**

These automatically resolve to the correct light/dark values via CSS variables:

```tsx
// Good — adapts to dark mode automatically
<div className="bg-background text-foreground border-border/50" />
<span className="text-muted-foreground" />

// Bad — hardcoded color, invisible in dark mode
<div className="bg-white text-gray-900" />
<span style={{ color: "oklch(0.5 0 0)" }} />
```

**2. Chart colors: use the `--chart-1` through `--chart-5` palette**

All charts reference `var(--chart-N)` in their `chartConfig`. Do NOT create one-off CSS variables for individual chart series. The palette is defined in `app.css` with harmonized OKLCH values for both light and dark:

| Slot        | Light (hue)     | Dark (hue)        | Semantic use                         |
| ----------- | --------------- | ----------------- | ------------------------------------ |
| `--chart-1` | Orange (41)     | Blue-purple (264) | Steps, REM sleep, Training readiness |
| `--chart-2` | Teal (185)      | Green-cyan (162)  | Body battery, Light sleep, HRV, VO2  |
| `--chart-3` | Blue (265)      | Blue (265)        | Resting HR, Aerobic TE, REM sleep    |
| `--chart-4` | Purple (310)    | Purple (310)      | Deep sleep                           |
| `--chart-5` | Red-orange (25) | Red-orange (25)   | Anaerobic TE, Awake                  |

All values share the same lightness/chroma range (L 0.55-0.65 light, 0.65-0.72 dark; C 0.16-0.22) for visual harmony. Only `--success` exists as a utility variable for the "Connected" indicator dot.

**3. ChartConfig: reference `var(--chart-N)` directly**

shadcn's `ChartStyle` generates `--color-{key}: {config.color}` scoped to the chart container. Using `var(--chart-N)` avoids circular references:

```ts
// GOOD — ChartStyle generates: --color-restingHR: var(--chart-3)
const chartConfig = {
  restingHR: { color: "var(--chart-3)" },
};

// BAD — creates circular --color-foo: var(--color-foo) → black
const chartConfig = {
  foo: { color: "var(--color-foo)" },
};
```

**4. Inline styles and SVG gradients: add fallbacks**

Inside `<ChartContainer>`, ChartStyle provides `--color-{key}`. Add the base variable as fallback:

```tsx
<stop stopColor="var(--color-aerobic, var(--chart-3))" />
<span style={{ backgroundColor: "var(--color-restingHR, var(--chart-3))" }} />
```

**5. Avoid Tailwind color utilities that don't map to CSS variables**

Tailwind utilities like `bg-green-500` don't adapt to dark mode. Use CSS variables:

```tsx
// Bad
<span className="bg-green-500" />
// Good
<span style={{ backgroundColor: "var(--success)" }} />
```

**Quick reference: variable layers**

| Layer             | Example                         | Set by                                    | Scope              |
| ----------------- | ------------------------------- | ----------------------------------------- | ------------------ |
| Host variables    | `--color-text-primary`          | `useHostStyles` at runtime                | `<html>`           |
| shadcn variables  | `--foreground`, `--border`      | `app.css` `:root` / `[data-theme="dark"]` | `<html>`           |
| Tailwind theme    | `--color-foreground`            | `@theme inline` block                     | Tailwind utilities |
| Chart palette     | `--chart-1` through `--chart-5` | `app.css` `:root` / `[data-theme="dark"]` | Global             |
| ChartStyle scoped | `--color-restingHR`             | `chart.tsx` `<ChartStyle>`                | `[data-chart=...]` |

## Insight UI building blocks

Shared pieces for views that frame data and hand interpretation to Claude:

- **`useAppActions()`** (`src/lib/app-actions.tsx`) — `callTool`, plus `ask(text)` (sends `text` as the user's next message via `ui/message`) and `shareContext(text, data?)` (tells Claude what's on screen via `ui/update-model-context`; overwrites the previous one, sent with the next user message). Check `canAsk` / `canShareContext` — hosts may not support them; hide the control rather than show a dead one.
- **`<AskClaude questions={[...]} />`** (`src/components/ask-claude.tsx`) — suggested follow-up questions as chips. Questions land in the chat, away from the view, so make them self-contained (name the run/date/metric, not "this").
- **`<StatTile>` / `<StatusBadge>` / `<Sparkline>`** (`src/components/stat-tile.tsx`) — the stat-tile contract: label · value (+unit) · delta vs a named baseline · status · sparkline.
- **Status palette** — `--status-good` / `--status-warning` / `--status-critical` (Tailwind `bg-status-good` etc.), validated with the dataviz palette checks for light and dark. Only for marks (dots, meter fills), always with an icon + label; text uses text tokens.
- **The app suggests, Claude interprets.** Views show data, baselines and status; recommendations come from Claude (via tool descriptions/prompts and `AskClaude`), not hardcoded advice.

Dataviz rules for new charts (from the dataviz skill): pick the form before color; one y-axis per chart (two measures → small multiples, never dual axes); a single series needs no legend (the title names it); thin marks (2px lines, ≤24px bars with 4px rounded ends), solid hairline gridlines; text never wears the series color; a hover tooltip on every plotted chart and a table/values fallback; dark mode checked. The existing `--chart-1…5` palette fails the categorical checks for chart-3↔chart-4 and dark chart-1 contrast — for a single-series chart use `--chart-3` (passes contrast in both themes).

**Composite insight tools** (e.g. `get-daily-briefing` in `src/tools/briefing.ts`): fetch sources with `Promise.allSettled` (one failure leaves a gap, not an error), keep the pure framing (baselines, deltas, statuses, the `shareContext` summary, `AskClaude` questions) in a unit-tested module (`src/briefing-model.ts`, shared by server and view), and return each metric as `{ value, unit, baseline: { name, … }, delta, status, missing? }`. The view re-calls the tool to render, so the tool caches its result for 2 minutes to avoid doubling Garmin requests.

Dev UI: the mock host advertises `message` and `updateModelContext`; what views send is recorded on `window.__devHost.messages` / `.contexts` and logged as `[dev host]`.

## Recharts v3 + shadcn compatibility

shadcn's official chart component targets Recharts v2. Since we use Recharts v3, `chart.tsx` is a community-adapted version. Tracking issue and community patches:

- Issue: https://github.com/shadcn-ui/ui/issues/7669
- noxify's gist: https://gist.github.com/noxify/92bc410cc2d01109f4160002da9a61e5
- arolariu's PR-based version (latest): https://github.com/shadcn-ui/ui/pull/8486#issuecomment-3627835576

When shadcn officially ships Recharts v3 support, replace `chart.tsx` with the official version.
