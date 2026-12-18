import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { cfg, persist, state, VERSION, HOME, HIST_FILE } from './config.mjs';
import { out, cols, purple, green, amber, dim, red, bold, fmtK, panel, spinStart, spinStop } from './term.mjs';
import { getModels, ctxLenFor } from './api.mjs';
import { newSession, saveSession, listSessions } from './session.mjs';
import { runTurn, compact, ask } from './agent.mjs';
import { run, undo, expandMentions } from './tools.mjs';

const INIT = 'Inspect this project (list the structure, read the key files) and write a concise AGENTS.md in the project root covering: what it is, how to build/test/run, layout, and conventions. Keep it under 40 lines.';

state.session = newSession();
const shortModel = () => cfg.model.split('/').pop();
async function refreshCtx() { state.ctxMax = Number(process.env.ISHCODE_CTXMAX) || await ctxLenFor(cfg.model); }

function showPrompt() {
  const ctx = state.lastCtx ? '  ' + dim(fmtK(state.lastCtx) + (state.ctxMax ? ` (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : '')) : '';
  const meta = `${purple('┃')} ${purple('Build')} ${dim('· ' + shortModel())}${cfg.effort ? ' ' + dim('·') + ' ' + amber(cfg.effort) : ''}${cfg.permission === 'ask' ? ' ' + dim('· ask') : ''}${ctx}`;
  out('\n\n' + meta + '\x1b[1A\r');
  state.rl.setPrompt(purple('┃') + ' '); state.rl.prompt();
}

const HELP = [
  ['/model <id>', 'set model'], ['/models [filter|free]', 'list OpenRouter models'], ['/key <key>', 'set API key'],
  ['/effort low|medium|high|off', 'reasoning effort'], ['/perm', 'toggle auto / ask'], ['/compact', 'summarize old context'],
  ['/undo', 'revert last file edit'], ['/init', 'generate AGENTS.md'], ['@file', 'attach a file to your message'], ['/new', 'new session'], ['/resume [n]', 'list or load sessions'], ['!cmd', 'run shell cmd yourself'], ['/exit', 'quit'],
];

async function command(line) {
  const [cmd, ...rest] = line.slice(1).split(/\s+/); const arg = rest.join(' ').trim();
  const say = s => out(' ' + s + '\n');
  try {
    switch (cmd) {
      case 'help': out('\n'); HELP.forEach(([c, d]) => say(`${amber(c.padEnd(26))}${dim(d)}`)); break;
      case 'model': if (arg) { persist('model', arg); await refreshCtx(); } say(`model: ${green(cfg.model)}${state.ctxMax ? dim(' · ctx ' + fmtK(state.ctxMax)) : ''}`); break;
      case 'models': {
        const all = await getModels(); const f = arg.toLowerCase();
        const list = all.filter(m => (f === 'free' ? m.id.endsWith(':free') : m.id.toLowerCase().includes(f))).slice(0, 15);
        if (!list.length) say(dim('no match')); list.forEach(m => say(`${green(m.id)} ${dim(fmtK(m.context_length || 0))}`));
        break;
      }
      case 'key': if (arg) { persist('apiKey', arg); say(green('key saved')); } else say(cfg.apiKey ? dim('key set (' + cfg.apiKey.slice(0, 8) + '...)') : red('no key; use /key <key>')); break;
      case 'effort':
        if (['low', 'medium', 'high'].includes(arg)) persist('effort', arg);
        else if (arg === 'off') persist('effort', '');
        else if (arg) { say(red('usage: /effort low|medium|high|off')); break; }
        say(`effort: ${cfg.effort || 'default'}`);
        break;
      case 'perm': persist('permission', cfg.permission === 'auto' ? 'ask' : 'auto'); say(`permissions: ${amber(cfg.permission)}`); break;
      case 'compact': { spinStart('compacting'); const ok = await compact(new AbortController().signal); spinStop(); say(ok ? green('context compacted') : dim('nothing to compact')); break; }
      case 'undo': { const r = undo(); say(r ? green('reverted ') + r : dim('nothing to undo')); break; }
      case 'new': case 'clear': saveSession(); state.session = newSession(); state.lastCtx = 0; say(dim('new session')); break;
      case 'resume': {
        const all = listSessions();
        if (!arg) { if (!all.length) say(dim('no saved sessions')); all.forEach((s, i) => say(`${amber(String(i + 1))} ${s.title || '(untitled)'} ${dim('· ' + s.messages.length + ' msgs · ' + s.cwd)}`)); break; }
        const s = all[parseInt(arg, 10) - 1];
        if (!s) { say(red('no such session')); break; }
        saveSession(); state.session = s; state.lastCtx = 0; say(`resumed ${green(s.title || s.id)} ${dim('(' + s.messages.length + ' messages)')}`); break;
      }
      case 'exit': case 'quit': saveSession(); out('\x1b[?25h\n'); process.exit(0); break;
      default: say(red('unknown command') + dim(' (try /help)'));
    }
  } catch (e) { spinStop(); say(red('x ' + e.message)); }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '-h' || args[0] === '--help') { out(`ishcode ${VERSION}\nusage: ishcode            interactive\n       ishcode "prompt"   one-shot\nenv: OPENROUTER_API_KEY, ISHCODE_BASE\n`); return; }
  if (args.length) {
    if (!cfg.apiKey) { out('no API key: set OPENROUTER_API_KEY or run ishcode once to enter it\n'); process.exit(1); }
    state.session.messages.push({ role: 'user', content: args.join(' ') }); state.session.title = args.join(' ').slice(0, 60);
    try { await runTurn(new AbortController().signal); } catch (e) { spinStop(); out(`\n ${red('x ' + e.message)}\n`); process.exitCode = 1; }
    saveSession(); return;
  }
  let hist = []; try { hist = fs.readFileSync(HIST_FILE, 'utf8').split('\n').filter(Boolean).slice(-200).reverse(); } catch {}
  state.rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY, historySize: 200, history: hist });
  const rl = state.rl;
  out(`\n ${purple(bold('ishcode'))} ${dim(VERSION + ' · ' + cfg.model + ' · ' + process.cwd().replace(HOME, '~'))}\n ${dim('/help for commands · ctrl+c to interrupt')}\n`);
  if (!cfg.apiKey) {
    out(`\n ${amber('Paste your OpenRouter API key')} ${dim('(openrouter.ai/keys)')}\n`);
    const k = (await ask(' key: ')).trim();
    if (k) persist('apiKey', k);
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
    const line = lines.join('\n').trim();
    if (!line) { showPrompt(); return; }
    if (!/^\/key(\s|$)/.test(line)) {
      try { fs.mkdirSync(path.dirname(HIST_FILE), { recursive: true }); fs.appendFileSync(HIST_FILE, line.replace(/\n/g, ' ') + '\n', { mode: 0o600 }); } catch {}
    }
    let send = line;
    if (line === '/init') send = INIT;
    else if (line[0] === '/') { await command(line); showPrompt(); return; }
    else if (line[0] === '!') {
      panel(line); busy = true; ac = new AbortController();
      spinStart('running'); const r = await run('sh', ['-c', line.slice(1)], ac.signal, 60); spinStop();
      r.text.split('\n').forEach(l => out(' ' + dim(l) + '\n')); busy = false; showPrompt(); return;
    }
    if (!cfg.apiKey) { out(` ${red('no API key')} ${dim('use /key <key>')}\n`); showPrompt(); return; }
    panel(line);
    const m = expandMentions(send); m.attached.forEach(x => out(` ${dim('+ ' + x)}\n`));
    busy = true; ac = new AbortController();
    state.session.messages.push({ role: 'user', content: m.text }); if (!state.session.title) state.session.title = line.slice(0, 60);
    try { await runTurn(ac.signal); }
    catch (e) { spinStop(); out(e.message === 'aborted' ? `\n ${dim('interrupted')}\n` : `\n ${red('x ' + e.message)}\n`); }
    busy = false; saveSession(); showPrompt();
  }
  showPrompt();
}
main();
