import http from 'node:http';
import https from 'node:https';
import { cfg } from './config.mjs';

export function chatStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('aborted')); return; }
    let done = false;
    const u = new URL(cfg.baseURL.replace(/\/$/, '') + '/chat/completions');
    const lib = u.protocol === 'http:' ? http : https;
    const data = JSON.stringify(body);
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: 'Bearer ' + cfg.apiKey, 'HTTP-Referer': 'https://github.com/xenxaarn/ishcode', 'X-Title': 'ishcode' },
    });
    const finish = (err) => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err); else resolve();
    };
    const onAbort = () => { req.destroy(); finish(new Error('aborted')); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    req.setTimeout(60000, () => { req.destroy(); finish(new Error('timeout')); });
    req.on('error', err => finish(err));
    req.on('response', res => {
      if (res.statusCode >= 400) {
        let b = ''; res.setEncoding('utf8');
        res.on('data', d => (b += d));
        res.on('end', () => finish(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)));
        res.on('error', err => finish(err));
        return;
      }
      let buf = ''; res.setEncoding('utf8');
      const handleLine = raw => {
        const line = raw.trim();
        if (!line.startsWith('data:')) return;
        const p = line.slice(5).trim(); if (p === '[DONE]') return;
        let j; try { j = JSON.parse(p); } catch { return; }
        try { onChunk(j); } catch (e) { req.destroy(); finish(e); }
      };
      res.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          handleLine(line);
          if (done) return;
        }
      });
      res.on('end', () => {
        if (buf.trim()) handleLine(buf);
        finish();
      });
      res.on('error', err => finish(err));
      res.on('close', () => { if (!done) finish(new Error('stream closed prematurely')); });
    });
    req.write(data); req.end();
  });
}

let modelsCache = null, modelsCacheBase = '';
export function getModels() {
  const base = cfg.baseURL.replace(/\/$/, '');
  if (modelsCache && modelsCacheBase === base) return Promise.resolve(modelsCache);
  return new Promise((resolve, reject) => {
    const u = new URL(base + '/models');
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(u, { headers: { Authorization: 'Bearer ' + cfg.apiKey } }, res => {
      let b = ''; res.setEncoding('utf8'); res.on('data', d => (b += d));
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode >= 400) { reject(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)); return; }
        try {
          const parsed = JSON.parse(b);
          if (!Array.isArray(parsed.data)) { reject(new Error('invalid models response')); return; }
          modelsCache = parsed.data; modelsCacheBase = base; resolve(modelsCache);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(new Error('timeout')));
  });
}
export async function ctxLenFor(model) {
  try { const m = (await getModels()).find(x => x.id === model); return (m && m.context_length) || 0; } catch { return 0; }
}
