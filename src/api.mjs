import http from 'node:http';
import https from 'node:https';
import { cfg, isAnthropic, activeKey, VERSION } from './config.mjs';

function anthropicEndpoint() {
  const base = (/anthropic\.com/i.test(cfg.baseURL) || (cfg.provider === 'anthropic' && cfg.baseURL && !/openrouter\.ai/i.test(cfg.baseURL))) ? cfg.baseURL.replace(/\/$/, '') : 'https://api.anthropic.com';
  const endpoint = base.endsWith('/v1') ? base + '/messages' : base + '/v1/messages';
  const u = new URL(endpoint);
  return { u, lib: u.protocol === 'http:' ? http : https };
}

function toAnthropicBody(body) {
  let system = '';
  const messages = [];
  for (const m of body.messages || []) {
    if (m.role === 'system') {
      system += (system ? '\n\n' : '') + (m.content || '');
    } else if (m.role === 'user') {
      messages.push({ role: 'user', content: typeof m.content === 'string' ? m.content : '' });
    } else if (m.role === 'assistant') {
      const content = [];
      if (m.content) content.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls || []) {
        let input = {};
        try { input = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch {}
        content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
      }
      if (content.length) messages.push({ role: 'assistant', content });
    } else if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content || '' };
      const prev = messages[messages.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) prev.content.push(block);
      else messages.push({ role: 'user', content: [block] });
    }
  }
  const tools = (body.tools || []).map(t => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));
  const out = { model: body.model, max_tokens: 4096, stream: true, messages };
  if (system) out.system = system;
  if (tools.length) out.tools = tools;
  return out;
}

function anthropicStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('aborted')); return; }
    let done = false;
    const { u, lib } = anthropicEndpoint();
    const data = JSON.stringify(toAnthropicBody(body));
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        'x-api-key': activeKey(),
        'anthropic-version': '2023-06-01',
        'User-Agent': `ishcode/${VERSION}`,
      },
    });
    const finish = err => {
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
      let buf = '', toolIdx = -1, promptToks = 0, outToks = 0;
      const blockToToolIdx = new Map();
      res.setEncoding('utf8');
      const handleLine = raw => {
        const line = raw.trim();
        if (!line.startsWith('data:')) return;
        const p = line.slice(5).trim();
        let ev; try { ev = JSON.parse(p); } catch { return; }
        try {
          if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || JSON.stringify(ev));
          if (ev.type === 'message_start' && ev.message && ev.message.usage) {
            promptToks = ev.message.usage.input_tokens || 0;
          } else if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'tool_use') {
            toolIdx++;
            blockToToolIdx.set(ev.index, toolIdx);
            onChunk({ choices: [{ delta: { tool_calls: [{ index: toolIdx, id: ev.content_block.id, function: { name: ev.content_block.name, arguments: '' } }] } }] });
          } else if (ev.type === 'content_block_delta' && ev.delta) {
            if (ev.delta.type === 'text_delta' && ev.delta.text) {
              onChunk({ choices: [{ delta: { content: ev.delta.text } }] });
            } else if (ev.delta.type === 'input_json_delta' && ev.delta.partial_json != null) {
              const ti = blockToToolIdx.get(ev.index) ?? 0;
              onChunk({ choices: [{ delta: { tool_calls: [{ index: ti, function: { arguments: ev.delta.partial_json } }] } }] });
            }
          } else if (ev.type === 'message_delta' && ev.usage) {
            outToks = ev.usage.output_tokens || outToks;
            onChunk({ usage: { prompt_tokens: promptToks, completion_tokens: outToks } });
          }
        } catch (e) { req.destroy(); finish(e); }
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

function openaiStream(body, signal, onChunk) {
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
    const finish = err => {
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

export function chatStream(body, signal, onChunk) {
  return isAnthropic() ? anthropicStream(body, signal, onChunk) : openaiStream(body, signal, onChunk);
}

let modelsCache = null, modelsCacheBase = '';
export function getModels() {
  if (isAnthropic()) {
    return Promise.resolve([
      { id: 'claude-sonnet-4-20250514', context_length: 200000 },
      { id: 'claude-3-5-haiku-20241022', context_length: 200000 },
      { id: 'claude-3-7-sonnet-20250219', context_length: 200000 },
    ]);
  }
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
