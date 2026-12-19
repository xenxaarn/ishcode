# ishcode

A tiny terminal coding agent built for **[iSH](https://ishell.app)** (Linux shell on iPhone), but it runs anywhere Node 18+ does.

- **One file, zero dependencies.** No `npm install` on the phone; download `ishcode.mjs` and run it.
- **Works on iSH's limits.** i686 emulation, limited syscalls, slow disk. It uses plain `node:https` (no `fetch`, no native modules, no `node:sqlite`).
- **Real agent loop.** Streaming responses, tool calls, auto-compaction, sessions.
- **Any model on [OpenRouter](https://openrouter.ai)** (or any OpenAI-compatible endpoint).
- **Clean TUI.** Purple-bar panels, collapsed tool lines, inline diffs, a status line with context usage. Plain ANSI, no TUI library.

```
┃ add a --verbose flag to cli.js
 ▸ read cli.js
 ▸ edit cli.js
   edited cli.js (1 replacement)
      12 - const opts = parse(argv);
      12 + const opts = parse(argv, { verbose: true });

 Done. Added `--verbose` and passed it through.

 Build · deepseek-v4.1-flash-1214:free · 5.5s · 95 tok/s
```

## Install

You need Node 18 or newer (`node -v`). On iSH, the default Alpine may ship an older Node. If so, use a newer Alpine chroot.

```sh
wget https://raw.githubusercontent.com/xenxaarn/ishcode/main/dist/ishcode.mjs
node ishcode.mjs
```

On first run it asks for your OpenRouter API key (get one at <https://openrouter.ai/keys>). Or set it via the environment:

```sh
export OPENROUTER_API_KEY=sk-or-...
```

Optional alias: `alias ishcode='node ~/ishcode.mjs'`

One-shot mode: `node ishcode.mjs "explain what this repo does"`. One-shot runs keep mutating tools disabled unless you opt in with `--yes`:

```sh
node ishcode.mjs --yes "add a health check to the server"
node ishcode.mjs --model deepseek/deepseek-v4.1-flash-1214:free "review this project"
node ishcode.mjs --no-color "explain this project"
node ishcode.mjs --help
```

## Usage

Type a message. Use `@path/to/file` to attach a file's contents. Paste multi-line text freely (pasted lines are sent as one message). `Ctrl-C` interrupts a running turn; press it twice at an empty prompt to quit.

| Command | What it does |
|---|---|
| `/model <id>` | Set the model (e.g. `deepseek/deepseek-v4.1-flash-1214:free`) |
| `/status` | Show model, provider, permission, context, and session status |
| `/export [md|json] [path]` | Export the active conversation (default: Markdown) |
| `/retry` | Retry the last unanswered request after a network/API error |
| `/clear` | Clear the terminal screen without clearing chat history |
| `/models [filter\|free]` | List OpenRouter models with context sizes |
| `/key <key>` | Save your API key |
| `/effort low\|medium\|high\|off` | Reasoning effort for models that support it |
| `/perm` | Toggle auto-accept / ask-before-run |
| `/compact` | Summarize older context now (also automatic at 80%) |
| `/undo` | Revert the last file write or edit |
| `/init` | Have the agent generate an `AGENTS.md` for the project |
| `/new` | Start a new session |
| `/resume [n]` | List or load recent sessions |
| `!cmd` | Run a shell command yourself (not sent to the model) |
| `/exit` | Quit |

### Tools the model can use

`bash`, `read`, `write`, `edit` (exact-match replace), `glob`, `grep`, `webfetch`.

### Project instructions

If `AGENTS.md` (or `CLAUDE.md`) exists in the working directory, it is added to the system prompt.

## Configuration

`~/.config/ishcode/config.json` (created with mode 0600):

```json
{
  "apiKey": "sk-or-...",
  "baseURL": "https://openrouter.ai/api/v1",
  "model": "deepseek/deepseek-v4.1-flash-1214:free",
  "effort": "",
  "permission": "ask",
  "compactAt": 0.8
}
```

Environment overrides: `OPENROUTER_API_KEY`, `ISHCODE_BASE` (any OpenAI-compatible base URL), and `NO_COLOR`. Sessions are stored in `~/.local/share/ishcode/sessions/` with private file permissions. Use `--no-color` to disable colors for one run.

## Security

**By default, `ishcode` asks for confirmation before running `bash`, `write`, or `edit`** (`permission: ask`). One-shot mode denies those tools by default; explicitly pass `--yes` to allow them for that run. Use `/perm` in interactive mode to switch to `auto`, and don't point it at directories you can't afford to lose. Text editing tools refuse binary files and symbolic-link targets, write files atomically, and keep a bounded `/undo` history. Your API key is stored in plain text, but the config and session files are written with owner-only permissions (0600; directories 0700).

## Development

Source is modular in `src/`; the shipped file is a bundle.

```
src/
  main.mjs      UI loop, commands, input handling
  agent.mjs     turn loop, streaming, compaction
  api.mjs       OpenAI-compatible streaming client, model list
  tools.mjs     tool implementations, diffs, undo, @mentions
  term.mjs      ANSI helpers, panels, markdown-lite, spinner
  session.mjs   JSON sessions
  config.mjs    config + shared state
```

```sh
npm install
npm test           # built-in Node test suite
npm run build     # -> dist/ishcode.mjs
```

The runtime has no dependencies; esbuild is only used to bundle.

## Roadmap

- Session tabs and a command palette
- MCP client
- Native Anthropic adapter
- Expandable tool output

## Changelog

- **0.10.0**: lightweight v0.6–v0.10 batch — `/status`, safe `/retry`, Markdown/JSON session export, screen-only `/clear`, `--no-color`/`NO_COLOR`, owner-only config/session permissions, and export/session tests.
- **0.5.0**: one-shot `--yes`/`--model`/`--version` options; safer atomic text writes, binary/symlink guards, terminal control-character filtering, bounded reads, and automated core tests; default model updated to DeepSeek V4.1 Flash 1214 (free).
- **0.3.0**: inline diffs, `/undo`, `@file` mentions, `/init`, persistent input history, multi-line paste.
- **0.2.0**: modular source + bundle, context meter, auto-compaction, `/models`, `!cmd`, `webfetch`.
- **0.1.0**: first working agent loop with the six core tools.

## License

[MIT](LICENSE)
