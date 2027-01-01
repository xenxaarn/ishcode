import fs from 'node:fs';
import { cfg, state, shortModel } from './config.mjs';
import { out, cols, purple, green, amber, dim, red, mdLine, safeTerminal, setQuiet, spinStart, spinStop } from './term.mjs';
import { chatStream } from './api.mjs';
import { cap, execTool, toolLabel, toolsForAgent } from './tools.mjs';
import { toolPermission } from './permissions.mjs';
import { callMcpTool, getMcpTools, isMcpTool } from './mcp.mjs';
import { repairHistory, parseToolArgs, saveSession, trimHistory, trimSession } from './session.mjs';
import { LIMITS, boundText, memPressure } from './memory.mjs';

export const ask = (q, signal) => new Promise((resolve, reject) => {
  if (!state.rl) { reject(new Error('interactive input unavailable')); return; }
  if (signal && signal.aborted) { reject(new Error('aborted')); return; }
  let settled = false;
  const done = (err, ans) => {
    if (settled) return;
    settled = true;
    if (signal) signal.removeEventListener('abort', onAbort);
    err ? reject(err) : resolve(ans);
  };
  const onAbort = () => done(new Error('aborted'));
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    // Node 14's readline.question ignores the options argument; passing it only
    // works on newer Node. The abort listener handles interruption everywhere.
    const opts = process.versions.node.split('.')[0] >= 17 ? { signal } : undefined;
    state.rl.question(q, opts, ans => done(null, ans));
  } catch (e) { done(e); }
});
const abortableSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) { reject(new Error('aborted')); return; }
  const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
  const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
});

function recordToolOutput(name, label, ok, text, diff) {
  const entry = {
    name, label, ok,
    text: (text || '').slice(0, 20000),
    diff: diff ? {
      isNew: !!diff.isNew, at: diff.at,
      del: (diff.del || []).slice(0, 400).map(l => String(l).slice(0, 500)),
      add: (diff.add || []).slice(0, 400).map(l => String(l).slice(0, 500)),
    } : null,
    at: Date.now(),
  };
  state.toolOutputs.unshift(entry);
  if (state.toolOutputs.length > 20) state.toolOutputs.length = 20;
  return 1; // newest is always #1
}

function readHead(file, max) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(max);
    return b.toString('utf8', 0, fs.readSync(fd, b, 0, max, 0));
  } catch { return ''; }
  finally { if (fd != null) { try { fs.closeSync(fd); } catch {} } }
}

function system() {
  const agent = state.session && state.session.agent || 'build';
  const role = agent === 'plan'
    ? 'You are in Plan mode. Inspect the project and produce a concise, actionable implementation plan. You are read-only: do not claim to make edits or run commands that modify files.'
    : agent === 'explore'
      ? 'You are in Explore mode. Search and read the project to answer the question accurately. Stay read-only and report relevant paths and findings.'
      : 'You are in Build mode. Implement the requested change, verify it, and report what changed. For independent codebase analysis, you may delegate a focused read-only task to a Plan or Explore subagent.';
  let s = `You are ishcode, a terse terminal coding agent. ${role} You run inside iSH (Alpine Linux, i686, emulated, slow, little RAM) on an iPhone, and the user types on a phone keyboard, so keep replies short and action-oriented. Use tools to inspect and change files instead of guessing. Prefer small targeted commands (busybox userland; avoid heavy builds or installs unless asked). Read a file before editing it. Never dump large outputs. Working directory: ${process.cwd()}. Date: ${new Date().toISOString().slice(0, 10)}.`;
  for (const f of ['AGENTS.md', 'CLAUDE.md']) {
    const text = readHead(f, 8000);
    if (text) { s += `\n\n# ${f}\n` + text; break; }
  }
  return s;
}

function buildMessages() {
  const m = repairHistory(trimHistory(state.session.messages));
  const sys = { role: 'system', content: system() };
  const budget = LIMITS.MAX_REQUEST_CHARS - sys.content.length;
  // Oldest-first trim of tool output (then older whole turns) so the newest
  // request always fits in one JSON body.
  let used = 0;
  for (const x of m) used += (x.role || '').length + (typeof x.content === 'string' ? x.content.length : 0) + (x.tool_calls ? x.tool_calls.reduce((n, t) => n + (t.function && t.function.arguments || '').length, 0) : 0);
  const outMsgs = [];
  for (const x of m) {
    let item = x;
    if (x.role === 'tool' && typeof x.content === 'string' && x.content.length > 1500 && used > budget) {
      const keep = Math.max(300, Math.min(1500, x.content.length - (used - budget)));
      const shorter = x.content.slice(0, keep) + '\n...[old output trimmed]';
      used -= x.content.length - shorter.length;
      item = { ...x, content: shorter };
    }
    outMsgs.push(item);
  }
  // If still over budget (many huge messages), drop whole old groups.
  while (outMsgs.length > 2 && used > budget) {
    const first = outMsgs.shift();
    used -= (first.role || '').length + (typeof first.content === 'string' ? first.content.length : 0) + (first.tool_calls ? first.tool_calls.reduce((n, t) => n + (t.function && t.function.arguments || '').length, 0) : 0);
    while (outMsgs.length && outMsgs[0].role === 'tool') {
      const t = outMsgs.shift();
      used -= (t.role || '').length + (typeof t.content === 'string' ? t.content.length : 0);
    }
  }
  if (!outMsgs.some(x => x.role === 'user')) outMsgs.unshift({ role: 'user', content: '[Earlier conversation trimmed to fit device memory]' });
  return [sys, ...outMsgs];
}

async function runSubagent(args, signal) {
  if (state.subagentDepth >= 1) return { ok: false, text: 'Subagents cannot start nested subagents' };
  if (memPressure() === 'critical') return { ok: false, text: 'Subagent unavailable: device memory is low' };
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

const REQUEST_MARK = '\n\n[Current request, verbatim]\n';

// Last-resort local shedding when compaction can't run (offline, critical RAM).
export function shedHistory(targetChars) {
  const s = state.session;
  if (!s || !Array.isArray(s.messages) || s.messages.length < 3) return false;
  const before = s.messages.length;
  s.messages = trimHistory(s.messages, { maxMsgs: Math.max(4, Math.floor(LIMITS.MAX_HISTORY_MSGS / 2)), maxChars: targetChars });
  s.messageCount = s.messages.length;
  return s.messages.length < before;
}

export async function compact(signal) {
  const m = state.session.messages;
  const users = m.map((x, i) => (x.role === 'user' ? i : -1)).filter(i => i >= 0);
  let cut = users.length >= 3 ? users[users.length - 2] : users[users.length - 1];
  // One long turn has no later user message to cut at: keep its last two tool steps instead.
  const steps = m.map((x, i) => (x.tool_calls ? i : -1)).filter(i => i > (cut || 0));
  if (steps.length > 2) cut = steps[steps.length - 2];
  if (cut == null || cut <= 0) { shedHistory(LIMITS.MAX_HISTORY_CHARS / 2); return false; }

  // Build from the tail so the transcript never holds more than 60k chars.
  let transcript = '', lines = 0;
  for (let i = cut - 1; i >= 0 && transcript.length < 60000; i--) {
    const x = m[i];
    let part = `[${x.role}] ` + (typeof x.content === 'string' ? x.content : '');
    if (x.tool_calls) part += ' tool_calls: ' + x.tool_calls.map(t => t.function.name + ' ' + t.function.arguments).join('; ');
    if (part.length > 4000) part = part.slice(0, 4000) + '...';
    if (transcript.length + part.length > 60000) part = part.slice(0, 60000 - transcript.length);
    transcript = part + '\n' + transcript;
    lines++;
  }
  let summary = '';
  try {
    await chatStream({ model: cfg.model, stream: true, messages: [
      { role: 'system', content: 'Summarize this coding-session transcript for your own future context. Keep goals, decisions, files touched, commands run, current state and open TODOs. Dense, under 400 words.' },
      { role: 'user', content: transcript }] }, signal, j => {
        if (j.error) throw new Error(j.error.message || boundText(JSON.stringify(j.error), 300));
        const d = j.choices && j.choices[0] && j.choices[0].delta;
        if (d && typeof d.content === 'string') summary += d.content;
        if (summary.length > 12000) summary = boundText(summary, 8000);
      });
  } catch (e) {
    if (e.message === 'aborted') throw e;
    // Compaction is an optimization, never a reason to crash or lose the session.
    shedHistory(LIMITS.MAX_HISTORY_CHARS / 2);
    return false;
  }
  if (!summary.trim()) return false;
  summary = boundText(summary.trim(), 8000);
  const head = { role: 'user', content: '[Summary of earlier conversation]\n' + summary };
  const tail = m.slice(cut);
  if (tail[0].role === 'user') state.session.messages = [head, { role: 'assistant', content: 'Got it. Continuing.' }, ...tail];
  else {
    const asked = m.slice(0, cut).filter(x => x.role === 'user').pop();
    if (asked) {
      const text = String(asked.content), at = text.indexOf(REQUEST_MARK);
      head.content += REQUEST_MARK + (at >= 0 ? text.slice(at + REQUEST_MARK.length) : text.slice(0, 4000));
    }
    state.session.messages = [head, ...tail];
  }
  trimSession();
  state.lastCtx = 0;
  return true;
}

// What is about to be approved, in full: the one-line label is cut to screen width.
export function approvalPreview(name, a, label) {
  const lines = (value, mark) => {
    const all = String(value == null ? '' : value).slice(0, 20000).split('\n');
    const shown = all.slice(0, 12).map(l => mark + l.slice(0, 300));
    if (all.length > 12) shown.push(`${mark}... +${all.length - 12} more lines`);
    return shown.join('\n');
  };
  let text = '';
  if (name === 'bash') text = String(a.command || '').slice(0, 10000) === label ? '' : String(a.command || '').slice(0, 10000);
  else if (name === 'write') text = lines(a.content, '+ ');
  else if (name === 'edit') text = lines(a.old_string, '- ') + '\n' + lines(a.new_string, '+ ') + (a.replace_all ? '\n(all matches)' : '');
  else if (name === 'subagent') text = String(a.task || '').slice(0, 10000);
  else if (name.startsWith('mcp_')) text = JSON.stringify(boundText(JSON.stringify(a), 10000));
  else if (toolLabel(name, a) !== label) text = toolLabel(name, a);
  return safeTerminal(cap(text, 3000));
}

// Returns a refusal result, or null when the call may run.
async function authorize(name, a, label, availableNames, agent, signal) {
  if (!availableNames.has(name)) return { ok: false, text: `Permission denied: ${name} is not available to the ${agent} agent` };
  // "Always" for webfetch covers one host, not the whole web.
  let scope = name;
  if (name === 'webfetch') { try { scope += ':' + new URL(a.url).host; } catch { scope += ':' + a.url; } }
  const grant = `${state.session.id}:${scope}`;
  // A session grant only replaces the default prompt; explicit ask/deny rules still win.
  const decision = toolPermission(name, a, state.grants.has(grant) ? 'auto' : cfg.permission);
  if (decision === 'deny') return { ok: false, text: `Permission denied by policy for ${name}` };
  if (decision !== 'ask') return null;
  if (!state.rl) return { ok: false, text: 'Permission requires interactive approval; configure an allow rule or run interactively' };
  const preview = approvalPreview(name, a, label);
  // Bypasses quiet mode: a subagent's prompt needs its context too.
  if (preview) preview.split('\n').forEach(l => process.stdout.write(`   ${l}\n`));
  const typed = (await ask(` ${amber('allow')} ${amber(name)} ${dim('[Y/n/a=always]')} `, signal)).trim();
  const ans = typed.toLowerCase();
  if (ans === 'a' || ans === 'always') state.grants.add(grant);
  else if (ans === 'n' || ans === 'no') return { ok: false, text: 'User denied permission' };
  else if (ans && ans !== 'y' && ans !== 'yes') return { ok: false, text: `User denied permission and said: ${typed}` };
  return null;
}

function showResult(name, label, r) {
  const refIdx = recordToolOutput(name, label, r.ok, r.text, r.diff);
  const lines = safeTerminal(String(r.text || '').slice(0, 30000)).split('\n').filter(l => l.trim());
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
}

export async function runTurn(signal) {
  const t0 = Date.now(); const mdSt = { fence: false };
  for (let step = 0; step < 40; step++) {
    const pressure = memPressure();
    if (pressure === 'critical' || (state.ctxMax && state.lastCtx > state.ctxMax * cfg.compactAt) || pressure === 'high') {
      spinStart('compacting');
      try { if (await compact(signal)) { spinStop(); out(` ${dim('context compacted')}\n`); } }
      catch (e) { spinStop(); if (e.message === 'aborted') throw e; }
      spinStop();
      if (memPressure() === 'critical') {
        shedHistory(LIMITS.MAX_HISTORY_CHARS / 3);
        if (memPressure() === 'critical') { out(`\n ${amber('stopped: device memory is low; try /compact or /new')}\n`); return; }
      }
    }
    let text = '', pending = '', usage = null, shown = false, cutOff = false;
    const calls = []; const t1 = Date.now();
    const agent = state.session.agent || 'build';
    const mcpTools = agent === 'build' ? await getMcpTools() : [];
    const availableTools = toolsForAgent(agent, mcpTools);
    const availableNames = new Set(availableTools.map(t => t.function.name));
    const body = { model: cfg.model, messages: buildMessages(), tools: availableTools, stream: true, usage: { include: true } };
    if (cfg.effort) body.reasoning = { effort: cfg.effort };
    const first = () => { if (!shown) { spinStop(); shown = true; out('\n'); } };
    for (let attempt = 0; ; attempt++) {
      spinStart();
      try {
        await chatStream(body, signal, j => {
          if (j.error) throw new Error(j.error.message || boundText(JSON.stringify(j.error), 300));
          if (j.usage) usage = j.usage;
          const choice = j.choices && j.choices[0];
          if (choice && choice.finish_reason === 'length') cutOff = true;
          const d = choice && choice.delta; if (!d) return;
          if (typeof d.content === 'string' && d.content) {
            first();
            if (text.length < LIMITS.MAX_STREAM_TEXT) {
              const room = LIMITS.MAX_STREAM_TEXT - text.length;
              text += d.content.length > room ? d.content.slice(0, room) + '\n...[reply truncated]' : d.content;
            }
            pending += d.content;
            if (pending.length > 16000) pending = pending.slice(-8000);
            let i; while ((i = pending.indexOf('\n')) >= 0) { out(mdLine(pending.slice(0, i), mdSt) + '\n'); pending = pending.slice(i + 1); }
          }
          for (const tc of d.tool_calls || []) {
            const k = tc.index != null ? tc.index : (tc.id ? calls.length : Math.max(0, calls.length - 1));
            if (k < 0 || k >= LIMITS.MAX_TOOL_CALLS) continue;
            const c = calls[k] || (calls[k] = { id: '', name: '', args: '' });
            if (tc.id) c.id = tc.id;
            if (tc.function && tc.function.name) c.name = (c.name + tc.function.name).slice(0, 120);
            if (tc.function && typeof tc.function.arguments === 'string') {
              if (c.args.length < LIMITS.MAX_TOOL_ARGS) c.args += tc.function.arguments.slice(0, LIMITS.MAX_TOOL_ARGS - c.args.length);
            }
          }
        });
        break;
      } catch (e) {
        spinStop();
        // Flaky mobile networks: retry as long as nothing has been printed yet.
        const transient = /^HTTP (429|5)|^timeout$|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|stream closed prematurely|empty response/.test(e.message);
        if (attempt < 2 && !shown && transient) { calls.length = 0; text = ''; pending = ''; usage = null; await abortableSleep(2000 * (attempt + 1), signal); continue; }
        throw e;
      }
    }
    spinStop();
    if (pending) out(mdLine(pending, mdSt) + '\n');
    if (usage && usage.prompt_tokens) state.lastCtx = usage.prompt_tokens;
    const real = calls.filter(Boolean).slice(0, LIMITS.MAX_TOOL_CALLS);
    if (!real.length) {
      state.session.messages.push({ role: 'assistant', content: text });
      trimSession();
      const dur = (Date.now() - t0) / 1000, sec = Math.max(0.1, (Date.now() - t1) / 1000);
      const toks = usage && usage.completion_tokens ? usage.completion_tokens : Math.round(text.length / 4);
      if (cutOff) out(`\n ${amber('reply cut off at the output limit')} ${dim('· say "continue"')}\n`);
      else if (!text.trim()) out(`\n ${amber('model returned an empty reply')}\n`);
      out(`\n ${purple(agent[0].toUpperCase() + agent.slice(1))} ${dim(`· ${shortModel()} · ${dur.toFixed(1)}s · ${Math.round(toks / sec)} tok/s`)}\n`);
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
      let r = parsed
        ? await authorize(c.name, a, label, availableNames, agent, signal)
        : { ok: false, text: 'Error: arguments were not a valid JSON object (output may have been cut off; try a smaller write)' };
      if (!r) {
        spinStart('running');
        try {
          if (c.name === 'subagent') r = await runSubagent(a, signal);
          else if (isMcpTool(c.name)) r = await callMcpTool(c.name, a, signal);
          else r = await execTool(c.name, a, signal);
        } finally { spinStop(); }
        if (!r || typeof r !== 'object') r = { ok: false, text: 'Error: tool returned no result' };
      }
      showResult(c.name, label, r);
      msgs.push({ role: 'tool', tool_call_id: id, content: boundText(r.text || '(no output)', LIMITS.MAX_MSG_CHARS) });
      trimSession();
    }
    // iOS can kill iSH at any moment; keep every finished step.
    if (!state.subagentDepth) saveSession();
    if (signal && signal.aborted) throw new Error('aborted');
  }
  out(`\n ${dim('stopped after 40 steps')}\n`);
}
