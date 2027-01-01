import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { cfg, HOME, VERSION } from './config.mjs';
import { toolPermission, isSecretPath } from './permissions.mjs';
import { wire } from './http.mjs';
import { LIMITS, boundText } from './memory.mjs';

const P = p => path.resolve(process.cwd(), String(p).replace(/^~(?=$|\/)/, HOME));
export const cap = (s, n = 20000) => {
  const str = String(s == null ? '' : s);
  return str.length > n ? str.slice(0, n / 2) + '\n...[truncated]...\n' + str.slice(-n / 2) : str;
};
const isBinary = buf => buf.subarray(0, 512).includes(0);
const undoStack = [];
let undoBytes = 0;
function snap(f) {
  const ex = fs.existsSync(f);
  let content = null, bytes = 0;
  if (ex) {
    // Too big to snapshot: leave a marker so /undo never reverts an older, unrelated file.
    if (fs.statSync(f).size > 1e6) { undoStack.push({ f, skipped: true }); return; }
    content = fs.readFileSync(f, 'utf8');
    bytes = Buffer.byteLength(content);
    if (bytes > 1e6) { undoStack.push({ f, skipped: true }); return; }
  }
  undoStack.push({ f, existed: ex, content, mode: ex ? fs.statSync(f).mode & 0o777 : null });
  undoBytes += bytes;
  while ((undoStack.length > LIMITS.MAX_SNAPSHOTS || undoBytes > LIMITS.MAX_SNAPSHOT_BYTES) && undoStack.length > 1) {
    const old = undoStack.shift();
    undoBytes -= old.content ? Buffer.byteLength(old.content) : 0;
  }
}
function writeAtomic(f, content, mode) {
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode: mode == null ? 0o666 : mode });
    if (mode != null) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, f);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}
export function undo() {
  const s = undoStack.pop(); if (!s) return null;
  if (s.content) undoBytes = Math.max(0, undoBytes - Buffer.byteLength(s.content));
  if (s.skipped) throw new Error(`cannot undo ${path.relative(process.cwd(), s.f) || s.f}: it was over 1 MB, no snapshot kept`);
  if (s.existed) writeAtomic(s.f, s.content, s.mode);
  else { try { fs.unlinkSync(s.f); } catch {} }
  return path.relative(process.cwd(), s.f) || s.f;
}
export function lineDiff(a, b) {
  const A = a.split('\n'), B = b.split('\n'); let i = 0;
  while (i < A.length && i < B.length && A[i] === B[i]) i++;
  let j = 0; while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
  return { del: A.slice(i, A.length - j), add: B.slice(i, B.length - j), at: i + 1 };
}
export function expandMentions(text) {
  const att = []; let extra = ''; const seen = new Set();
  let attachedChars = 0;
  const MAX_ATTACHED = 120000, MAX_FILES = 8;
  for (const m of String(text || '').matchAll(/(?:^|\s)@([\w.\/~-]+)/g)) {
    if (att.length >= MAX_FILES || attachedChars >= MAX_ATTACHED) {
      att.push(`${m[1]} (skipped: attachment limit)`);
      continue;
    }
    const p = P(m[1]); if (seen.has(p)) continue; seen.add(p);
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.size < 100000) {
        const raw = fs.readFileSync(p);
        if (isBinary(raw)) { att.push(`${m[1]} (skipped binary)`); continue; }
        const c = boundText(raw.toString('utf8'), 60000);
        att.push(`${m[1]} (${c.split('\n').length} lines)`);
        extra += `\n\n<file path="${m[1]}">\n${c}\n</file>`;
        attachedChars += c.length;
      }
    } catch {}
  }
  return { text: text + extra, attached: att };
}
const fn = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const S = d => ({ type: 'string', description: d });
const N = d => ({ type: 'number', description: d });
export const TOOLS = [
  fn('bash', 'Run a shell command (sh). Returns combined stdout/stderr.', { command: S('command'), timeout: N('seconds, default 120') }, ['command']),
  fn('read', 'Read a file with line numbers, or list a directory.', { path: S('file or dir'), offset: N('start line (1-based)'), limit: N('max lines, default 2000') }, ['path']),
  fn('write', 'Create or overwrite a file.', { path: S('file'), content: S('full content') }, ['path', 'content']),
  fn('edit', 'Replace exact text in a file. old_string must match exactly once unless replace_all.', { path: S('file'), old_string: S('text to find'), new_string: S('replacement'), replace_all: { type: 'boolean' } }, ['path', 'old_string', 'new_string']),
  fn('glob', 'Find files by glob pattern like src/**/*.js.', { pattern: S('glob'), path: S('root dir, default cwd') }, ['pattern']),
  fn('grep', 'Search file contents with an extended regex.', { pattern: S('regex'), path: S('dir or file, default .'), include: S('filename glob, e.g. *.js') }, ['pattern']),
  fn('webfetch', 'Fetch a URL and return its text (HTML stripped).', { url: S('http(s) url') }, ['url']),
  fn('subagent', 'Ask a read-only Plan or Explore agent to investigate a focused task in fresh context. The child cannot edit files or start nested agents.', { task: S('focused investigation or planning prompt'), agent: { type: 'string', enum: ['plan', 'explore'], description: 'role for the child; defaults to explore' } }, ['task']),
];

export function toolsForAgent(agent = 'build', mcpTools = []) {
  const role = ['build', 'plan', 'explore'].includes(agent) ? agent : 'build';
  if (role === 'build') return [...TOOLS.filter(t => t.function.name !== 'subagent'), TOOLS.find(t => t.function.name === 'subagent'), ...mcpTools];
  const readOnly = new Set(['read', 'glob', 'grep', 'webfetch']);
  return TOOLS.filter(t => readOnly.has(t.function.name));
}

export function run(cmd, args, signal, timeout = 120) {
  return new Promise(res => {
    if (signal && signal.aborted) { res({ ok: false, code: 130, text: '[aborted]' }); return; }
    let done = false;
    const p = spawn(cmd, args, { cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let buf = '', timedOut = false, grace = null, killedForMemory = false;
    const MAX_RUN_BUF = 600000;
    const add = d => {
      if (buf.length + d.length > MAX_RUN_BUF) {
        // Keep head and tail instead of concatenating a huge chunk first.
        const keep = MAX_RUN_BUF - d.length;
        if (keep > 0) buf = (buf.slice(0, Math.floor(keep / 2)) + d + buf.slice(-Math.ceil(keep / 2))).slice(-MAX_RUN_BUF);
        else buf = d.slice(-MAX_RUN_BUF);
        killedForMemory = true;
        kill();
        return;
      }
      buf += d;
    };
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', add); p.stderr.on('data', add);
    const kill = () => {
      try { if (process.platform !== 'win32' && p.pid) process.kill(-p.pid, 'SIGKILL'); else p.kill('SIGKILL'); }
      catch { try { p.kill('SIGKILL'); } catch {} }
    };
    const finish = r => {
      if (done) return;
      done = true;
      clearTimeout(t); clearTimeout(grace);
      if (signal) signal.removeEventListener('abort', kill);
      res(r);
    };
    const result = code => ({ ok: code === 0 && !timedOut, code, text: cap(buf) + (timedOut ? '\n[timeout]' : '') + (killedForMemory ? '\n[output limit exceeded; killed]' : '') });
    const secs = Math.min(3600, Math.max(1, Number(timeout) || 120));
    const t = setTimeout(() => { timedOut = true; kill(); }, secs * 1000);
    if (signal) signal.addEventListener('abort', kill, { once: true });
    p.on('error', e => finish({ ok: false, text: 'Error: ' + e.message }));
    p.on('close', code => finish(result(code)));
    // `server &` keeps the pipes open after the shell exits; don't wait for it.
    p.on('exit', code => {
      grace = setTimeout(() => { p.stdout.destroy(); p.stderr.destroy(); finish(result(code)); }, 500);
    });
  });
}

function globRe(g) {
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') { if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; r += '(?:.*/)?'; } else r += '.*'; } else r += '[^/]*'; }
    else if (ch === '?') r += '[^/]';
    else r += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + r + '$');
}
function walk(root, re, acc, rel = '', max = 300, depth = 0) {
  if (acc.length >= max || depth > 24) return;
  let ents; try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (acc.length >= max) return;
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(root, re, acc, r, max, depth + 1); else if (re.test(r)) acc.push(r);
  }
}
function listDir(f, max = 500) {
  if (fs.opendirSync) {
    const names = [];
    let dir;
    try { dir = fs.opendirSync(f); } catch (e) { return { names, error: e }; }
    try {
      let ent;
      while (names.length < max && (ent = dir.readSync())) names.push(ent.name + (ent.isDirectory() ? '/' : ''));
    } finally { try { dir.closeSync(); } catch {} }
    return { names, truncated: names.length >= max };
  }
  const names = fs.readdirSync(f, { withFileTypes: true }).slice(0, max).map(e => e.name + (e.isDirectory() ? '/' : ''));
  return { names, truncated: names.length >= max };
}
// Only convert the requested line range to a string; counting lines on the raw
// Buffer avoids materializing a multi-megabyte string + array of every line.
function readLines(raw, off, lim, maxChars = 30000) {
  let lineStart = 0, total = 0, text = '', emitted = 0, readEnd = false;
  for (let i = 0; i <= raw.length; i++) {
    if (i < raw.length && raw[i] !== 10) continue;
    if (i < raw.length || i > lineStart) total++;
    if (total >= off && emitted < lim && !readEnd) {
      const add = (text ? '\n' : '') + String(total).padStart(5) + '\t' + raw.toString('utf8', lineStart, i);
      if (text.length + add.length > maxChars) { readEnd = true; text += '\n...[output truncated]'; }
      else { text += add; emitted++; }
    }
    lineStart = i + 1;
  }
  return { text, total, end: off - 1 + emitted, readEnd };
}

// A model-written regex can backtrack forever; vm's timeout can interrupt it.
const matchScript = new vm.Script('out = []; for (let i = 0; i < lines.length && out.length < max; i++) if (re.test(lines[i])) out.push(i);');
function matchLines(re, lines, max, ms) {
  const box = { re, lines, max, out: [] };
  matchScript.runInNewContext(box, { timeout: ms });
  return box.out;
}

function searchFiles(files, { relFor, re, signal }) {
  let budget = 5000;
  const hits = [];
  let chars = 0;
  for (const f of files) {
    if (signal && signal.aborted) break;
    if (hits.length >= 200 || chars >= 60000) break;
    let raw; try { const fst = fs.statSync(f); if (fst.size > 2e6) continue; raw = fs.readFileSync(f); } catch { continue; }
    if (isBinary(raw)) continue;
    const lines = raw.toString('utf8').split('\n');
    const rel = relFor(f);
    let found;
    const t0 = Date.now();
    try { found = matchLines(re, lines, 200 - hits.length, Math.max(1, budget)); }
    catch { hits.push('[search timed out; use a simpler pattern or a narrower path]'); break; }
    budget -= Date.now() - t0;
    for (const i of found) {
      const hit = `${rel}:${i + 1}:${lines[i].slice(0, 500)}`;
      hits.push(hit); chars += hit.length;
      if (chars >= 60000) break;
    }
  }
  if (hits.length >= 200) hits.push('[stopped at 200 matches; narrow the pattern or path]');
  else if (chars >= 60000) hits.push('[stopped at output limit; narrow the pattern or path]');
  return hits.length ? hits.join('\n') : 'no matches';
}

function pureGrep(pattern, targetPath, include, signal) {
  if (typeof pattern !== 'string') return 'Error: pattern must be a string';
  if (pattern.length > 500) return 'Error: pattern too long (max 500 characters)';
  let re; try { re = new RegExp(pattern, 'i'); } catch (e) { return 'Error: invalid regex: ' + e.message; }
  const base = P(targetPath || '.');
  const incRe = include ? globRe(include) : null;
  const files = [];
  const st = fs.statSync(base);
  if (st.isFile()) files.push(base);
  else {
    const rels = [];
    walk(base, /.*/, rels, '', 2000);
    for (const r of rels) {
      if (incRe && !incRe.test(path.basename(r)) && !incRe.test(r)) continue;
      files.push(path.join(base, r));
    }
  }
  // Read rules apply to search too, or grep would print what `read` refuses.
  const rules = Array.isArray(cfg.permissionRules) && cfg.permissionRules.length;
  const readable = files.filter(f => rules ? toolPermission('read', { path: f }) === 'allow' : !isSecretPath(f));
  let text = searchFiles(readable, { relFor: f => st.isFile() ? (targetPath || f) : path.relative(base, f), re, signal });
  if (readable.length < files.length) text += `\n[${files.length - readable.length} file(s) skipped by read rules]`;
  if (!st.isFile() && files.length >= 2000) text += '\n[only the first 2000 files were searched]';
  return text;
}

// Read a line range from a file of any size without loading it whole.
function readRange(f, off, lim, maxChars = 30000) {
  const fd = fs.openSync(f, 'r');
  try {
    const buf = Buffer.alloc(65536);
    let pos = 0, line = 1, emitted = 0, text = '', parts = [], len = 0, n;
    const flush = () => {
      const row = String(line).padStart(5) + '\t' + Buffer.concat(parts).toString('utf8');
      if (text.length + row.length >= maxChars) return false;
      text += (text ? '\n' : '') + row; emitted++; parts = []; len = 0;
      return true;
    };
    const keep = (a, b) => {
      if (line < off || len >= maxChars) return;
      const piece = Buffer.from(buf.slice(a, Math.min(b, a + maxChars - len)));
      parts.push(piece); len += piece.length;
    };
    let full = false;
    while (!full && emitted < lim && (n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) {
      if (pos === 0 && isBinary(buf.subarray(0, n))) return null;
      pos += n;
      let start = 0;
      for (let i = 0; i < n && emitted < lim; i++) {
        if (buf[i] !== 10) continue;
        keep(start, i); start = i + 1;
        if (line >= off && !flush()) { full = true; break; }
        line++;
      }
      if (!full && emitted < lim) keep(start, n);
    }
    if (!full && emitted < lim && len) flush();
    return { text, end: off - 1 + emitted };
  } finally { fs.closeSync(fd); }
}

function fetchText(url, depth = 0, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('aborted')); return; }
    let u; try { u = new URL(url); } catch (e) { reject(e); return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { reject(new Error('unsupported protocol: ' + u.protocol)); return; }
    const req = libGet(u);
    const { finish, cleanup } = wire(req, {
      signal,
      timeoutMs: 20000,
      maxMs: 60000,
      settle: (err, val) => (err ? reject(err) : resolve(val)),
    });
    req.on('error', err => finish(err));
    req.on('response', res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 4) {
        res.resume();
        cleanup();
        const next = new URL(res.headers.location, u);
        // Approval covers one host; another host needs its own request.
        if (next.hostname !== u.hostname) { resolve({ status: res.statusCode, body: `Redirects to another host: ${next.href}` }); return; }
        resolve(fetchText(next.href, depth + 1, signal));
        return;
      }
      let b = '', truncated = false; res.setEncoding('utf8');
      const limit = LIMITS.MAX_WEB_BODY;
      res.on('data', d => {
        if (b.length + d.length > limit) {
          b += d.slice(0, Math.max(0, limit - b.length));
          truncated = true;
          res.destroy();
          finish(null, { status: res.statusCode, body: b });
          return;
        }
        b += d;
      });
      res.on('end', () => finish(null, { status: res.statusCode, body: b, truncated }));
      res.on('error', err => finish(err));
    });
  });
}
function libGet(u) {
  const lib = u.protocol === 'http:' ? http : https;
  return lib.get(u, { headers: { 'User-Agent': `ishcode/${VERSION}`, Accept: 'text/html,text/plain,*/*' } });
}
const htmlText = b => /<html|<body|<!doctype/i.test(b)
  ? b.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
  : b;

export async function execTool(name, a, signal) {
  try {
    switch (name) {
      case 'bash': { const r = await run('sh', ['-c', a.command], signal, a.timeout || 120); return { ok: r.ok, text: r.text + (r.code ? `\n[exit ${r.code}]` : '') }; }
      case 'read': {
        const f = P(a.path);
        const st = fs.statSync(f);
        if (st.isDirectory()) {
          const d = listDir(f);
          return { ok: true, text: cap(d.names.join('\n'), 30000) + (d.truncated ? '\n[only the first 500 entries were listed]' : '') };
        }
        const off = Math.max(1, Math.floor(Number(a.offset) || 1));
        const lim = Math.min(5000, Math.max(1, Math.floor(Number(a.limit) || 2000)));
        if (st.size > 2e6) {
          const big = readRange(f, off, lim);
          if (!big) return { ok: false, text: 'Error: refusing to display a binary file' };
          return { ok: true, text: `${big.text}\n[large file: showed lines ${off}-${big.end}; use offset ${big.end + 1} for more]` };
        }
        const raw = fs.readFileSync(f);
        if (isBinary(raw)) return { ok: false, text: 'Error: refusing to display a binary file' };
        const r = readLines(raw, off, lim);
        const more = r.end < r.total ? `\n[lines ${off}-${r.end} of ${r.total}; use offset ${r.end + 1} for more]` : '';
        return { ok: true, text: r.text + more };
      }
      case 'write': {
        if (signal && signal.aborted) return { ok: false, text: '[aborted]' };
        if (typeof a.content !== 'string') return { ok: false, text: 'Error: content must be a string' };
        const f = P(a.path); const had = fs.existsSync(f);
        if (had && fs.lstatSync(f).isSymbolicLink()) return { ok: false, text: 'Error: refusing to overwrite a symbolic link' };
        if (had && fs.statSync(f).size > 2e6) return { ok: false, text: 'Error: refusing to replace files over 2 MB; use shell tools instead' };
        if (had && fs.statSync(f).isFile() && isBinary(fs.readFileSync(f).subarray(0, 512))) return { ok: false, text: 'Error: refusing to overwrite a binary file' };
        const old = had ? fs.readFileSync(f, 'utf8') : '';
        const mode = had ? fs.statSync(f).mode & 0o777 : null;
        snap(f); fs.mkdirSync(path.dirname(f), { recursive: true }); writeAtomic(f, a.content, mode);
        return { ok: true, text: `wrote ${Buffer.byteLength(a.content)} bytes to ${a.path}`, diff: had ? lineDiff(boundText(old, 100000), boundText(a.content, 100000)) : { del: [], add: boundText(a.content, 20000).split('\n'), at: 1, isNew: true } };
      }
      case 'edit': {
        if (signal && signal.aborted) return { ok: false, text: '[aborted]' };
        // Without this, a missing new_string makes join() insert "," into the file.
        if (typeof a.old_string !== 'string' || typeof a.new_string !== 'string') return { ok: false, text: 'Error: old_string and new_string must be strings' };
        const f = P(a.path);
        if (fs.lstatSync(f).isSymbolicLink()) return { ok: false, text: 'Error: refusing to edit a symbolic link' };
        if (fs.statSync(f).size > 2e6) return { ok: false, text: 'Error: file exceeds 2 MB; use shell tools instead' };
        const raw = fs.readFileSync(f);
        if (isBinary(raw.subarray(0, 512))) return { ok: false, text: 'Error: refusing to edit a binary file' };
        const t = raw.toString('utf8');
        const n = a.old_string ? t.split(a.old_string).length - 1 : 0;
        if (n === 0) return { ok: false, text: 'Error: old_string not found' };
        if (n > 1 && !a.replace_all) return { ok: false, text: `Error: old_string matches ${n} times; add context or set replace_all` };
        const updated = t.split(a.old_string).join(a.new_string);
        const mode = fs.statSync(f).mode & 0o777;
        snap(f); writeAtomic(f, updated, mode);
        return { ok: true, text: `edited ${a.path} (${n} replacement${n > 1 ? 's' : ''})`, diff: lineDiff(boundText(t, 100000), boundText(updated, 100000)) };
      }
      case 'glob': { const acc = []; walk(P(a.path || '.'), globRe(a.pattern), acc); return { ok: true, text: (acc.join('\n') || 'no matches') + (acc.length >= 300 ? '\n[stopped at 300 matches]' : '') }; }
      case 'grep': { return { ok: true, text: pureGrep(a.pattern, a.path, a.include, signal) }; }
      case 'webfetch': {
        const r = await fetchText(a.url, 0, signal);
        return { ok: r.status < 400, text: cap(`[${r.status}]\n` + htmlText(r.body), 15000) + (r.truncated ? '\n[page truncated]' : '') };
      }
      default: return { ok: false, text: 'Error: unknown tool ' + name };
    }
  } catch (e) { return { ok: false, text: 'Error: ' + e.message }; }
}
export const toolLabel = (n, a) => ({ bash: a.command, read: a.path, write: a.path, edit: a.path, glob: a.pattern, grep: a.pattern + (a.path ? ' ' + a.path : ''), webfetch: a.url }[n] || '');
