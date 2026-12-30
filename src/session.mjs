import fs from 'node:fs';
import path from 'node:path';
import { HOME, SESS_DIR, state } from './config.mjs';
import { LIMITS, approxChars, boundText } from './memory.mjs';

export function newSession() { return { id: Date.now().toString(36), cwd: process.cwd(), title: '', agent: 'build', messages: [], messageCount: 0 }; }

// APIs reject a tool call without a matching result. An interrupted or failed
// turn leaves exactly that behind, which would break every later request.
export function repairHistory(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'tool') continue; // results are re-attached below; strays are dropped
    if (!m.tool_calls) { out.push(m); continue; }
    const results = new Map();
    for (let j = i + 1; j < messages.length && messages[j].role === 'tool'; j++) results.set(messages[j].tool_call_id, messages[j]);
    const calls = m.tool_calls.slice(0, LIMITS.MAX_TOOL_CALLS).map(c => (parseToolArgs(c.function && c.function.arguments) ? c : { ...c, function: { ...c.function, arguments: '{}' } }));
    out.push(calls.length === m.tool_calls.length && calls.every((c, k) => c === m.tool_calls[k]) ? m : { ...m, tool_calls: calls });
    for (const c of calls) out.push(results.get(c.id) || { role: 'tool', tool_call_id: c.id, content: 'interrupted: no result' });
  }
  return out;
}

// Tool arguments must be a JSON object; anything else returns null.
export function parseToolArgs(raw) {
  try {
    const a = JSON.parse(raw || '{}');
    return a && typeof a === 'object' && !Array.isArray(a) ? a : null;
  } catch { return null; }
}

function msgChars(m) {
  let n = (m.role || '').length + approxChars(m.content);
  if (m.tool_calls) for (const c of m.tool_calls) n += (c.id || '').length + approxChars(c.function && c.function.arguments);
  return n;
}

function boundMessage(m) {
  const max = m.role === 'tool' ? LIMITS.MAX_MSG_CHARS : LIMITS.MAX_MSG_CHARS * 3;
  let out = m;
  if (typeof m.content === 'string' && m.content.length > max) out = { ...out, content: boundText(m.content, max) };
  if (m.tool_calls) {
    const calls = m.tool_calls.slice(0, LIMITS.MAX_TOOL_CALLS).map(c => {
      const args = c.function && c.function.arguments;
      if (typeof args === 'string' && args.length > LIMITS.MAX_TOOL_ARGS) return { ...c, function: { ...c.function, arguments: '{}' } };
      return c;
    });
    out = { ...out, tool_calls: calls };
  }
  return out;
}

// Guaranteed memory ceiling: even if auto-compaction is unavailable (network
// down, unknown context size, usage absent), history can never grow without bound.
// Drops whole assistant+tool-results groups from the front so the API contract
// (every tool_call has a tool result) stays intact.
export function trimHistory(messages, { maxMsgs = LIMITS.MAX_HISTORY_MSGS, maxChars = LIMITS.MAX_HISTORY_CHARS } = {}) {
  if (!Array.isArray(messages) || !messages.length) return messages || [];
  const bounded = messages.map(boundMessage);
  const groups = [];
  for (const m of bounded) {
    if (m.role === 'tool' && groups.length) groups[groups.length - 1].push(m);
    else groups.push([m]);
  }
  const size = g => g.reduce((n, m) => n + msgChars(m), 0);
  let total = groups.reduce((n, g) => n + size(g), 0);
  let count = bounded.length;
  let keepFrom = 0;
  while (keepFrom < groups.length - 1 && (count > maxMsgs || total > maxChars)) {
    total -= size(groups[keepFrom]);
    count -= groups[keepFrom].length;
    keepFrom++;
  }
  let kept = groups.slice(keepFrom).reduce((a, g) => a.concat(g), []);
  // One giant final group: shorten its oldest tool results instead of dropping the current request.
  for (let i = 0; i < kept.length && total > maxChars; i++) {
    const m = kept[i];
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 1000) {
      total -= m.content.length;
      const shorter = boundText(m.content, 1000);
      kept[i] = { ...m, content: shorter };
      total += shorter.length;
    }
  }
  while (kept.length && kept[0].role === 'tool') kept.shift();
  if (!kept.some(m => m.role === 'user')) kept.unshift({ role: 'user', content: '[Earlier conversation trimmed to fit device memory]' });
  return kept;
}

export function trimSession() {
  const s = state.session;
  if (!s || !Array.isArray(s.messages)) return;
  const trimmed = trimHistory(s.messages);
  if (trimmed.length !== s.messages.length || trimmed.some((m, i) => m !== s.messages[i])) s.messages = trimmed;
  s.messageCount = s.messages.length;
}

function atomicPrivateWrite(dest, content) {
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, dest);
    try { fs.chmodSync(dest, 0o600); } catch {}
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

export function saveSession(s = state.session) {
  if (!s || !Array.isArray(s.messages) || !s.messages.length) return;
  s.messages = trimHistory(s.messages);
  s.messageCount = s.messages.length;
  try {
    fs.mkdirSync(SESS_DIR, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(SESS_DIR, 0o700); } catch {}
    atomicPrivateWrite(path.join(SESS_DIR, s.id + '.json'), JSON.stringify(s));
  } catch {}
}

// Read only the JSON header + a rolling count of "role": keys. Loading every
// saved session in full on `-c` or `/resume` was a classic iSH OOM trigger.
function readSessionMeta(file) {
  const full = path.join(SESS_DIR, file);
  const st = fs.statSync(full);
  const headBuf = Buffer.alloc(8192);
  const fd = fs.openSync(full, 'r');
  let head = '';
  try { head = headBuf.toString('utf8', 0, fs.readSync(fd, headBuf, 0, headBuf.length, 0)); }
  finally { fs.closeSync(fd); }
  const field = key => {
    const m = head.match(new RegExp('"' + key + '":"((?:[^"\\\\]|\\\\.)*)"'));
    if (!m) return '';
    try { return JSON.parse('"' + m[1] + '"'); } catch { return ''; }
  };
  const needle = '"role":';
  let count = 0, pos = 0, carry = '';
  const chunk = Buffer.alloc(65536);
  const fd2 = fs.openSync(full, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd2, chunk, 0, chunk.length, pos)) > 0) {
      pos += n;
      const s = carry + chunk.toString('utf8', 0, n);
      let at = 0;
      while ((at = s.indexOf(needle, at)) >= 0) { count++; at += needle.length; }
      carry = s.slice(-(needle.length - 1));
    }
  } finally { fs.closeSync(fd2); }
  return {
    id: field('id') || file.replace(/\.json$/, ''),
    cwd: field('cwd'), title: field('title'), agent: field('agent'),
    messageCount: count, mtimeMs: st.mtimeMs, file,
  };
}

export function listSessions(limit = 10) {
  try {
    return fs.readdirSync(SESS_DIR).filter(f => f.endsWith('.json')).map(f => {
      try { return readSessionMeta(f); } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
  } catch { return []; }
}

// Find the newest session for a directory by stat first, so we don't read every
// session file on startup (`-c` used to parse up to 100 full transcripts).
export function findRecentSession(cwd) {
  try {
    const files = fs.readdirSync(SESS_DIR).filter(f => f.endsWith('.json'))
      .map(f => ({ f, mtimeMs: fs.statSync(path.join(SESS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const { f } of files.slice(0, 60)) {
      try {
        const meta = readSessionMeta(f);
        if (meta.cwd === cwd) return meta;
      } catch {}
    }
  } catch {}
  return null;
}

export function loadSession(id) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(SESS_DIR, String(id) + '.json'), 'utf8'));
    if (!s || !Array.isArray(s.messages)) return null;
    s.messages = trimHistory(s.messages);
    s.messageCount = s.messages.length;
    return s;
  } catch { return null; }
}

function messageText(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

export function renderSession(session, format = 'md') {
  if (!session || !Array.isArray(session.messages)) throw new Error('invalid session');
  if (format === 'json') {
    return JSON.stringify({ exportVersion: 1, exportedAt: new Date().toISOString(), session }, null, 2) + '\n';
  }
  if (format !== 'md') throw new Error('format must be md or json');
  const title = session.title || 'ishcode session';
  const rows = [`# ${title}`, '', `- Working directory: ${session.cwd || ''}`, `- Session ID: ${session.id || ''}`, ''];
  for (const m of session.messages) {
    if (!m || !m.role) continue;
    const role = m.role === 'tool' ? `Tool result${m.tool_call_id ? ` · ${m.tool_call_id}` : ''}` : m.role[0].toUpperCase() + m.role.slice(1);
    rows.push(`## ${role}`, '', messageText(m.content));
    for (const call of m.tool_calls || []) {
      const fn = call.function || {};
      rows.push('', `### Tool call: ${fn.name || 'unknown'}`, '', '```json', fn.arguments || '{}', '```');
    }
    rows.push('');
  }
  return rows.join('\n').trimEnd() + '\n';
}

export function exportSession(session, format = 'md', destination) {
  if (!['md', 'json'].includes(format)) throw new Error('format must be md or json');
  const dest = path.resolve(process.cwd(), String(destination || `ishcode-session.${format}`).replace(/^~(?=$|\/)/, HOME));
  atomicPrivateWrite(dest, renderSession(session, format));
  return dest;
}
