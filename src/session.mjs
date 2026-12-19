import fs from 'node:fs';
import path from 'node:path';
import { HOME, SESS_DIR, state } from './config.mjs';

export function newSession() { return { id: Date.now().toString(36), cwd: process.cwd(), title: '', agent: 'build', messages: [] }; }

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

export function saveSession() {
  const s = state.session; if (!s || !s.messages.length) return;
  try {
    fs.mkdirSync(SESS_DIR, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(SESS_DIR, 0o700); } catch {}
    atomicPrivateWrite(path.join(SESS_DIR, s.id + '.json'), JSON.stringify(s));
  } catch {}
}

export function listSessions() {
  try {
    return fs.readdirSync(SESS_DIR).filter(f => f.endsWith('.json')).map(f => {
      try { return { f, t: fs.statSync(path.join(SESS_DIR, f)).mtimeMs }; } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 10).map(x => {
      try { return JSON.parse(fs.readFileSync(path.join(SESS_DIR, x.f), 'utf8')); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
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
