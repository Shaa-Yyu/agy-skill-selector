# Project Technical Plan (`docs/PLAN.md`)

## 1. Goal & Scope
- **Project**: `agy-skill-selector` (Antigravity Skill Selector Plugin & MCP App)
- **Core Goal**: Provide an official Antigravity plugin with a compact `aux_pane` MCP App dropdown selector that discovers Skills across all 4 Antigravity sources (workspace, global, plugins, built-in), supports multi-select, search, source filtering, pinned favorites, and detail preview, and automatically attaches selected Skills to the user's next chat message as a Context Pill via `app.updateModelContext()` (hybrid concise instruction + `SKILL.md` path/summary) plus a one-click trigger via `app.sendMessage()`.
- **User Roles**: Local Antigravity desktop/IDE developer.

## 2. Tech Stack & Architecture
- **Frontend (`src/app/`)**: TypeScript + Vanilla DOM/CSS + `@modelcontextprotocol/ext-apps` SDK, bundled into a single self-contained HTML file via Vite + `vite-plugin-singlefile` (CSP-compliant, zero external CDN dependencies, synced to host light/dark CSS variables).
- **Backend (`src/server/`)**: Node.js + TypeScript + `@modelcontextprotocol/sdk` + `zod`, running as a local stdio MCP Server configured via `mcp_config.json` (`--data-dir ${PLUGIN_DATA}`).
- **Persistence**: Atomic JSON file store in `${PLUGIN_DATA}/preferences.json` (temp file + rename) for `pinnedIds`, `recentIds`, and `defaultFilter`.
- **Packaging**: Standard Antigravity plugin bundle (`plugin.json`, `mcp_config.json`, `skills/skill-selector/SKILL.md`, `assets/logo.svg`, built server & single-file HTML).

## 3. Directory & Module Ownership
| Directory / Module | Responsibility | Primary Owner |
|---|---|---|
| `src/shared/` | Shared TypeScript types & protocol constants | Shared (scaffolded by Gemini) |
| `src/server/` | 4-source Skill scanner, frontmatter parser, priority dedupe, atomic preferences store, hybrid context builder, MCP Server (`tools` + `ui://` resource) | Codex / GPT |
| `tests/server/` | Unit & MCP protocol integration tests (real temp fs, edge cases, security checks) | Codex / GPT |
| `src/app/` | Single-file MCP App UI (`aux_pane` dropdown, search, filters, multi-select, pins, preview, `updateModelContext`, `sendMessage`, theme sync) | Gemini / Antigravity |
| `plugin/`, `scripts/` | Plugin manifest, starter skill, logo, build & install scripts | Gemini / Antigravity |

## 4. Skill Discovery Priority & Security Rules
- **Discovery Order (highest priority wins on duplicate skill `name`)**:
  1. `workspace`: `<workspace>/.agents/skills/*/SKILL.md` and `<workspace>/.agent/skills/*/SKILL.md` (plus `_agents` / `_agent` if present, walking up to git root if applicable)
  2. `global`: `~/.gemini/config/skills/*/SKILL.md`
  3. `plugin`: `~/.gemini/config/plugins/*/skills/*/SKILL.md` (also records `pluginName`)
  4. `builtin`: `~/.gemini/antigravity/builtin/skills/*/SKILL.md`
- **Deduplication**: Deduplicate by normalized skill `name` (keeping the highest-priority entry, and recording shadowed duplicates count/paths if useful) and resolved real path.
- **Security**:
  - `app_get_skill_detail` and `app_build_context` MUST ONLY look up skills by `id` from the scanned allowlist — never read arbitrary user-supplied filesystem paths.
  - Frontmatter parser must handle CRLF/LF, folded/literal YAML scalars (`>`, `>-`, `|`, `|-`), quoted values, and malformed files gracefully without crashing the scan.
  - Preferences persistence must enforce valid schema, bounded array lengths, and atomic write (`tmp` + rename).

## 5. MCP Contract (`src/shared/types.ts`)
- **UI Resource**: `ui://skill-selector/app.html` (`mimeType: "text/html;profile=mcp-app"`, `_meta: { ui: { prefersBorder: false } }`)
- **Model + App Tool**:
  - `open_skill_picker`: optional `{ workspacePath?, query?, source? }`, `_meta: { ui: { resourceUri: "ui://skill-selector/app.html" }, "com.google.antigravity/ui": { entrypoints: [{ type: "aux_pane", title: "Skill Picker" }] } }`. Returns `content` + `structuredContent: ListSkillsResult`.
- **App-Only Tools (`_meta: { ui: { visibility: ["app"] } }`)**:
  - `app_list_skills`: optional `{ workspacePath?, query?, source?, includeShadowed? }` -> `ListSkillsResult`
  - `app_get_skill_detail`: `{ id: string, workspacePath?: string }` -> `SkillDetailResult`
  - `app_save_preferences`: `{ pinnedIds?, recentIds?, defaultFilter? }` -> `PreferencesResult`
  - `app_build_context`: `{ selectedIds: string[], workspacePath?: string }` -> `BuildContextResult` (returns hybrid context text block + updates `recentIds`)

## 6. Commands
- **Typecheck**: `npm run typecheck`
- **Tests**: `npm test`
- **Build All (Server + Single-File App + Plugin Bundle)**: `npm run build`
- **Dev UI Preview**: `npm run dev:app`
- **Install Local Plugin**: `npm run install:plugin`

## 7. Acceptance Criteria
- [ ] `npm run typecheck`, `npm test`, and `npm run build` all pass with exit code 0
- [ ] Unit & integration tests cover 4-source scanning, priority deduplication, frontmatter parsing (multiline/CRLF/malformed), atomic preferences persistence, path-traversal safety, and MCP tool/resource registration
- [ ] Single-file HTML output (`dist/app/index.html`) is self-contained (< 1 MiB, zero external CDN `<script>`/`<link>`)
- [ ] Browser verification confirms interactive dropdown, search, filters, multi-select, pin toggle, detail drawer, and context sync
- [ ] Independent Codex review has Critical=0, High=0
