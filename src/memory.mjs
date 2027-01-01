// Hard limits for running on iSH (i686 emulation, little RAM, iOS kills at any moment).
// Every buffer that can be influenced by a model, a tool, or a server is bounded here.
export const LIMITS = {
  MAX_MSG_CHARS: 20000,        // a single tool result or assistant message in history
  MAX_HISTORY_MSGS: 100,       // messages kept in an active session
  MAX_HISTORY_CHARS: 140000,   // total characters kept in an active session
  MAX_REQUEST_CHARS: 160000,   // serialized history sent in one API request
  MAX_STREAM_TEXT: 160000,     // assistant text accumulated in one step
  MAX_TOOL_ARGS: 80000,        // JSON arguments for one tool call
  MAX_TOOL_CALLS: 16,          // tool calls executed in one step
  MAX_SSE_LINE: 262144,        // one SSE data line
  MAX_SSE_BUF: 262144,         // in-flight SSE buffer
  MAX_ERROR_BODY: 4096,        // HTTP error body kept for display
  MAX_MODELS_BODY: 2e6,        // /models response body
  MAX_WEB_BODY: 600000,        // webfetch response body
  MAX_MCP_BUF: 262144,         // MCP stdout line buffer
  MAX_MCP_SCHEMA: 20000,       // one MCP tool inputSchema
  MAX_SNAPSHOT_BYTES: 4e6,     // total /undo snapshots held in RAM
  MAX_SNAPSHOTS: 20,
  MAX_TABS: 8,
  MAX_TERMINAL_TEXT: 8000,     // panel display cap
  MAX_HIST_FILE: 128000,       // persistent input history file
  DEFAULT_CTX_MAX: 32000,      // used when the endpoint does not publish context size
  MAX_HEAP_BYTES: 96 * 1024 * 1024, // absolute heap budget on a constrained device
};

// Convert a byte/char cap into a short "head ...[trimmed]... tail" string.
export function boundText(text, max = LIMITS.MAX_MSG_CHARS) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return s.slice(0, half) + '\n...[trimmed]...\n' + s.slice(-(max - half));
}

export function approxChars(value) {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce((n, x) => n + approxChars(x), 0);
  if (value && typeof value === 'object') {
    let n = 0;
    for (const k of Object.keys(value)) n += k.length + approxChars(value[k]);
    return n;
  }
  return value == null ? 0 : String(value).length;
}

import v8 from 'node:v8';

// Buffers live outside the V8 heap but use the same scarce RAM.
export function heapUsed() {
  const m = process.memoryUsage();
  return m.heapUsed + (m.external || 0);
}

export function heapBudget() {
  let limit = LIMITS.MAX_HEAP_BYTES;
  try { limit = Math.min(limit, v8.getHeapStatistics().heap_size_limit); } catch {}
  const custom = Number(process.env.ISHCODE_MEMMAX);
  if (custom > 0) limit = Math.min(limit, custom);
  return limit;
}

// 'ok' | 'high' | 'critical' — used to trigger compaction before V8 runs out of heap.
export function memPressure() {
  const used = heapUsed(), budget = heapBudget();
  // Opt-in total-process cap: RSS rarely shrinks, so there is no safe default.
  const rssMax = Number(process.env.ISHCODE_RSSMAX);
  const rss = rssMax > 0 ? process.memoryUsage().rss / rssMax : 0;
  if (used > budget * 0.82 || rss > 0.92) return 'critical';
  if (used > budget * 0.62 || rss > 0.8) return 'high';
  return 'ok';
}
