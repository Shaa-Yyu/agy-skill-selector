# Antigravity Skill Selector

[简体中文](./README.md) | [English](./README.en.md)

[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8%2B-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![MCP App](https://img.shields.io/badge/MCP_App-aux__pane-2563EB)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Antigravity Skill Selector** is an official-spec plugin (Plugin + MCP App) for **Google Antigravity**. It adds a compact, interactive **Skill Picker** dropdown inside Antigravity's auxiliary side pane (`aux_pane`) that discovers Skills across workspace, global, plugin, and built-in directories, supports live search, source filtering, pinned favorites, and multi-select, and automatically attaches selected Skills to your next chat message as **Context Pills** via `app.updateModelContext()`.

---

## Features

- **4-Source Discovery & Priority Deduplication**:
  Scans and deduplicates Skills in official Antigravity precedence order (`workspace > global > plugin > builtin`):
  1. **Workspace (`workspace`)**: `.agents/skills`, `.agent/skills`, `_agents/skills`, and `_agent/skills` in the active workspace (walking up to the `.git` root), MCP client `roots/list`, and registered Antigravity projects (`~/.gemini/config/projects/*.json`).
  2. **Global (`global`)**: `~/.gemini/config/skills/*/SKILL.md`
  3. **Plugin (`plugin`)**: `~/.gemini/config/plugins/*/skills/*/SKILL.md`
  4. **Built-in (`builtin`)**: `~/.gemini/antigravity/builtin/skills/*/SKILL.md`
- **Multi-Select & Native Context Pill Sync**:
  Selecting Skills immediately invokes `app.updateModelContext()` with concise activation instructions (including `SKILL.md` absolute paths and summaries), attaching them as Context Pills above your chat composer.
- **Search, Filtering & Persistent Favorites**:
  Filter by keyword or source (`All`, `★ Pinned`, `Workspace`, `Global`, `Plugin`, `Built-in`). Pinned favorites and recent history are atomically persisted under `${PLUGIN_DATA}/preferences.json` with a cross-process file lock.
- **Detail Preview & One-Click Trigger**:
  Preview `SKILL.md` excerpts in a side drawer (`app_get_skill_detail`), or click **One-Click Trigger** (`app.sendMessage()`) to activate selected Skills immediately. Text-only CLI clients receive a bounded readable summary with UI metadata stripped via capability negotiation.
- **Self-Contained Packaging & Hardened Security**:
  The frontend bundles into a single CSP-compliant HTML file with zero external CDN dependencies (`vite-plugin-singlefile`), and the server bundles into a standalone ESM artifact (`esbuild`) requiring no `node_modules` at install time. Includes workspace-root boundary enforcement, scanned-ID allowlists, symlink/junction rejection, and bounded reads.

> **Why `aux_pane` instead of injecting next to `Auto ∨`?**  
> Antigravity's plugin and MCP App specification does not expose a DOM injection slot inside the native composer footer toolbar. Using the official `aux_pane` surface paired with `updateModelContext()` provides native Context Pill attachment without modifying client binaries or breaking on app updates.

---

## Quick Start

### Prerequisites
- **Node.js >= 20** (v22+ recommended)
- **Antigravity Desktop / IDE**

### 1. Build & Install Locally

```bash
git clone https://github.com/<your-username>/agy-skill-selector.git
cd agy-skill-selector

npm install
npm run build
npm run install:plugin
```

`npm run install:plugin` validates the bundle and `plugin.json`/`mcp_config.json`, runs a real stdio MCP handshake smoke check (`initialize` → `tools/list` → `resources/read`) in an isolated staging directory, and installs cleanly into `~/.gemini/config/plugins/skill-selector/`.

### 2. Use in Antigravity
1. Open the **`+`** menu in Antigravity's auxiliary side pane and select **`Skill Picker`** (or ask the agent to *"Open Skill Picker"*).
2. Check one or more Skills to attach them to your next message, or click the trigger button to send immediately.

---

## Development & Testing

```bash
# Typecheck server & app
npm run typecheck

# Run full unit & integration test suite (8 files, 45 tests; hermetic, no prebuilt dist required)
npm test

# Launch standalone browser preview (http://localhost:4173) with mock host inspector
npm run dev:app

# Build server, single-file app HTML, and self-contained dist-plugin/ bundle
npm run build
```

---

## Project Structure

```text
agy-skill-selector/
├── plugin/                         # Plugin manifest, SVG logo, starter skill, and MCP config template
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── assets/logo.svg
│   └── skills/skill-selector/SKILL.md
├── src/
│   ├── shared/types.ts             # Shared TypeScript interfaces and MCP resource constants
│   ├── server/                     # Local stdio MCP Server
│   │   ├── index.ts                # CLI argument parsing & stdio entrypoint
│   │   ├── mcpServer.ts            # Tool/resource registration, capability negotiation, payload budgets
│   │   ├── skillScanner.ts         # 4-source scanner, priority dedupe, project discovery, safe reads
│   │   ├── frontmatterParser.ts    # YAML frontmatter parser (multiline, quoted, CRLF/LF)
│   │   ├── preferencesStore.ts     # Cross-process file lock & atomic JSON persistence
│   │   └── contextBuilder.ts       # Hybrid context & quick-send prompt builder
│   └── app/                        # Single-file MCP App UI
│       ├── index.html
│       ├── styles.css
│       ├── hostBridge.ts           # ext-apps SDK bridge + standalone preview mock
│       ├── ui.ts                   # Dropdown controller, multi-select sync & serialized prefs queue
│       └── main.ts
├── scripts/
│   ├── build-plugin.mjs            # Builds self-contained dist-plugin/ (esbuild + vite-plugin-singlefile)
│   └── install-plugin.mjs          # Transactional installer with stdio preflight check
└── tests/                          # Vitest unit, protocol, UI state, and packaging tests
```

---

## MCP Contract

| Kind | Name / URI | Visibility | Description |
| :--- | :--- | :--- | :--- |
| Resource | `ui://skill-selector/app.html` | Host | Self-contained HTML (`text/html;profile=mcp-app`) |
| Tool | `open_skill_picker` | Model + App | Opens `aux_pane` UI and returns initial skills (or readable text list for non-UI clients) |
| Tool | `app_list_skills` | App-only | Refreshes discovered skills and preferences |
| Tool | `app_get_skill_detail` | App-only | Reads bounded `SKILL.md` excerpt by scanned ID allowlist |
| Tool | `app_save_preferences` | App-only | Persists favorites (`pinDelta` or `pinnedIds`) and `defaultFilter` |
| Tool | `app_build_context` | App-only | Builds hybrid context text and updates `recentIds` |

---

## License

Released under the [MIT License](./LICENSE).
