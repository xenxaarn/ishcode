# ishcode

A tiny terminal coding agent built for **[iSH](https://ishell.app)** (Linux shell on iPhone), but it runs anywhere Node 14.18+ does.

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

You need Node 14.18 or newer (`node -v`), which includes the Node shipped with iSH's Alpine 3.14.

```sh
wget https://raw.githubusercontent.com/xenxaarn/ishcode/main/dist/ishcode.mjs
node ishcode.mjs
```

On first run it asks for your OpenRouter API key (get one at <https://openrouter.ai/keys>). Or set it via the environment:

```sh
export OPENROUTER_API_KEY=sk-or-...
```

Optional alias: `alias ishcode='node ~/ishcode.mjs'`

One-shot mode: `node ishcode.mjs "explain what this repo does"`. Pick a role with `--agent build|plan|explore`. One-shot runs keep mutating tools disabled unless you opt in with `--yes`:

```sh
node ishcode.mjs --yes "add a health check to the server"
node ishcode.mjs --model deepseek/deepseek-v4.1-flash-1214:free "review this project"
node ishcode.mjs --no-color "explain this project"
node ishcode.mjs --agent plan "design an auth flow"
node ishcode.mjs -c          # resume the last session from this directory
node ishcode.mjs --help
```

## Usage

Type a message. Use `@path/to/file` to attach a file's contents. Paste multi-line text freely (pasted lines are sent as one message). `Ctrl-C` interrupts a running turn; press it twice at an empty prompt to quit. `Tab` completes `/commands` and `@paths`.

Approval prompts accept `Enter`/`y`, `n`, `a` (allow that tool for this session; explicit rules still apply), or any other text, which denies and tells the model why.

| Command | What it does |
|---|---|
| `/model <id\|n\|part>` | Set the model by id, by number from `/models`, or by part of an id |
| `/status` | Show model, provider, permission, context, and session status |
| `/export [md|json] [path]` | Export the active conversation (default: Markdown) |
| `/retry` | Retry the last unanswered request after a network/API error |
| `/clear` | Clear the terminal screen without clearing chat history |
| `/agent [build|plan|explore]` | Choose a session role; Plan/Explore are read-only |
| `/policy [list|add|clear]` | Configure ordered `allow`, `ask`, and `deny` rules |
| `/mcp [reload]` | Inspect or reload local MCP servers |
| `/worktree <list|create|open|remove>` | Manage isolated Git worktrees |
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

`bash`, `read`, `write`, `edit` (exact-match replace), `glob`, `grep`, `webfetch`, `subagent` (Build only), plus optional configured MCP tools.

### Project instructions

If `AGENTS.md` (or `CLAUDE.md`) exists in the working directory, it is added to the system prompt.

### Agent roles and permissions

- **Build** is the default and can use the full tool set. It can delegate focused read-only research to **Plan** or **Explore** in a fresh context.
- **Plan** and **Explore** can read/search files and fetch web pages, but their tool lists contain no shell or file-writing tools. Switch with `/agent plan` or use `--agent explore` for a one-shot request.
- `/policy add <action> <allow|ask|deny> <resource>` appends an ordered rule; the last matching rule wins. Examples: `/policy add shell allow git status*` and `/policy add edit deny .env*`. `/perm` changes the default for mutating tools; explicit policy denies still apply. Each command in a chain (`;`, `&&`, `|`, newlines) is checked on its own, and allow rules do not cover redirects or `$(...)`. Rules are a guard rail, not a sandbox.

### MCP (local stdio)

ishcode can connect to locally configured stdio MCP servers without a runtime library. Create `~/.config/ishcode/mcp.json`:

```json
{
  "servers": {
    "example": {
      "command": "node",
      "args": ["/path/to/mcp-server.mjs"]
    }
  }
}
```

Then run `/mcp reload`. Configured MCP tools are added to Build mode and require approval by default. Treat server commands as trusted executables. ishcode strips credential-like environment variables from MCP child processes unless explicitly supplied under that server's `env` config. MCP resources, prompts, OAuth, and remote HTTP transport are not implemented.

### Git worktrees

`/worktree create <name>` creates a branch and worktree beside the current checkout, then opens it in a new session tab. Use `/worktree list`, `/worktree open <path>`, and `/worktree remove <path-or-branch>` to manage them. Removal is confirmed and Git refuses to remove a dirty worktree. Worktree operations require Git to be installed.

## Configuration

`~/.config/ishcode/config.json` (created with mode 0600):

```json
{
  "apiKey": "sk-or-...",
  "baseURL": "https://openrouter.ai/api/v1",
  "model": "deepseek/deepseek-v4.1-flash-1214:free",
  "effort": "",
  "permission": "ask",
  "permissionRules": [],
  "compactAt": 0.8
}
```

Low memory: `NODE_OPTIONS=--max-old-space-size=128` caps the V8 heap, and `ISHCODE_RSSMAX` (bytes) makes ishcode compact as total process memory nears that size.

The agent cannot read or edit `~/.config/ishcode`; change it yourself. `webfetch` asks before fetching unless auto mode or a rule allows it.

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

- Remote MCP transport, resources, prompts, and OAuth
- Background subagent jobs and resumable child sessions
- Language-server diagnostics
- Native Anthropic adapter

## Changelog

Release notes are maintained in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
