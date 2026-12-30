# AGENTS.md

ishcode is a tiny terminal coding agent for iSH (Linux shell on iPhone), written as a zero-dependency ESM Node.js CLI that esbuild bundles into `dist/ishcode.mjs`.

## Build / Run
- Node >=14.18 at runtime (tests need Node 18+). No runtime deps; only dev dep is esbuild.
- Build: `npm install && npm run build` (esbuild bundles `src/main.mjs` → `dist/ishcode.mjs`).
- Run: `node dist/ishcode.mjs` or download the bundle. Config via `~/.config/ishcode/config.json`; env overrides `OPENROUTER_API_KEY`, `ISHCODE_BASE`, `ISHCODE_PROVIDER`.

## Layout
- `src/main.mjs` — UI loop, commands, input handling.
- `src/agent.mjs` — turn loop, streaming, compaction, prompts.
- `src/api.mjs` — OpenAI/Anthropic-compatible streaming client, model list.
- `src/tools.mjs` — built-in tools, role-specific tool catalogs, diffs, undo.
- `src/permissions.mjs` — ordered resource-scoped allow/ask/deny rules.
- `src/mcp.mjs` — optional local stdio MCP client; `src/worktree.mjs` — Git worktree helpers.
- `src/term.mjs` — ANSI helpers, panels, markdown-lite, spinner.
- `src/session.mjs` — JSON sessions and exports; `src/config.mjs` — config/shared state; `src/memory.mjs` — shared RAM/heap limits and pressure check; `src/http.mjs` — HTTP wire helper; `src/polyfill.mjs` — AbortController shim for Node 14.
- `src/complete.mjs` — Tab completion.
- `dist/` — built bundle. `README.md` — full docs.

## Conventions
- ESM (`"type": "module"`); source files are `.mjs`; bundle output is `.mjs` with a `#!/usr/bin/env node` banner.
- Node built-ins only (`node:https`, `node:http`, `node:fs`, `node:child_process`); no `fetch`, no native modules, no TUI libs.
- Plain ANSI only; helper functions in `term.mjs`.
- Tests: `npm test` (Node's built-in test runner). Also verify via `npm run build` and a manual TUI run.
- `AGENTS.md`/`CLAUDE.md` in cwd is injected into the agent's system prompt.
