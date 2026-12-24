import fs from 'node:fs';
import { cfg, state, shortModel } from './config.mjs';
import { out, cols, purple, green, amber, dim, red, mdLine, safeTerminal, setQuiet, spinStart, spinStop } from './term.mjs';
import { chatStream } from './api.mjs';
import { execTool, toolLabel, toolsForAgent } from './tools.mjs';
import { toolPermission } from './permissions.mjs';
import { callMcpTool, getMcpTools, isMcpTool } from './mcp.mjs';
import { repairHistory, parseToolArgs } from './session.mjs';

export const ask = (q, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) { reject(new Error('aborted')); return; }
  const onAbort = () => reject(new Error('aborted'));
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  state.rl.question(q, { signal }, ans => {
    if (signal) signal.removeEventListener('abort', onAbort);
    resolve(ans);
  });
});
const abortableSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) { reject(new Error('aborted')); return; }
  const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
  const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
});

function recordToolOutput(name, label, ok, text, diff) {
  const entry = { name, label, ok, text: (text || '').slice(0, 20000), diff: diff || null, at: Date.now() };
  state.toolOutputs.unshift(entry);
  if (state.toolOutputs.length > 20) state.toolOutputs.length = 20;
  return 1; // newest is always #1
}

function system() {
  const agent = state.session && state.session.agent || 'build';
  const role = agent === 'plan'
    ? 'You are in Plan mode. Inspect the project and produce a concise, actionable implementation plan. You are read-only: do not claim to make edits or run commands that modify files.'
    : agent === 'explore'
      ? 'You are in Explore mode. Search and read the project to answer the question accurately. Stay read-only and report relevant paths and findings.'
      : 'You are in Build mode. Implement the requested change, verify it, and report what changed. For independent codebase analysis, you may delegate a focused read-only task to a Plan or Explore subagent.';
  let s = `You are ishcode, a terse terminal coding agent. ${role} You run inside iSH (Alpine Linux, i686, emulated, slow, little RAM) on an iPhone, and the user types on a phone keyboard, so keep replies short and action-oriented. Use tools to inspect and change files instead of guessing. Prefer small targeted commands (busybox userland; avoid heavy builds or installs unless asked). Read a file before editing it. Never dump large outputs. Working directory: ${process.cwd()}. Date: ${new Date().toISOString().slice(0, 10)}.`;
  for (const f of ['AGENTS.md', 'CLAUDE.md']) { try { s += `\n\n# ${f}\n` + fs.readFileSync(f, 'utf8').slice(0, 8000); break; } catch {} }
  return s;
}

function buildMessages() {
  const m = repairHistory(state.session.messages); const n = m.length;
  return m.map((x, i) => (x.role === 'tool' && i < n - 8 && typeof x.content === 'string' && x.content.length > 1500 ? { ...x, content: x.content.slice(0, 1500) + '\n...[old output trimmed]' } : x));
}

async function runSubagent(args, signal) {
  if (state.subagentDepth >= 1) return { ok: false, text: 'Subagents cannot start nested subagents' };
  const task = String(args.task || '').trim();
  if (!task) return { ok: false, text: 'Subagent task must not be empty' };
  const agent = args.agent === 'plan' ? 'plan' : 'explore';
  const parentSession = state.session, parentCtx = state.lastCtx, parentDepth = state.subagentDepth;
  const oldCwd = process.cwd();
  const child = { id: Date.now().toString(36) + '-child', cwd: parentSession.cwd || oldCwd, title: `${agent}: ${task.slice(0, 48)}`, agent, messages: [{ role: 'user', content: task.slice(0, 12000) }] };
  state.session = child;
  state.lastCtx = 0;
  state.subagentDepth = parentDepth + 1;
  try { if (child.cwd !== oldCwd) process.chdir(child.cwd); } catch {}
  setQuiet(true);
  try {
    await runTurn(signal);
    const last = child.messages[child.messages.length - 1];
    return { ok: !!last && last.role === 'assistant', text: last && last.role === 'assistant' ? String(last.content || '').slice(0, 12000) : 'Subagent returned no final response' };
  } catch (error) {
    return { ok: false, text: `Subagent failed: ${error.message}` };
  } finally {
    setQuiet(false);
    try { if (process.cwd() !== oldCwd) process.chdir(oldCwd); } catch {}
    state.session = parentSession;
    state.lastCtx = parentCtx;
    state.subagentDepth = parentDepth;
  }
}

export async function compact(signal) {
  const m = state.session.messages;
  const users = m.map((x, i) => (x.role === 'user' ? i : -1)).filter(i => i >= 0);
  const cut = users.length >= 3 ? users[users.length - 2] : users[users.length - 1];
  if (cut == null || cut <= 0) return false;
  const transcript = m.slice(0, cut).map(x => `[${x.role}] ` + (typeof x.content === 'string' ? x.content : '') + (x.tool_calls ? ' tool_calls: ' + x.tool_calls.map(t => t.function.name + ' ' + t.function.arguments).join('; ') : '')).join('\n').slice(-60000);
  let summary = '';
  await chatStream({ model: cfg.model, stream: true, messages: [
    { role: 'system', content: 'Summarize this coding-session transcript for your own future context. Keep goals, decisions, files touched, commands run, current state and open TODOs. Dense, under 400 words.' },
    { role: 'user', content: transcript }] }, signal, j => {
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      const d = j.choices && j.choices[0] && j.choices[0].delta; if (d && d.content) summary += d.content;
    });
  if (!summary.trim()) return false;
  state.session.messages = [{ role: 'user', content: '[Summary of earlier conversation]\n' + summary.trim() }, { role: 'assistant', content: 'Got it. Continuing.' }, ...m.slice(cut)];
  state.lastCtx = 0;
  return true;
}

export async function runTurn(signal) {
  const t0 = Date.now(); const mdSt = { fence: false };
  for (let step = 0; step < 40; step++) {
    if (state.ctxMax && state.lastCtx > state.ctxMax * cfg.compactAt) {
      spinStart('compacting');
      try { if (await compact(signal)) { spinStop(); out(` ${dim('context compacted')}\n`); } } catch (e) { if (e.message === 'aborted') throw e; }
      spinStop();
    }
    let text = '', pending = '', usage = null, shown = false;
    const calls = []; const t1 = Date.now();
    const agent = state.session.agent || 'build';
    const mcpTools = agent === 'build' ? await getMcpTools() : [];
    const availableTools = toolsForAgent(agent, mcpTools);
    const availableNames = new Set(availableTools.map(t => t.function.name));
    const body = { model: cfg.model, messages: [{ role: 'system', content: system() }, ...buildMessages()], tools: availableTools, stream: true, usage: { include: true } };
    if (cfg.effort) body.reasoning = { effort: cfg.effort };
    const first = () => { if (!shown) { spinStop(); shown = true; out('\n'); } };
    for (let attempt = 0; ; attempt++) {
      spinStart();
      try {
        await chatStream(body, signal, j => {
          if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
          if (j.usage) usage = j.usage;
          const d = j.choices && j.choices[0] && j.choices[0].delta; if (!d) return;
          if (d.content) {
            first(); text += d.content; pending += d.content;
            let i; while ((i = pending.indexOf('\n')) >= 0) { out(mdLine(pending.slice(0, i), mdSt) + '\n'); pending = pending.slice(i + 1); }
          }
          for (const tc of d.tool_calls || []) {
            const k = tc.index != null ? tc.index : (tc.id ? calls.length : Math.max(0, calls.length - 1));
            const c = calls[k] || (calls[k] = { id: '', name: '', args: '' });
            if (tc.id) c.id = tc.id; if (tc.function && tc.function.name) c.name += tc.function.name; if (tc.function && tc.function.arguments) c.args += tc.function.arguments;
          }
        });
        break;
      } catch (e) {
        spinStop();
        // Flaky mobile networks: retry as long as nothing has been printed yet.
        const transient = /^HTTP (429|5)|^timeout$|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|stream closed prematurely/.test(e.message);
        if (attempt < 2 && !shown && transient) { calls.length = 0; usage = null; await abortableSleep(2000 * (attempt + 1), signal); continue; }
        throw e;
      }
    }
    spinStop();
    if (pending) out(mdLine(pending, mdSt) + '\n');
    if (usage && usage.prompt_tokens) state.lastCtx = usage.prompt_tokens;
    const real = calls.filter(Boolean);
    if (!real.length) {
      state.session.messages.push({ role: 'assistant', content: text });
      const dur = (Date.now() - t0) / 1000, sec = Math.max(0.1, (Date.now() - t1) / 1000);
      const toks = usage && usage.completion_tokens ? usage.completion_tokens : Math.round(text.length / 4);
      out(`\n ${purple('Build')} ${dim(`· ${shortModel()} · ${dur.toFixed(1)}s · ${Math.round(toks / sec)} tok/s`)}\n`);
      return;
    }
    const msgs = state.session.messages;
    msgs.push({ role: 'assistant', content: text || null, tool_calls: real.map((c, i) => ({ id: c.id || 'call_' + step + '_' + i, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) });
    const ids = msgs[msgs.length - 1].tool_calls.map(t => t.id);
    for (let i = 0; i < real.length; i++) {
      const c = real[i], id = ids[i];
      if (signal && signal.aborted) { msgs.push({ role: 'tool', tool_call_id: id, content: 'aborted by user' }); continue; }
      const parsed = parseToolArgs(c.args), a = parsed || {};
      const label = safeTerminal(toolLabel(c.name, a)).replace(/\s+/g, ' ').slice(0, Math.max(10, cols() - c.name.length - 6));
      out(` ${dim('▸')} ${amber(safeTerminal(c.name))} ${dim(label)}\n`);
      let r;
      if (!parsed) r = { ok: false, text: 'Error: arguments were not a valid JSON object (output may have been cut off; try a smaller write)' };
      else if (!availableNames.has(c.name)) r = { ok: false, text: `Permission denied: ${c.name} is not available to the ${agent} agent` };
      else {
        const decision = toolPermission(c.name, a);
        if (decision === 'deny') r = { ok: false, text: `Permission denied by policy for ${c.name}` };
        else if (decision === 'ask') {
          if (!state.rl) r = { ok: false, text: 'Permission requires interactive approval; configure an allow rule or run interactively' };
          else {
            const ans = (await ask(` ${amber('allow')} ${amber(c.name)} ${dim('[Y/n]')} `, signal)).trim().toLowerCase();
            if (ans === 'n' || ans === 'no') r = { ok: false, text: 'User denied permission' };
          }
        }
      }
      if (!r) {
        spinStart('running');
        if (c.name === 'subagent') r = await runSubagent(a, signal);
        else if (isMcpTool(c.name)) r = await callMcpTool(c.name, a, signal);
        else r = await execTool(c.name, a, signal);
        spinStop();
      }
      const refIdx = recordToolOutput(c.name, label, r.ok, r.text, r.diff);
      const lines = safeTerminal(r.text).split('\n').filter(l => l.trim());
      const w = Math.max(10, cols() - 6);
      for (const l of lines.slice(0, 4)) out(`   ${r.ok ? dim(l.slice(0, w)) : red(l.slice(0, w))}\n`);
      if (lines.length > 4) out(`   ${dim(`... +${lines.length - 4} lines · /out ${refIdx}`)}\n`);
      if (r.diff) {
        const d = r.diff;
        if (d.isNew) out(`   ${green('+' + d.add.length + ' lines')}\n`);
        else {
          d.del.slice(0, 8).forEach((l, i) => out(`   ${red(String(d.at + i).padStart(4) + ' - ' + safeTerminal(l).slice(0, w - 8))}\n`));
          if (d.del.length > 8) out(`   ${dim('... +' + (d.del.length - 8) + ' removed · /out ' + refIdx)}\n`);
          d.add.slice(0, 8).forEach((l, i) => out(`   ${green(String(d.at + i).padStart(4) + ' + ' + safeTerminal(l).slice(0, w - 8))}\n`));
          if (d.add.length > 8) out(`   ${dim('... +' + (d.add.length - 8) + ' added · /out ' + refIdx)}\n`);
        }
      }
      msgs.push({ role: 'tool', tool_call_id: id, content: r.text || '(no output)' });
    }
    if (signal && signal.aborted) throw new Error('aborted');
  }
  out(`\n ${dim('stopped after 40 steps')}\n`);
}
