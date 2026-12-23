---
paths:
  - "plugin/**"
  - ".agents/plugins/**"
  - "scripts/*chatgpt*"
  - "scripts/schemas/**"
  - "src/tools/openai.ts"
  - ".github/workflows/release-please.yml"
---

# ChatGPT plugin (openai/mcp-extensions)

The same server and UI also run as a **local ChatGPT desktop plugin** (Codex plugin format). ChatGPT-specific metadata is additive and ignored by Claude Desktop; it lives in `src/tools/openai.ts`:

- **Entrypoints** (`_meta["openai/ui"].entrypoints`): `get-daily-briefing` and `show-performance-dashboard` are sidebar items (`global`, open fullscreen), `show-training-week` is a thread tab (`thread`). Entrypoint tools MUST accept `{}`, have a `title` (shown as the label) and `icons` (monochrome `currentColor` SVG, 20×20). `registerAppTool`'s config type lacks `icons`, but it forwards the config — spread `entrypointIcons`.
- **Display modes**: the UI resource declares `_meta["openai/ui"].availableDisplayModes: ["inline", "fullscreen"]`.
- **Packaging**: `npm run pack:chatgpt` builds, assembles `build/chatgpt-plugin/` and validates it — a marketplace (`.agents/plugins/marketplace.json`, name `garmin-mcp-app`) with plugin `garmin` in the **root Agent Plugins format**: `plugin.json` (identity at the top level, ChatGPT presentation and `onboardingSkill` under `extensions["com.openai"]`), `mcp.json` (stdio server `node ./dist/index.js`, `cwd` must start with `./` or `${PLUGIN_ROOT}`), skills auto-discovered from `skills/`, icons from `plugin/assets`. `scripts/validate-chatgpt-plugin.mjs` checks both manifests against the vendored schemas in `scripts/schemas/` (also in CI). The older `.codex-plugin/plugin.json` layout is only a fallback — don't reintroduce it. Local MCP servers make it **Desktop only**. Users need Node 20+ on PATH (ChatGPT, unlike Claude Desktop's `.mcpb`, doesn't bundle Node).
- **Release**: the `chatgpt-plugin` job in `release-please.yml` publishes the packed folder to the `chatgpt-plugin` branch on each release.
- **Marketplace pointer on main**: `.agents/plugins/marketplace.json` (committed) lists plugin `garmin` with a git `url` source — `ref: "chatgpt-plugin"`, `path: "plugins/garmin"` — so users add just the repo (no ref) and get the latest _released_ build, while `main` holds no built files. (Verified with the Codex CLI: `url` sources honour `path` and `ref`; `github`/`git` source types list nothing.) `validate-chatgpt-plugin.mjs` fails if the pointer drifts from the packed layout. Until the first release publishes the branch, installing from the repo fails.
- **Install**: ChatGPT desktop → Settings → Plugins → **Add marketplace** (source `chenhunghan/garmin-mcp-app`, no ref), restart, install **garmin-mcp-app**; or `codex plugin marketplace add chenhunghan/garmin-mcp-app` + `codex plugin add garmin@garmin-mcp-app`. To test a local build: same dialog with source = the absolute path of `build/chatgpt-plugin`. Don't add a source branch as the marketplace ref — only `chatgpt-plugin` has the built `dist/`.
- Spec: https://github.com/openai/mcp-extensions/blob/main/docs/spec.md (v0.1, moving fast). We don't depend on `@openai/mcp-extensions` (it pins ext-apps 1.x / MCP SDK v1); the keys are hand-written.
