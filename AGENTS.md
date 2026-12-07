# AGENTS.md — Dual-AI Collaborative Project Rules

This repository follows **Dual-AI Collaborative Development Workflow V1.1 (Gemini/Antigravity × Codex/GPT)**.

## Core Rules

1. **Serial Development**: Never edit the same working tree concurrently. Work on a dedicated task branch (`dual-ai/skill-selector-v1`) and commit before handoff.
2. **Single Source of Truth**: Git history and actual source code take precedence over prose summaries.
3. **Mandatory Reads Before Action**: Always inspect `git status`, `AGENTS.md`, `docs/PLAN.md`, relevant source files, and `docs/REVIEW.md` (if present).
4. **Role Ownership**:
   - **Gemini / Antigravity**: Project scaffolding, shared types, MCP App single-file frontend (`src/app/`), plugin packaging/install scripts (`plugin/`, `scripts/`), browser verification, review finding fixes.
   - **Codex / GPT**: Core MCP Server engine (`src/server/` — 4-source skill scanner, YAML frontmatter parser, priority deduplication, atomic preferences store, context builder, MCP server tool/resource registration), security/path-traversal validation, backend unit & integration tests (`tests/server/`), independent read-only code review & fix verification.
5. **No Unapproved Architecture Changes**: If a major technical/architectural change is needed, stop and report it for human approval.
6. **Test Integrity**: Never delete tests, skip tests, or suppress errors to fake passing checks. All tests must execute real logic against real temp directories (no fake passing stubs).
7. **Antigravity MCP App Spec Compliance**:
   - UI resource URI must start with `ui://` (`ui://skill-selector/app.html`) with MIME `text/html;profile=mcp-app`.
   - `open_skill_picker` must accept `{}` (all params optional) and declare `com.google.antigravity/ui.entrypoints` with `aux_pane`.
   - App-only tools must set `_meta.ui.visibility = ["app"]`.
   - Frontend must bundle into a single self-contained HTML file with zero external CDN dependencies (default CSP blocks external scripts/styles).
8. **Git Safety**: Never run destructive Git commands (`git reset --hard`, `git push --force`, `git branch -D`) or commit real secrets/credentials.
