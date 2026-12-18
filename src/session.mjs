import fs from 'node:fs';
import path from 'node:path';
import { SESS_DIR, state } from './config.mjs';
export function newSession() { return { id: Date.now().toString(36), cwd: process.cwd(), title: '', messages: [] }; }
export function saveSession() {
  const s = state.session; if (!s || !s.messages.length) return;
  try {
    fs.mkdirSync(SESS_DIR, { recursive: true });
    const dest = path.join(SESS_DIR, s.id + '.json');
    const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(s));
      fs.renameSync(tmp, dest);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      throw e;
    }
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
