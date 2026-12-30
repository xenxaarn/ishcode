import './polyfill.mjs';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { cfg, persist, state, VERSION, HOME, HIST_FILE, MCP_FILE, isAnthropic, activeKey, shortModel } from './config.mjs';
import { out, cols, purple, green, amber, dim, red, bold, fmtK, panel, safeTerminal, spinStart, spinStop } from './term.mjs';
import { getModels, ctxLenFor, resolveModel } from './api.mjs';
import { completeLine } from './complete.mjs';
import { newSession, saveSession, listSessions, findRecentSession, loadSession, trimSession, exportSession } from './session.mjs';
import { runTurn, compact, shedHistory, ask } from './agent.mjs';
import { LIMITS, boundText, memPressure } from './memory.mjs';
import { run, undo, expandMentions } from './tools.mjs';
import { validatePermissionRule } from './permissions.mjs';
import { getMcpTools, mcpStatus } from './mcp.mjs';
import { createWorktree, listWorktrees, removeWorktree, isWorktree } from './worktree.mjs';

const INIT = 'Inspect this project (list the structure, read the key files) and write a concise AGENTS.md in the project root covering: what it is, how to build/test/run, layout, and conventions. Keep it under 40 lines.';

// Never keep more than MAX_TABS full transcripts resident in iSH's heap.
function addTab(session) {
  saveSession();
  while (state.tabs.length >= LIMITS.MAX_TABS) {
    let idx = state.tabs.findIndex((_, i) => i !== state.activeTab);
    if (idx < 0) break;
    state.tabs.splice(idx, 1);
    if (idx < state.activeTab) state.activeTab--;
  }
  state.tabs.push(session);
  state.activeTab = state.tabs.length - 1;
  state.session = session;
  state.lastCtx = 0;
}

function initTabs() {
  const s = newSession();
  state.tabs = [s];
  state.activeTab = 0;
  state.session = s;
}
function activateSession(session) {
  if (!['build', 'plan', 'explore'].includes(session.agent)) session.agent = 'build';
  try { if (session.cwd && fs.statSync(session.cwd).isDirectory()) process.chdir(session.cwd); } catch {}
}
function switchTab(idx) {
  if (idx < 0 || idx >= state.tabs.length) return false;
  saveSession();
  state.activeTab = idx;
  state.session = state.tabs[idx];
  activateSession(state.session);
  state.lastCtx = 0;
  return true;
}
initTabs();

async function refreshCtx() {
  const override = Number(process.env.ISHCODE_CTXMAX);
  state.ctxMax = override > 0 ? Math.min(200000, override) : await ctxLenFor(cfg.model);
}

function showPrompt() {
  const ctx = state.lastCtx ? '  ' + dim(fmtK(state.lastCtx) + (state.ctxMax ? ` (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : '')) : '';
  const tab = state.tabs.length > 1 ? ' ' + dim(`· tab ${state.activeTab + 1}/${state.tabs.length}`) : '';
  const prov = isAnthropic() ? ' ' + dim('· anthropic') : '';
  const meta = `${purple('┃')} ${purple((state.session.agent || 'build')[0].toUpperCase() + (state.session.agent || 'build').slice(1))} ${dim('· ' + shortModel())}${prov}${cfg.effort ? ' ' + dim('·') + ' ' + amber(cfg.effort) : ''}${cfg.permission === 'ask' ? ' ' + dim('· ask') : ''}${tab}${ctx}`;
  out('\n\n' + meta + '\x1b[1A\r');
  state.rl.setPrompt(purple('┃') + ' '); state.rl.prompt();
}

const HELP = [
  ['/menu', 'command palette (pick by number)'],
  ['/out [n|last]', 'expand recent tool output'],
  ['/status', 'show active model, context, session, and permission status'],
  ['/export [md|json] [path]', 'export the active conversation'],
  ['/retry', 'retry the last unanswered request'],
  ['/clear', 'clear the terminal screen without resetting chat'],
  ['/agent [build|plan|explore]', 'switch agent profile for this session'],
  ['/policy [list|add|clear]', 'manage allow/ask/deny tool rules'],
  ['/mcp [reload]', 'inspect or reload local stdio MCP servers'],
  ['/worktree <list|create|open|remove>', 'isolate work in a Git worktree'],
  ['/tabs', 'list open session tabs'],
  ['/tab <new|next|prev|n|close>', 'manage session tabs'],
  ['/provider <auto|openai|anthropic>', 'switch API provider'],
  ['/model <id|n|part>', 'set model'],
  ['/models [filter|free]', 'list available models'],
  ['/key <key>', 'set API key for active provider'],
  ['/effort low|medium|high|off', 'reasoning effort'],
  ['/perm', 'toggle auto / ask'],
  ['/compact', 'summarize old context'],
  ['/undo', 'revert last file edit'],
  ['/init', 'generate AGENTS.md'],
  ['@file', 'attach a file to your message'],
  ['/new', 'new session in current tab'],
  ['/resume [n]', 'list or load sessions'],
  ['!cmd', 'run shell cmd yourself'],
  ['/exit', 'quit'],
];

const PALETTE = [
  ['/status', 'show current run and session status'],
  ['/export md', 'export conversation as Markdown'],
  ['/retry', 'retry unanswered request'],
  ['/clear', 'clear terminal screen'],
  ['/agent', 'switch Build, Plan, or Explore mode'],
  ['/policy', 'view tool permission rules'],
  ['/mcp', 'view MCP server status'],
  ['/worktree list', 'list Git worktrees'],
  ['/out', 'expand last tool output'],
  ['/tabs', 'list session tabs'],
  ['/tab new', 'open new session tab'],
  ['/models free', 'list free models'],
  ['/compact', 'summarize old context'],
  ['/undo', 'revert last file edit'],
  ['/perm', 'toggle auto / ask'],
  ['/init', 'generate AGENTS.md'],
  ['/resume', 'list saved sessions'],
  ['/new', 'new session'],
  ['/help', 'show all commands'],
  ['/exit', 'quit'],
];

function printToolOutput(arg) {
  const list = state.toolOutputs;
  if (!list.length) { out(' ' + dim('no tool output recorded yet') + '\n'); return; }
  if (!arg) {
    list.forEach((o, i) => {
      const lines = o.text.split('\n').length;
      const name = safeTerminal(o.name), label = safeTerminal(o.label || '');
      out(` ${amber(String(i + 1).padStart(2))} ${o.ok ? green(name) : red(name)} ${dim(label.slice(0, 40))} ${dim(`· ${lines} lines`)}\n`);
    });
    return;
  }
  const idx = arg === 'last' ? 0 : parseInt(arg, 10) - 1;
  const o = list[idx];
  if (!o) { out(' ' + red('no such output') + dim(` (1-${list.length})`) + '\n'); return; }
  out(`\n ${amber(safeTerminal(o.name))} ${dim(safeTerminal(o.label || ''))}\n`);
  if (o.diff && !o.diff.isNew) {
    o.diff.del.slice(0, 400).forEach((l, i) => out(` ${red(String(o.diff.at + i).padStart(4) + ' - ' + safeTerminal(l))}\n`));
    o.diff.add.slice(0, 400).forEach((l, i) => out(` ${green(String(o.diff.at + i).padStart(4) + ' + ' + safeTerminal(l))}\n`));
  }
  safeTerminal(String(o.text || '').slice(0, 30000)).split('\n').forEach(l => out(' ' + (o.ok ? dim(l) : red(l)) + '\n'));
}

async function runPalette() {
  out('\n');
  PALETTE.forEach(([c, d], i) => out(` ${amber(String(i + 1).padStart(2))} ${green(c.padEnd(14))} ${dim(d)}\n`));
  const pick = (await ask(`\n ${amber('pick #')} ${dim('(enter to cancel)')} `)).trim();
  if (!pick) return null;
  const entry = PALETTE[parseInt(pick, 10) - 1];
  if (!entry) { out(' ' + red('invalid selection') + '\n'); return null; }
  return entry[0];
}

async function command(line, signal) {
  const [cmd, ...rest] = line.slice(1).split(/\s+/); const arg = rest.join(' ').trim();
  const say = s => out(' ' + s + '\n');
  try {
    const h = Object.prototype.hasOwnProperty.call(COMMANDS, cmd) ? COMMANDS[cmd] : null;
    if (!h) { say(red('unknown command') + dim(' (try /help or /menu)')); return; }
    await h(arg, say, signal);
  } catch (e) { spinStop(); say(red('x ' + safeTerminal(e.message))); }
}

const cmdHelp = (arg, say) => { out('\n'); HELP.forEach(([c, d]) => say(`${amber(c.padEnd(32))}${dim(d)}`)); };
const cmdOut = (arg, say) => { printToolOutput(arg); };
const cmdStatus = (arg, say) => {
  const context = state.lastCtx ? `${fmtK(state.lastCtx)} tokens${state.ctxMax ? ` / ${fmtK(state.ctxMax)} (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : ''}` : 'not measured yet';
  say(`${bold('ishcode')} ${VERSION} ${dim('· ' + safeTerminal(process.cwd()))}`);
  say(`model: ${green(safeTerminal(cfg.model))} ${dim('· provider: ' + (isAnthropic() ? 'Anthropic' : 'OpenAI-compatible'))}`);
  say(`permission: ${amber(cfg.permission)} ${dim('· API key: ' + (activeKey() ? 'configured' : 'missing'))}`);
  say(`agent: ${green(state.session.agent || 'build')} ${dim('· context: ' + context + ' · messages: ' + state.session.messages.length)}`);
  say(`session: ${safeTerminal(state.session.title || '(untitled)')} ${dim('· ' + state.session.id)}`);
};
const cmdAgent = (arg, say) => {
  const roles = ['build', 'plan', 'explore'];
  if (!arg) { say(`agent: ${green(state.session.agent || 'build')} ${dim('· available: ' + roles.join(', '))}`); return; }
  if (!roles.includes(arg.toLowerCase())) { say(red('usage: /agent build|plan|explore')); return; }
  state.session.agent = arg.toLowerCase();
  saveSession();
  say(`agent set to ${green(state.session.agent)}`);
};
const cmdPolicy = (arg, say) => {
  if (!arg || arg === 'list') {
    say(`default: ${amber(cfg.permission)} ${dim('(mutating tools and MCP calls)')}`);
    const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
    if (!rules.length) say(dim('no explicit rules; read-only tools are allowed'));
    rules.forEach((r, i) => say(`${String(i + 1).padStart(2)} ${safeTerminal(r.action)} ${safeTerminal(r.effect)} ${safeTerminal(r.resource)}`));
    return;
  }
  if (arg === 'clear') { persist('permissionRules', []); say(dim('permission rules cleared')); return; }
  const match = arg.match(/^add\s+(\S+)\s+(allow|ask|deny)\s+([\s\S]+)$/i);
  if (!match) { say(red('usage: /policy add <action> <allow|ask|deny> <resource>')); return; }
  const rule = validatePermissionRule({ action: match[1], effect: match[2].toLowerCase(), resource: match[3].trim() });
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules.slice() : [];
  rules.push(rule);
  persist('permissionRules', rules);
  say(`added ${amber(rule.action)} ${green(rule.effect)} ${safeTerminal(rule.resource)}`);
};
const cmdMcp = async (arg, say) => {
  if (arg && arg !== 'reload') { say(red('usage: /mcp [reload]')); return; }
  await getMcpTools(arg === 'reload');
  const info = mcpStatus();
  say(`config: ${safeTerminal(info.configPath)}`);
  say(`servers: ${info.servers.length ? info.servers.map(safeTerminal).join(', ') : 'none'} ${dim('· tools: ' + info.tools)}`);
  info.failures.forEach(error => say(red(safeTerminal(error))));
  if (!info.servers.length) say(dim('create the servers map in mcp.json, then run /mcp reload'));
};
const openWorktreeTab = target => {
  process.chdir(target);
  addTab(newSession());
};
const cmdWorktree = async (arg, say, signal) => {
  const [sub = 'list', ...parts] = arg.trim().split(/\s+/);
  const value = parts.join(' ').trim();
  if (sub === 'list') {
    const entries = listWorktrees();
    entries.forEach((entry, i) => say(`${amber(String(i + 1))} ${safeTerminal(entry.branch || '(detached)')} ${dim(entry.path)}`));
  } else if (sub === 'create') {
    if (!value) { say(red('usage: /worktree create <name>')); return; }
    const result = createWorktree(value);
    openWorktreeTab(result.path);
    say(`created ${green(result.branch)} ${dim('· opened new tab at ' + result.path)}`);
  } else if (sub === 'open') {
    if (!value) { say(red('usage: /worktree open <path>')); return; }
    const target = path.resolve(process.cwd(), value);
    if (!isWorktree(target)) { say(red('not a registered Git worktree')); return; }
    openWorktreeTab(target);
    say(`opened worktree ${dim(target)}`);
  } else if (sub === 'remove') {
    if (!value) { say(red('usage: /worktree remove <path-or-branch>')); return; }
    const entries = listWorktrees();
    const targetPath = path.resolve(process.cwd(), value);
    const entry = entries.find(item => path.resolve(item.path) === targetPath || item.branch === value);
    if (!entry) { say(red('worktree not found')); return; }
    if (path.resolve(process.cwd()) === path.resolve(entry.path)) { say(red('switch to another worktree before removing the active one')); return; }
    const answer = (await ask(` ${amber('remove worktree')} ${dim(entry.path)} ${dim('[y/N]')} `, signal)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') { say(dim('cancelled')); return; }
    removeWorktree(entry.path);
    say(`removed ${dim(entry.path)}`);
  } else say(red('usage: /worktree list|create <name>|open <path>|remove <path-or-branch>'));
};
const cmdExport = (arg, say) => {
  let format = 'md', destination = arg.trim();
  const match = destination.match(/^(md|json)(?:\s+|$)/i);
  if (match) { format = match[1].toLowerCase(); destination = destination.slice(match[0].length).trim(); }
  else if (/\.json$/i.test(destination)) format = 'json';
  trimSession();
  const file = exportSession(state.session, format, destination || undefined);
  say(`exported ${format} to ${safeTerminal(path.relative(process.cwd(), file) || file)}`);
};
const cmdClear = () => {
  if (process.stdout.isTTY) out('\x1b[2J\x1b[H');
  else out('\n');
};
const cmdTabs = (arg, say) => {
  state.tabs.forEach((s, i) => {
    const mark = i === state.activeTab ? purple('●') : dim('○');
    say(`${mark} ${amber(String(i + 1))} ${safeTerminal(s.title || '(untitled)')} ${dim('· ' + s.messages.length + ' msgs')}`);
  });
};
const cmdTab = async (arg, say) => {
  if (!arg || arg === 'list') { await command('/tabs'); return; }
  if (arg === 'new') {
    addTab(newSession());
    say(green(`opened tab ${state.activeTab + 1}`));
  } else if (arg === 'next') {
    switchTab((state.activeTab + 1) % state.tabs.length);
    say(`tab ${amber(String(state.activeTab + 1))}/${state.tabs.length}`);
  } else if (arg === 'prev') {
    switchTab((state.activeTab - 1 + state.tabs.length) % state.tabs.length);
    say(`tab ${amber(String(state.activeTab + 1))}/${state.tabs.length}`);
  } else if (arg === 'close') {
    saveSession();
    if (state.tabs.length <= 1) { initTabs(); state.lastCtx = 0; say(dim('reset last tab')); }
    else {
      state.tabs.splice(state.activeTab, 1);
      state.activeTab = Math.min(state.activeTab, state.tabs.length - 1);
      state.session = state.tabs[state.activeTab];
      activateSession(state.session);
      state.lastCtx = 0;
      say(`closed · now on tab ${amber(String(state.activeTab + 1))}/${state.tabs.length}`);
    }
  } else {
    const idx = parseInt(arg, 10) - 1;
    if (!switchTab(idx)) say(red('no such tab'));
    else say(`tab ${amber(String(state.activeTab + 1))}/${state.tabs.length} ${dim(safeTerminal(state.session.title || '(untitled)'))}`);
  }
};
const cmdProvider = async (arg, say) => {
  if (['auto', 'openai', 'anthropic'].includes(arg)) { persist('provider', arg); await refreshCtx(); }
  else if (arg) { say(red('usage: /provider auto|openai|anthropic')); return; }
  say(`provider: ${green(cfg.provider)} ${dim('(active: ' + (isAnthropic() ? 'anthropic' : 'openai') + ')')}`);
};
const listModels = (ids, say, context = {}) => {
  state.modelList = ids.slice(0, 15);
  state.modelList.forEach((id, i) => say(`${amber(String(i + 1).padStart(2))} ${green(safeTerminal(id))}${context[id] ? ' ' + dim(fmtK(context[id])) : ''}`));
  if (ids.length > 15) say(dim(`+${ids.length - 15} more; add a longer filter`));
  if (ids.length) say(dim('pick with /model <n>'));
};
const cmdModel = async (arg, say) => {
  if (arg) {
    let ids = [];
    try { ids = (await getModels()).map(m => m.id); } catch {} // offline or custom endpoint: take the id as typed
    const picked = resolveModel(arg, ids, state.modelList);
    if (picked.matches) {
      if (!picked.matches.length) say(red('no such number; run /models first'));
      else { say(dim('several models match:')); listModels(picked.matches, say); }
      return;
    }
    persist('model', picked.model); await refreshCtx();
  }
  say(`model: ${green(cfg.model)}${state.ctxMax ? dim(' · ctx ' + fmtK(state.ctxMax)) : ''}`);
};
const cmdModels = async (arg, say) => {
  const all = await getModels(); const f = arg.toLowerCase();
  const list = all.filter(m => (f === 'free' ? m.id.endsWith(':free') : m.id.toLowerCase().includes(f)));
  if (!list.length) say(dim('no match'));
  listModels(list.map(m => m.id), say, Object.fromEntries(list.map(m => [m.id, m.context_length])));
};
const cmdKey = (arg, say) => {
  const kName = isAnthropic() ? 'anthropicKey' : 'apiKey';
  const cur = activeKey();
  if (arg) { persist(kName, arg); say(green(`${kName} saved`)); }
  else say(cur ? dim(`${kName} set (${cur.slice(0, 8)}...)`) : red(`no ${kName}; use /key <key>`));
};
const cmdEffort = (arg, say) => {
  if (['low', 'medium', 'high'].includes(arg)) persist('effort', arg);
  else if (arg === 'off') persist('effort', '');
  else if (arg) { say(red('usage: /effort low|medium|high|off')); return; }
  say(`effort: ${cfg.effort || 'default'}`);
};
const cmdPerm = (arg, say) => { persist('permission', cfg.permission === 'auto' ? 'ask' : 'auto'); state.grants.clear(); say(`permissions: ${amber(cfg.permission)}`); };
const cmdCompact = async (arg, say, signal) => { spinStart('compacting'); const ok = await compact(signal); spinStop(); say(ok ? green('context compacted') : dim('nothing to compact')); };
const cmdUndo = (arg, say) => { const r = undo(); say(r ? green('reverted ') + r : dim('nothing to undo')); };
const cmdNew = (arg, say) => { saveSession(); state.session = newSession(); state.tabs[state.activeTab] = state.session; state.lastCtx = 0; say(dim('new session')); };
const cmdResume = (arg, say) => {
  const all = listSessions(20);
  if (!arg) { if (!all.length) say(dim('no saved sessions')); all.forEach((s, i) => say(`${amber(String(i + 1))} ${safeTerminal(boundText(s.title || '(untitled)', 80))} ${dim('· ' + s.messageCount + ' msgs · ' + safeTerminal(s.cwd))}`)); return; }
  const meta = all[parseInt(arg, 10) - 1];
  if (!meta) { say(red('no such session')); return; }
  const s = loadSession(meta.id);
  if (!s) { say(red('session could not be loaded')); return; }
  saveSession(); state.session = s; state.tabs[state.activeTab] = s; activateSession(s); state.lastCtx = 0;
  say(`resumed ${green(safeTerminal(boundText(s.title || s.id, 80)))} ${dim('(' + s.messages.length + ' messages)')}`);
};
const cmdExit = (arg, say) => { saveSession(); out('\x1b[?25h\n'); process.exit(0); };

const COMMANDS = {
  help: cmdHelp,
  out: cmdOut,
  status: cmdStatus,
  agent: cmdAgent,
  policy: cmdPolicy,
  mcp: cmdMcp,
  worktree: cmdWorktree,
  export: cmdExport,
  clear: cmdClear,
  tabs: cmdTabs,
  tab: cmdTab,
  provider: cmdProvider,
  model: cmdModel,
  models: cmdModels,
  key: cmdKey,
  effort: cmdEffort,
  perm: cmdPerm,
  compact: cmdCompact,
  undo: cmdUndo,
  new: cmdNew,
  resume: cmdResume,
  exit: cmdExit,
  quit: cmdExit,
};

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === '-h' || rawArgs[0] === '--help') { out(`ishcode ${VERSION}\nusage: ishcode [-c] [--model ID] [--agent ROLE] [--no-color]                 interactive\n       ishcode [--yes] [--model ID] [--agent ROLE] [--no-color] "prompt" one-shot\n\n-c, --continue resume the last session from this directory\n--yes         allow bash/write/edit tools in one-shot mode (default: denied)\n--model ID    use a model for this run (default: ${cfg.model})\n--agent ROLE  use build, plan, or explore for this run\n--no-color    disable ANSI colors (also supported via NO_COLOR)\n--version     print version\n\nenv: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, ISHCODE_BASE, ISHCODE_PROVIDER\n`); return; }
  if (rawArgs[0] === '--version' || rawArgs[0] === '-v') { out(`ishcode ${VERSION}\n`); return; }
  let resume = false, oneShotYes = false, promptArgs = [], parsingOptions = true, initialAgent = '';
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (parsingOptions && (a === '-c' || a === '--continue')) { resume = true; continue; }
    if (parsingOptions && a === '--yes') { oneShotYes = true; continue; }
    if (parsingOptions && a === '--agent') {
      if (!['build', 'plan', 'explore'].includes((rawArgs[i + 1] || '').toLowerCase())) { out('usage: --agent build|plan|explore\n'); process.exitCode = 2; return; }
      initialAgent = rawArgs[++i].toLowerCase(); continue;
    }
    if (parsingOptions && a === '--no-color') { process.env.NO_COLOR = '1'; continue; }
    if (parsingOptions && a === '--model') {
      if (!rawArgs[i + 1]) { out('missing value for --model\n'); process.exitCode = 2; return; }
      cfg.model = rawArgs[++i]; continue;
    }
    if (parsingOptions && a.startsWith('--')) { out(`unknown option: ${a} (try --help)\n`); process.exitCode = 2; return; }
    parsingOptions = false;
    promptArgs.push(a);
  }
  if (resume) {
    const lastMeta = findRecentSession(process.cwd());
    const last = lastMeta && loadSession(lastMeta.id);
    if (last) { state.session = last; state.tabs = [last]; activateSession(last); }
    out(last ? ` ${dim('resumed')} ${green(safeTerminal(boundText(last.title || last.id, 80)))} ${dim(`(${last.messages.length} messages)`)}\n` : ` ${dim('no saved session for this directory')}\n`);
  }
  if (initialAgent) state.session.agent = initialAgent;
  if (oneShotYes && !promptArgs.length) { out('--yes is only valid with a one-shot prompt\n'); process.exitCode = 2; return; }
  if (promptArgs.length) {
    cfg.permission = oneShotYes ? 'auto' : 'ask'; // a saved /perm auto must not apply without --yes
    if (!activeKey()) { out('no API key: set OPENROUTER_API_KEY or ANTHROPIC_API_KEY, or run ishcode once to enter it\n'); process.exit(1); }
    const prompt = boundText(promptArgs.join(' '), LIMITS.MAX_MSG_CHARS);
    state.session.messages.push({ role: 'user', content: prompt }); state.session.title = state.session.title || prompt.slice(0, 60);
    saveSession();
    try { await runTurn(new AbortController().signal); } catch (e) { spinStop(); out(`\n ${red('x ' + safeTerminal(e.message))}\n`); process.exitCode = 1; }
    saveSession(); return;
  }
  let hist = [];
  try {
    const st = fs.statSync(HIST_FILE);
    const len = Math.min(st.size, LIMITS.MAX_HIST_FILE);
    const b = Buffer.alloc(len);
    const fd = fs.openSync(HIST_FILE, 'r');
    try { fs.readSync(fd, b, 0, len, st.size - len); } finally { fs.closeSync(fd); }
    hist = b.toString('utf8').split('\n').filter(l => l && l.length <= 1000).slice(-200).reverse();
  } catch {}
  state.rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY, historySize: 200, history: hist, completer: line => completeLine(line, Object.keys(COMMANDS)) });
  const rl = state.rl;
  out(`\n ${purple(bold('ishcode'))} ${dim(VERSION + ' · ' + cfg.model + ' · ' + process.cwd().replace(HOME, '~'))}\n ${dim('/menu palette · /help commands · ctrl+c to interrupt')}\n`);
  if (!activeKey()) {
    const label = isAnthropic() ? 'Anthropic' : 'OpenRouter';
    const hint = isAnthropic() ? 'console.anthropic.com' : 'openrouter.ai/keys';
    out(`\n ${amber(`Paste your ${label} API key`)} ${dim(`(${hint})`)}\n`);
    const k = (await ask(' key: ')).trim();
    if (k) persist(isAnthropic() ? 'anthropicKey' : 'apiKey', k);
  }
  refreshCtx().catch(() => {});
  let busy = false, ac = null, armed = false;
  rl.on('SIGINT', () => {
    if (busy) { ac.abort(); return; }
    if (rl.line) { rl.write(null, { ctrl: true, name: 'u' }); return; }
    if (armed) { saveSession(); out('\x1b[?25h\n'); process.exit(0); }
    armed = true; setTimeout(() => (armed = false), 2000); out(`\n\n ${dim('press ctrl+c again to exit')}\n`); showPrompt();
  });
  rl.on('close', () => { saveSession(); out('\x1b[?25h\n'); process.exit(0); });
  let pend = [], timer = null;
  const recordHistory = line => {
    if (line.length > 1000) return;
    try {
      fs.mkdirSync(path.dirname(HIST_FILE), { recursive: true });
      fs.appendFileSync(HIST_FILE, line.replace(/\n/g, ' ') + '\n', { mode: 0o600 });
      const st = fs.statSync(HIST_FILE);
      if (st.size > LIMITS.MAX_HIST_FILE) {
        const keep = fs.readFileSync(HIST_FILE, 'utf8').split('\n').filter(Boolean).slice(-150);
        fs.writeFileSync(HIST_FILE, keep.join('\n') + '\n', { mode: 0o600 });
      }
    } catch {}
  };
  // Shed history if the process drifts toward the heap ceiling while idle.
  const watchdog = setInterval(() => {
    if (memPressure() === 'critical') { shedHistory(LIMITS.MAX_HISTORY_CHARS / 3); state.toolOutputs.length = Math.min(state.toolOutputs.length, 5); }
  }, 30000);
  if (watchdog.unref) watchdog.unref();
  rl.on('line', raw => { if (busy) return; pend.push(boundText(raw, LIMITS.MAX_MSG_CHARS)); if (pend.length > 20) pend.shift(); clearTimeout(timer); timer = setTimeout(flush, 40); });
  async function flush() {
    const lines = pend; pend = []; if (!lines.length) return;
    if (process.stdin.isTTY && process.stdout.isTTY) { let rows = 0; lines.forEach((l, i) => { rows += Math.max(1, Math.ceil(((i ? 0 : 2) + l.length) / cols())); }); out(`\x1b[${rows}A\r\x1b[J`); }
    let line = lines.join('\n').trim();
    if (!line) { showPrompt(); return; }
    if (line === '/' || line === '/menu') {
      const picked = await runPalette();
      if (!picked) { showPrompt(); return; }
      line = picked;
    }
    if (!/^\/key(\s|$)/.test(line)) recordHistory(line);
    let send = line;
    if (line === '/init') send = INIT;
    else if (line === '/retry') {
      const last = state.session.messages[state.session.messages.length - 1];
      if (!last || last.role !== 'user') { out(` ${dim('nothing unanswered to retry')}\n`); showPrompt(); return; }
      if (!activeKey()) { out(` ${red('no API key')} ${dim('use /key <key>')}\n`); showPrompt(); return; }
      panel('retry last unanswered request');
      busy = true; ac = new AbortController();
      try { await runTurn(ac.signal); }
      catch (e) { spinStop(); out(e.message === 'aborted' ? `\n ${dim('interrupted')}\n` : `\n ${red('x ' + safeTerminal(e.message))}\n`); }
      busy = false; saveSession(); showPrompt(); return;
    }
    else if (line[0] === '/') {
      busy = true; ac = new AbortController();
      await command(line, ac.signal);
      busy = false; showPrompt(); return;
    }
    else if (line[0] === '!') {
      panel(line); busy = true; ac = new AbortController();
      spinStart('running'); const r = await run('sh', ['-c', line.slice(1)], ac.signal, 60); spinStop();
      safeTerminal(r.text).split('\n').forEach(l => out(' ' + dim(l) + '\n'));
      if (r.code) out(` ${red('exit ' + r.code)}\n`);
      busy = false; showPrompt(); return;
    }
    if (!activeKey()) { out(` ${red('no API key')} ${dim('use /key <key>')}\n`); showPrompt(); return; }
    panel(boundText(line, LIMITS.MAX_TERMINAL_TEXT));
    const m = expandMentions(send); m.attached.forEach(x => out(` ${dim('+ ' + x)}\n`));
    busy = true; ac = new AbortController();
    state.session.messages.push({ role: 'user', content: m.text }); if (!state.session.title) state.session.title = line.slice(0, 60);
    saveSession();
    try { await runTurn(ac.signal); }
    catch (e) { spinStop(); out(e.message === 'aborted' ? `\n ${dim('interrupted')}\n` : `\n ${red('x ' + safeTerminal(e.message))}\n`); }
    busy = false; saveSession(); showPrompt();
  }
  showPrompt();
}

// Don't take down the whole CLI for an unexpected async error or transient
// allocation failure; report it and let the user continue or /resume.
process.on('unhandledRejection', err => {
  try { spinStop(); out(`\n ${red('x ' + safeTerminal(String(err && err.message || err)).slice(0, 300))}\n`); } catch {}
});
process.on('uncaughtException', err => {
  try { spinStop(); out(`\n ${red('x ' + safeTerminal(String(err && err.message || err)).slice(0, 300))}\n`); } catch {}
});
main();
