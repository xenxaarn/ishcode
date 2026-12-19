import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { cfg, persist, state, VERSION, HOME, HIST_FILE, isAnthropic, activeKey, shortModel } from './config.mjs';
import { out, cols, purple, green, amber, dim, red, bold, fmtK, panel, safeTerminal, spinStart, spinStop } from './term.mjs';
import { getModels, ctxLenFor } from './api.mjs';
import { newSession, saveSession, listSessions, exportSession } from './session.mjs';
import { runTurn, compact, ask } from './agent.mjs';
import { run, undo, expandMentions } from './tools.mjs';

const INIT = 'Inspect this project (list the structure, read the key files) and write a concise AGENTS.md in the project root covering: what it is, how to build/test/run, layout, and conventions. Keep it under 40 lines.';

function initTabs() {
  const s = newSession();
  state.tabs = [s];
  state.activeTab = 0;
  state.session = s;
}
function switchTab(idx) {
  if (idx < 0 || idx >= state.tabs.length) return false;
  saveSession();
  state.activeTab = idx;
  state.session = state.tabs[idx];
  state.lastCtx = 0;
  return true;
}
initTabs();

async function refreshCtx() { state.ctxMax = Number(process.env.ISHCODE_CTXMAX) || await ctxLenFor(cfg.model); }

function showPrompt() {
  const ctx = state.lastCtx ? '  ' + dim(fmtK(state.lastCtx) + (state.ctxMax ? ` (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : '')) : '';
  const tab = state.tabs.length > 1 ? ' ' + dim(`· tab ${state.activeTab + 1}/${state.tabs.length}`) : '';
  const prov = isAnthropic() ? ' ' + dim('· anthropic') : '';
  const meta = `${purple('┃')} ${purple('Build')} ${dim('· ' + shortModel())}${prov}${cfg.effort ? ' ' + dim('·') + ' ' + amber(cfg.effort) : ''}${cfg.permission === 'ask' ? ' ' + dim('· ask') : ''}${tab}${ctx}`;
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
  ['/tabs', 'list open session tabs'],
  ['/tab <new|next|prev|n|close>', 'manage session tabs'],
  ['/provider <auto|openai|anthropic>', 'switch API provider'],
  ['/model <id>', 'set model'],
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
    o.diff.del.forEach((l, i) => out(` ${red(String(o.diff.at + i).padStart(4) + ' - ' + safeTerminal(l))}\n`));
    o.diff.add.forEach((l, i) => out(` ${green(String(o.diff.at + i).padStart(4) + ' + ' + safeTerminal(l))}\n`));
  }
  safeTerminal(o.text).split('\n').forEach(l => out(' ' + (o.ok ? dim(l) : red(l)) + '\n'));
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

async function command(line) {
  const [cmd, ...rest] = line.slice(1).split(/\s+/); const arg = rest.join(' ').trim();
  const say = s => out(' ' + s + '\n');
  try {
    const h = Object.prototype.hasOwnProperty.call(COMMANDS, cmd) ? COMMANDS[cmd] : null;
    if (!h) { say(red('unknown command') + dim(' (try /help or /menu)')); return; }
    await h(arg, say);
  } catch (e) { spinStop(); say(red('x ' + safeTerminal(e.message))); }
}

const cmdHelp = (arg, say) => { out('\n'); HELP.forEach(([c, d]) => say(`${amber(c.padEnd(32))}${dim(d)}`)); };
const cmdOut = (arg, say) => { printToolOutput(arg); };
const cmdStatus = (arg, say) => {
  const context = state.lastCtx ? `${fmtK(state.lastCtx)} tokens${state.ctxMax ? ` / ${fmtK(state.ctxMax)} (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : ''}` : 'not measured yet';
  say(`${bold('ishcode')} ${VERSION} ${dim('· ' + safeTerminal(process.cwd()))}`);
  say(`model: ${green(safeTerminal(cfg.model))} ${dim('· provider: ' + (isAnthropic() ? 'Anthropic' : 'OpenAI-compatible'))}`);
  say(`permission: ${amber(cfg.permission)} ${dim('· API key: ' + (activeKey() ? 'configured' : 'missing'))}`);
  say(`context: ${context} ${dim('· messages: ' + state.session.messages.length)}`);
  say(`session: ${safeTerminal(state.session.title || '(untitled)')} ${dim('· ' + state.session.id)}`);
};
const cmdExport = (arg, say) => {
  let format = 'md', destination = arg.trim();
  const match = destination.match(/^(md|json)(?:\s+|$)/i);
  if (match) { format = match[1].toLowerCase(); destination = destination.slice(match[0].length).trim(); }
  else if (/\.json$/i.test(destination)) format = 'json';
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
    saveSession();
    const s = newSession();
    state.tabs.push(s);
    state.activeTab = state.tabs.length - 1;
    state.session = s;
    state.lastCtx = 0;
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
const cmdModel = async (arg, say) => { if (arg) { persist('model', arg); await refreshCtx(); } say(`model: ${green(cfg.model)}${state.ctxMax ? dim(' · ctx ' + fmtK(state.ctxMax)) : ''}`); };
const cmdModels = async (arg, say) => {
  const all = await getModels(); const f = arg.toLowerCase();
  const list = all.filter(m => (f === 'free' ? m.id.endsWith(':free') : m.id.toLowerCase().includes(f))).slice(0, 15);
  if (!list.length) say(dim('no match')); list.forEach(m => say(`${green(m.id)} ${dim(fmtK(m.context_length || 0))}`));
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
const cmdPerm = (arg, say) => { persist('permission', cfg.permission === 'auto' ? 'ask' : 'auto'); say(`permissions: ${amber(cfg.permission)}`); };
const cmdCompact = async (arg, say) => { spinStart('compacting'); const ok = await compact(new AbortController().signal); spinStop(); say(ok ? green('context compacted') : dim('nothing to compact')); };
const cmdUndo = (arg, say) => { const r = undo(); say(r ? green('reverted ') + r : dim('nothing to undo')); };
const cmdNew = (arg, say) => { saveSession(); state.session = newSession(); state.tabs[state.activeTab] = state.session; state.lastCtx = 0; say(dim('new session')); };
const cmdResume = (arg, say) => {
  const all = listSessions();
  if (!arg) { if (!all.length) say(dim('no saved sessions')); all.forEach((s, i) => say(`${amber(String(i + 1))} ${safeTerminal(s.title || '(untitled)')} ${dim('· ' + s.messages.length + ' msgs · ' + safeTerminal(s.cwd))}`)); return; }
  const s = all[parseInt(arg, 10) - 1];
  if (!s) { say(red('no such session')); return; }
  saveSession(); state.session = s; state.tabs[state.activeTab] = s; state.lastCtx = 0; say(`resumed ${green(safeTerminal(s.title || s.id))} ${dim('(' + s.messages.length + ' messages)')}`);
};
const cmdExit = (arg, say) => { saveSession(); out('\x1b[?25h\n'); process.exit(0); };

const COMMANDS = {
  help: cmdHelp,
  out: cmdOut,
  status: cmdStatus,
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
  if (rawArgs[0] === '-h' || rawArgs[0] === '--help') { out(`ishcode ${VERSION}\nusage: ishcode [--model ID] [--no-color]                 interactive\n       ishcode [--yes] [--model ID] [--no-color] "prompt" one-shot\n\n--yes         allow bash/write/edit tools in one-shot mode (default: denied)\n--model ID    use a model for this run (default: ${cfg.model})\n--no-color    disable ANSI colors (also supported via NO_COLOR)\n--version     print version\n\nenv: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, ISHCODE_BASE, ISHCODE_PROVIDER\n`); return; }
  if (rawArgs[0] === '--version' || rawArgs[0] === '-v') { out(`ishcode ${VERSION}\n`); return; }
  let oneShotYes = false, promptArgs = [], parsingOptions = true;
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (parsingOptions && a === '--yes') { oneShotYes = true; continue; }
    if (parsingOptions && a === '--no-color') { process.env.NO_COLOR = '1'; continue; }
    if (parsingOptions && a === '--model') {
      if (!rawArgs[i + 1]) { out('missing value for --model\n'); process.exitCode = 2; return; }
      cfg.model = rawArgs[++i]; continue;
    }
    if (parsingOptions && a.startsWith('--')) { out(`unknown option: ${a} (try --help)\n`); process.exitCode = 2; return; }
    parsingOptions = false;
    promptArgs.push(a);
  }
  if (oneShotYes && !promptArgs.length) { out('--yes is only valid with a one-shot prompt\n'); process.exitCode = 2; return; }
  if (promptArgs.length) {
    if (oneShotYes) cfg.permission = 'auto';
    if (!activeKey()) { out('no API key: set OPENROUTER_API_KEY or ANTHROPIC_API_KEY, or run ishcode once to enter it\n'); process.exit(1); }
    state.session.messages.push({ role: 'user', content: promptArgs.join(' ') }); state.session.title = promptArgs.join(' ').slice(0, 60);
    try { await runTurn(new AbortController().signal); } catch (e) { spinStop(); out(`\n ${red('x ' + safeTerminal(e.message))}\n`); process.exitCode = 1; }
    saveSession(); return;
  }
  let hist = []; try { hist = fs.readFileSync(HIST_FILE, 'utf8').split('\n').filter(Boolean).slice(-200).reverse(); } catch {}
  state.rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY, historySize: 200, history: hist });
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
  rl.on('line', raw => { if (busy) return; pend.push(raw); clearTimeout(timer); timer = setTimeout(flush, 40); });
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
    if (!/^\/key(\s|$)/.test(line)) {
      try { fs.mkdirSync(path.dirname(HIST_FILE), { recursive: true }); fs.appendFileSync(HIST_FILE, line.replace(/\n/g, ' ') + '\n', { mode: 0o600 }); } catch {}
    }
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
    else if (line[0] === '/') { await command(line); showPrompt(); return; }
    else if (line[0] === '!') {
      panel(line); busy = true; ac = new AbortController();
      spinStart('running'); const r = await run('sh', ['-c', line.slice(1)], ac.signal, 60); spinStop();
      r.text.split('\n').forEach(l => out(' ' + dim(l) + '\n')); busy = false; showPrompt(); return;
    }
    if (!activeKey()) { out(` ${red('no API key')} ${dim('use /key <key>')}\n`); showPrompt(); return; }
    panel(line);
    const m = expandMentions(send); m.attached.forEach(x => out(` ${dim('+ ' + x)}\n`));
    busy = true; ac = new AbortController();
    state.session.messages.push({ role: 'user', content: m.text }); if (!state.session.title) state.session.title = line.slice(0, 60);
    try { await runTurn(ac.signal); }
    catch (e) { spinStop(); out(e.message === 'aborted' ? `\n ${dim('interrupted')}\n` : `\n ${red('x ' + safeTerminal(e.message))}\n`); }
    busy = false; saveSession(); showPrompt();
  }
  showPrompt();
}
main();
