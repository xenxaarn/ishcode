import http from 'node:http';
import https from 'node:https';
import { cfg, isAnthropic, activeKey, VERSION } from './config.mjs';
import { wire } from './http.mjs';
import { LIMITS, boundText } from './memory.mjs';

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
  const out = { model: body.model, max_tokens: 8192, stream: true, messages };
  if (system) out.system = system;
  if (tools.length) out.tools = tools;
  return out;
}

// A single unbounded SSE line or an endless response stream can exhaust a small
// heap on its own. Enforce both line and whole-buffer ceilings.
function makeSseSink({ req, finish, isDone, onLine, limit = LIMITS.MAX_SSE_BUF }) {
  let buf = '', head = '', sawData = false;
  return {
    sawData: () => sawData,
    push(chunk) {
      if (head.length < 300) head += chunk.slice(0, 300 - head.length);
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.length > LIMITS.MAX_SSE_LINE) {
          req.destroy();
          finish(new Error('API stream line too large'));
          return;
        }
        if (line.trim().startsWith('data:')) sawData = true;
        onLine(line);
        if (isDone()) return;
      }
      if (buf.length > limit) {
        req.destroy();
        finish(new Error('API stream buffer too large'));
      }
    },
    end() {
      if (buf.trim() && buf.length <= LIMITS.MAX_SSE_LINE) onLine(buf);
      return head.trim();
    },
  };
}

function readErrorBody(res, finish) {
  let b = ''; res.setEncoding('utf8');
  res.on('data', d => { if (b.length < LIMITS.MAX_ERROR_BODY) b += d.slice(0, LIMITS.MAX_ERROR_BODY - b.length); });
  res.on('end', () => finish(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)));
  res.on('error', err => finish(err));
}

function anthropicStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('aborted')); return; }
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
    const { finish, isDone } = wire(req, {
      signal,
      timeoutMs: 60000,
      maxMs: 900000,
      settle: err => (err ? reject(err) : resolve()),
    });
    req.on('error', err => finish(err));
    req.on('response', res => {
      if (res.statusCode >= 400) { readErrorBody(res, finish); return; }
      let toolIdx = -1, promptToks = 0, outToks = 0;
      const blockToToolIdx = new Map();
      const handleLine = raw => {
        const line = raw.trim();
        if (!line.startsWith('data:')) return;
        const p = line.slice(5).trim();
        let ev; try { ev = JSON.parse(p); } catch { return; }
        try {
          if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || boundText(JSON.stringify(ev), 300));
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
          } else if (ev.type === 'message_delta') {
            if (ev.delta && ev.delta.stop_reason === 'max_tokens') onChunk({ choices: [{ delta: {}, finish_reason: 'length' }] });
            if (ev.usage) {
              outToks = ev.usage.output_tokens || outToks;
              onChunk({ usage: { prompt_tokens: promptToks, completion_tokens: outToks } });
            }
          }
        } catch (e) { req.destroy(); finish(e); }
      };
      const sink = makeSseSink({ req, finish, isDone, onLine: handleLine });
      res.setEncoding('utf8');
      res.on('data', d => sink.push(d));
      res.on('end', () => { sink.end(); finish(); });
      res.on('error', err => finish(err));
      res.on('close', () => { if (!isDone()) finish(new Error('stream closed prematurely')); });
    });
    req.write(data); req.end();
  });
}

function openaiStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('aborted')); return; }
    const u = new URL(cfg.baseURL.replace(/\/$/, '') + '/chat/completions');
    const lib = u.protocol === 'http:' ? http : https;
    const data = JSON.stringify(body);
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: 'Bearer ' + activeKey(), 'HTTP-Referer': 'https://github.com/xenxaarn/ishcode', 'X-Title': 'ishcode' },
    });
    const { finish, isDone } = wire(req, {
      signal,
      timeoutMs: 60000,
      maxMs: 900000,
      settle: err => (err ? reject(err) : resolve()),
    });
    req.on('error', err => finish(err));
    req.on('response', res => {
      if (res.statusCode >= 400) { readErrorBody(res, finish); return; }
      const handleLine = raw => {
        const line = raw.trim();
        if (!line.startsWith('data:')) return;
        const p = line.slice(5).trim(); if (p === '[DONE]') return;
        let j; try { j = JSON.parse(p); } catch { return; }
        try { onChunk(j); } catch (e) { req.destroy(); finish(e); }
      };
      const sink = makeSseSink({ req, finish, isDone, onLine: handleLine });
      res.setEncoding('utf8');
      res.on('data', d => sink.push(d));
      res.on('end', () => {
        // A 200 with no SSE data is an error page or a JSON error, not a reply.
        const head = sink.end();
        finish(sink.sawData() ? undefined : new Error(head.trim() ? `unexpected API response: ${head.trim()}` : 'empty response from API'));
      });
      res.on('error', err => finish(err));
      res.on('close', () => { if (!isDone()) finish(new Error('stream closed prematurely')); });
    });
    req.write(data); req.end();
  });
}

export function chatStream(body, signal, onChunk) {
  return isAnthropic() ? anthropicStream(body, signal, onChunk) : openaiStream(body, signal, onChunk);
}

let modelsCache = null, modelsCacheUrl = '';
const MAX_CACHED_MODELS = 400;
export function getModels() {
  const anthropic = isAnthropic();
  const url = anthropic
    ? anthropicEndpoint().u.href.replace(/\/messages$/, '/models') + '?limit=100'
    : cfg.baseURL.replace(/\/$/, '') + '/models';
  if (modelsCache && modelsCacheUrl === url) return Promise.resolve(modelsCache);
  const headers = anthropic
    ? { 'x-api-key': activeKey(), 'anthropic-version': '2023-06-01' }
    : { Authorization: 'Bearer ' + activeKey() };
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    let done = false;
    const fail = e => { if (done) return; done = true; reject(e); };
    const req = lib.get(u, { headers }, res => {
      let b = ''; res.setEncoding('utf8');
      res.on('data', d => {
        if (b.length > LIMITS.MAX_MODELS_BODY) { req.destroy(); fail(new Error('models response too large')); return; }
        b += d;
      });
      res.on('error', fail);
      res.on('end', () => {
        if (done) return;
        if (res.statusCode >= 400) { fail(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)); return; }
        try {
          const parsed = JSON.parse(b);
          if (!Array.isArray(parsed.data)) { fail(new Error('invalid models response')); return; }
          const list = (anthropic ? parsed.data.map(m => ({ id: m.id, context_length: m.max_input_tokens || 200000 })) : parsed.data)
            .slice(0, MAX_CACHED_MODELS).map(m => ({
              id: m && String(m.id || ''),
              context_length: m && Number(m.context_length) || 0,
              name: m && typeof m.name === 'string' ? m.name.slice(0, 200) : undefined,
            })).filter(m => m.id);
          modelsCache = list;
          modelsCacheUrl = url;
          done = true; resolve(list);
        } catch (e) { fail(e); }
      });
    });
    req.on('error', fail); req.setTimeout(15000, () => req.destroy(new Error('timeout')));
  });
}
export async function ctxLenFor(model) {
  const fallback = isAnthropic() ? 200000 : LIMITS.DEFAULT_CTX_MAX;
  try {
    const m = (await getModels()).find(x => x.id === model);
    const n = (m && m.context_length) || fallback;
    // A nonsensical context_length from a proxy must not disable compaction.
    return n > 0 ? Math.min(n, 2000000) : fallback;
  } catch { return fallback; }
}

// A full id wins; otherwise a number from the last /models list, or a unique substring.
export function resolveModel(arg, ids, listed = []) {
  if (ids.includes(arg)) return { model: arg };
  if (/^\d+$/.test(arg)) return listed[arg - 1] ? { model: listed[arg - 1] } : { matches: [] };
  if (arg.includes('/')) return { model: arg };
  const matches = ids.filter(id => id.toLowerCase().includes(arg.toLowerCase()));
  if (matches.length > 1) return { matches };
  return { model: matches[0] || arg };
}
