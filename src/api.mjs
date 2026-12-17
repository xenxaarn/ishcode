import http from 'node:http';
import https from 'node:https';
import { cfg } from './config.mjs';

export function chatStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    const u = new URL(cfg.baseURL.replace(/\/$/, '') + '/chat/completions');
    const lib = u.protocol === 'http:' ? http : https;
    const data = JSON.stringify(body);
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: 'Bearer ' + cfg.apiKey, 'HTTP-Referer': 'https://github.com/ishcode', 'X-Title': 'ishcode' },
    }, res => {
      if (res.statusCode >= 400) { let b = ''; res.on('data', d => (b += d)); res.on('end', () => reject(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`))); return; }
      let buf = ''; res.setEncoding('utf8');
      res.on('data', d => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const p = line.slice(5).trim(); if (p === '[DONE]') continue;
          let j; try { j = JSON.parse(p); } catch { continue; }
          try { onChunk(j); } catch (e) { req.destroy(); reject(e); return; }
        }
      });
      res.on('end', resolve); res.on('error', reject);
    });
    req.on('error', reject);
    if (signal) signal.addEventListener('abort', () => { req.destroy(); reject(new Error('aborted')); }, { once: true });
    req.write(data); req.end();
  });
}

let modelsCache = null;
export function getModels() {
  if (modelsCache) return Promise.resolve(modelsCache);
  return new Promise((resolve, reject) => {
    const u = new URL(cfg.baseURL.replace(/\/$/, '') + '/models');
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(u, { headers: { Authorization: 'Bearer ' + cfg.apiKey } }, res => {
      let b = ''; res.setEncoding('utf8'); res.on('data', d => (b += d));
      res.on('end', () => { try { modelsCache = JSON.parse(b).data || []; resolve(modelsCache); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.setTimeout(15000, () => req.destroy(new Error('timeout')));
  });
}
export async function ctxLenFor(model) {
  try { const m = (await getModels()).find(x => x.id === model); return (m && m.context_length) || 0; } catch { return 0; }
}
