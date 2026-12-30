# Changelog

Notable changes are listed here. Versions are in descending order.

- **0.17.1**: memory/OOM hardening for iSH — hard caps on session history, tool output, streaming/SSE buffers, /models and web responses, undo snapshots, mentions, tab count, and input history; automatic context compaction now works even when the endpoint does not report a context size, with heap-pressure compaction and local history shedding as a last resort; `-c`/`/resume` read session metadata instead of parsing every transcript; bounded display rendering and async error guards prevent random crashes on low RAM.
- **0.17.0**: phone ergonomics — `-c`/`--continue` resumes the last session of the current directory; Tab completes `/commands` and `@paths`; `/model` accepts a number from `/models` or part of an id; `a` at the approval prompt allows that tool for the session.
- **0.16.0**: fixes — approval prompts show the full command or change; `grep` and symlinks no longer get around read rules; deny rules see inside `$(...)` and subshells; anything but yes at a prompt now denies; auto-compaction works inside one long turn; `/compact` can be interrupted; sessions are saved after every step; truncated reads, cut-off and empty replies are reported; runs on Node 14 without `-r polyfill.cjs`; Anthropic model list comes from the API.
- **0.15.1**: fixes — interrupted turns no longer break the session; permission rules now cover multi-line/chained commands and path aliases; one-shot without `--yes` ignores a saved auto mode; `edit` without `new_string` no longer corrupts files; `/undo` no longer reverts the wrong file after a large edit; background commands no longer hang `bash`; transient network errors are retried.
- **0.15.0**: Plan and Explore roles with read-only tool catalogs; Build can delegate focused investigations to a fresh-context, read-only subagent.
- **0.14.0**: optional local stdio MCP client with tool discovery/calls, safe child-process environment filtering, and explicit permission checks.
- **0.13.0**: Git worktree create/list/open/remove commands and session tabs bound to their working directories.
- **0.12.0**: ordered, resource-scoped allow/ask/deny permission rules for shell, file, web, subagent, and MCP tools.
- **0.11.0**: introduces the OpenCode-inspired core workflow while preserving the no-runtime-dependency CLI.
- **0.10.0**: lightweight v0.6–v0.10 batch — `/status`, safe `/retry`, Markdown/JSON session export, screen-only `/clear`, `--no-color`/`NO_COLOR`, owner-only config/session permissions, and export/session tests.
- **0.5.0**: one-shot `--yes`/`--model`/`--version` options; safer atomic text writes, binary/symlink guards, terminal control-character filtering, bounded reads, and automated core tests; default model updated to DeepSeek V4.1 Flash 1214 (free).
- **0.3.0**: inline diffs, `/undo`, `@file` mentions, `/init`, persistent input history, multi-line paste.
- **0.2.0**: modular source + bundle, context meter, auto-compaction, `/models`, `!cmd`, `webfetch`.
- **0.1.0**: first working agent loop with the six core tools.
