#!/usr/bin/env node

// src/polyfill.mjs
if (typeof globalThis.AbortController === "undefined") {
  globalThis.AbortController = class AbortController {
    constructor() {
      this._listeners = [];
      this.signal = {
        aborted: false,
        addEventListener: (type, fn2, opts) => {
          if (type !== "abort") return;
          if (opts && opts.once) {
            const wrap = () => {
              this.signal.removeEventListener("abort", wrap);
              fn2();
            };
            wrap._orig = fn2;
            this._listeners.push(wrap);
          } else {
            this._listeners.push(fn2);
          }
        },
        removeEventListener: (type, fn2) => {
          this._listeners = this._listeners.filter((f) => f !== fn2 && f._orig !== fn2);
        }
      };
    }
    abort() {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this._listeners.slice().forEach((fn2) => fn2());
    }
  };
}

// src/main.mjs
import fs9 from "node:fs";
import path7 from "node:path";
import readline from "node:readline";

// src/config.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// src/memory.mjs
import v8 from "node:v8";
var LIMITS = {
  MAX_MSG_CHARS: 2e4,
  // a single tool result or assistant message in history
  MAX_HISTORY_MSGS: 100,
  // messages kept in an active session
  MAX_HISTORY_CHARS: 14e4,
  // total characters kept in an active session
  MAX_REQUEST_CHARS: 16e4,
  // serialized history sent in one API request
  MAX_STREAM_TEXT: 16e4,
  // assistant text accumulated in one step
  MAX_TOOL_ARGS: 8e4,
  // JSON arguments for one tool call
  MAX_TOOL_CALLS: 16,
  // tool calls executed in one step
  MAX_SSE_LINE: 262144,
  // one SSE data line
  MAX_SSE_BUF: 262144,
  // in-flight SSE buffer
  MAX_ERROR_BODY: 4096,
  // HTTP error body kept for display
  MAX_MODELS_BODY: 2e6,
  // /models response body
  MAX_WEB_BODY: 6e5,
  // webfetch response body
  MAX_MCP_BUF: 262144,
  // MCP stdout line buffer
  MAX_MCP_SCHEMA: 2e4,
  // one MCP tool inputSchema
  MAX_SNAPSHOT_BYTES: 4e6,
  // total /undo snapshots held in RAM
  MAX_SNAPSHOTS: 20,
  MAX_TABS: 8,
  MAX_TERMINAL_TEXT: 8e3,
  // panel display cap
  MAX_HIST_FILE: 128e3,
  // persistent input history file
  DEFAULT_CTX_MAX: 32e3,
  // used when the endpoint does not publish context size
  MAX_HEAP_BYTES: 96 * 1024 * 1024
  // absolute heap budget on a constrained device
};
function boundText(text, max = LIMITS.MAX_MSG_CHARS) {
  const s = String(text == null ? "" : text);
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return s.slice(0, half) + "\n...[trimmed]...\n" + s.slice(-(max - half));
}
function approxChars(value) {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.reduce((n, x) => n + approxChars(x), 0);
  if (value && typeof value === "object") {
    let n = 0;
    for (const k of Object.keys(value)) n += k.length + approxChars(value[k]);
    return n;
  }
  return value == null ? 0 : String(value).length;
}
function heapUsed() {
  const m = process.memoryUsage();
  return m.heapUsed + (m.external || 0);
}
function heapBudget() {
  let limit = LIMITS.MAX_HEAP_BYTES;
  try {
    limit = Math.min(limit, v8.getHeapStatistics().heap_size_limit);
  } catch {
  }
  const custom = Number(process.env.ISHCODE_MEMMAX);
  if (custom > 0) limit = Math.min(limit, custom);
  return limit;
}
function memPressure() {
  const used = heapUsed(), budget = heapBudget();
  const rssMax = Number(process.env.ISHCODE_RSSMAX);
  const rss = rssMax > 0 ? process.memoryUsage().rss / rssMax : 0;
  if (used > budget * 0.82 || rss > 0.92) return "critical";
  if (used > budget * 0.62 || rss > 0.8) return "high";
  return "ok";
}

// src/config.mjs
var VERSION = "0.17.1";
var HOME = os.homedir();
var CFG_DIR = path.join(HOME, ".config", "ishcode");
var CFG_FILE = path.join(CFG_DIR, "config.json");
var MCP_FILE = path.join(CFG_DIR, "mcp.json");
var SESS_DIR = path.join(HOME, ".local", "share", "ishcode", "sessions");
var HIST_FILE = path.join(HOME, ".local", "share", "ishcode", "history");
var DEFAULTS = {
  apiKey: "",
  anthropicKey: "",
  provider: "auto",
  // 'auto' | 'openai' | 'anthropic'
  baseURL: "https://openrouter.ai/api/v1",
  model: "deepseek/deepseek-v4.1-flash-1214:free",
  effort: "",
  permission: "ask",
  permissionRules: [],
  compactAt: 0.8
};
var fileCfg = {};
try {
  fileCfg = JSON.parse(fs.readFileSync(CFG_FILE, "utf8"));
} catch {
}
var cfg = { ...DEFAULTS, ...fileCfg };
try {
  if (fs.existsSync(CFG_FILE)) fs.chmodSync(CFG_FILE, 384);
} catch {
}
if (process.env.OPENROUTER_API_KEY) cfg.apiKey = process.env.OPENROUTER_API_KEY;
if (process.env.ANTHROPIC_API_KEY) cfg.anthropicKey = process.env.ANTHROPIC_API_KEY;
if (process.env.ISHCODE_BASE) cfg.baseURL = process.env.ISHCODE_BASE;
if (process.env.ISHCODE_PROVIDER) cfg.provider = process.env.ISHCODE_PROVIDER;
function isAnthropic() {
  if (cfg.provider === "anthropic") return true;
  if (cfg.provider === "openai") return false;
  return /anthropic\.com/i.test(cfg.baseURL) || /^claude-/i.test(cfg.model) && !!cfg.anthropicKey && !process.env.ISHCODE_BASE;
}
function activeKey() {
  return isAnthropic() ? cfg.anthropicKey || cfg.apiKey : cfg.apiKey;
}
function persist(k, v) {
  cfg[k] = v;
  fileCfg[k] = v;
  if (k === "permissionRules" && Array.isArray(v)) fileCfg[k] = v.slice(0, 100);
  fs.mkdirSync(CFG_DIR, { recursive: true, mode: 448 });
  try {
    fs.chmodSync(CFG_DIR, 448);
  } catch {
  }
  const tmp = `${CFG_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(fileCfg, null, 2), { mode: 384 });
    fs.renameSync(tmp, CFG_FILE);
    try {
      fs.chmodSync(CFG_FILE, 384);
    } catch {
    }
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
var state = { session: null, tabs: [], activeTab: 0, toolOutputs: [], rl: null, lastCtx: 0, ctxMax: LIMITS.DEFAULT_CTX_MAX, subagentDepth: 0, grants: /* @__PURE__ */ new Set(), modelList: [], asking: false };
var shortModel = () => (cfg.model || "").split("/").pop();

// src/term.mjs
var quietDepth = 0;
var setQuiet = (quiet) => {
  quietDepth = Math.max(0, quietDepth + (quiet ? 1 : -1));
};
var out = (s) => quietDepth ? true : process.stdout.write(s);
var cols = () => process.stdout.columns || 80;
var colorsEnabled = () => !(process.env.NO_COLOR && String(process.env.NO_COLOR).length > 0);
var col = (n) => (s) => colorsEnabled() ? `\x1B[38;5;${n}m${s}\x1B[0m` : String(s);
var purple = col(105);
var green = col(114);
var amber = col(214);
var dim = col(244);
var red = col(203);
var cyan = col(80);
var bold = (s) => colorsEnabled() ? `\x1B[1m${s}\x1B[22m` : String(s);
var BG = "\x1B[48;5;235m";
var RST = "\x1B[0m";
var fmtK = (n) => n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(n);
function safeTerminal(text) {
  return String(text).replace(/\r\n?/g, "\n").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}
function panel(text) {
  const inner = Math.max(10, cols() - 3);
  const rows = [];
  const clean = safeTerminal(String(text == null ? "" : text).slice(0, LIMITS.MAX_TERMINAL_TEXT));
  for (const raw of clean.split("\n")) {
    let s = raw;
    do {
      rows.push(s.slice(0, inner));
      s = s.slice(inner);
    } while (s.length && rows.length < 400);
  }
  const row = (t) => out(colorsEnabled() ? `\x1B[38;5;105m\u2503${BG} ${t.padEnd(inner)}${RST}
` : `\u2503 ${t.padEnd(inner)}
`);
  out("\n");
  row("");
  rows.forEach(row);
  row("");
}
var inline = (s) => {
  const spans = [];
  const safe = s.replace(/`([^`]+)`/g, (_, x) => `\0C${spans.push(green(x)) - 1}\0`);
  return safe.replace(/\*\*([^*]+)\*\*/g, (_, x) => bold(amber(x))).replace(/\0C(\d+)\0/g, (_, i) => spans[i]);
};
function mdLine(line, st) {
  line = safeTerminal(line);
  if (/^\s*```/.test(line)) {
    st.fence = !st.fence;
    return dim("  " + line.trim());
  }
  if (st.fence) return cyan("  " + line);
  let m;
  if (m = line.match(/^#{1,6}\s+(.*)$/)) return " " + bold(amber(m[1]));
  if (m = line.match(/^(\s*)[-*]\s+(.*)$/)) return " " + m[1] + green("-") + " " + inline(m[2]);
  if (m = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/)) return " " + m[1] + amber(m[2] + ".") + " " + inline(m[3]);
  return " " + inline(line);
}
var spin = null;
function spinStart(label = "thinking") {
  if (!process.stdout.isTTY || spin || quietDepth) return;
  let i = 0;
  const f = "\u280B\u2819\u2839\u2838\u283C\u2834\u2826\u2827\u2807\u280F";
  const t0 = Date.now();
  spin = setInterval(() => out(`\r\x1B[2K ${purple(f[i++ % 10])} ${dim(label + " " + Math.floor((Date.now() - t0) / 1e3) + "s")}`), 100);
}
function spinStop() {
  if (!spin) return;
  clearInterval(spin);
  spin = null;
  out("\r\x1B[2K");
}

// src/api.mjs
import http from "node:http";
import https from "node:https";

// src/http.mjs
function wire(req, { signal, timeoutMs = 6e4, maxMs = 0, settle }) {
  let done = false;
  let total = null;
  const cleanup = () => {
    if (signal) signal.removeEventListener("abort", onAbort);
    if (total) clearTimeout(total);
  };
  const finish = (err, val) => {
    if (done) return;
    done = true;
    cleanup();
    settle(err, val);
  };
  const onAbort = () => {
    req.destroy();
    finish(new Error("aborted"));
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      return { req, finish, cleanup, isDone: () => done };
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  req.setTimeout(timeoutMs, () => {
    req.destroy();
    finish(new Error("timeout"));
  });
  if (maxMs > 0) total = setTimeout(() => {
    req.destroy();
    finish(new Error("timeout"));
  }, maxMs);
  return { req, finish, cleanup, isDone: () => done };
}

// src/api.mjs
function anthropicEndpoint() {
  const base = /anthropic\.com/i.test(cfg.baseURL) || cfg.provider === "anthropic" && cfg.baseURL && !/openrouter\.ai/i.test(cfg.baseURL) ? cfg.baseURL.replace(/\/$/, "") : "https://api.anthropic.com";
  const endpoint = base.endsWith("/v1") ? base + "/messages" : base + "/v1/messages";
  const u = new URL(endpoint);
  return { u, lib: u.protocol === "http:" ? http : https };
}
function toAnthropicBody(body) {
  let system2 = "";
  const messages = [];
  for (const m of body.messages || []) {
    if (m.role === "system") {
      system2 += (system2 ? "\n\n" : "") + (m.content || "");
    } else if (m.role === "user") {
      messages.push({ role: "user", content: typeof m.content === "string" ? m.content : "" });
    } else if (m.role === "assistant") {
      const content = [];
      if (m.content) content.push({ type: "text", text: m.content });
      for (const tc of m.tool_calls || []) {
        let input = {};
        try {
          input = JSON.parse(tc.function && tc.function.arguments || "{}");
        } catch {
        }
        content.push({ type: "tool_use", id: tc.id, name: tc.function.name, input });
      }
      if (content.length) messages.push({ role: "assistant", content });
    } else if (m.role === "tool") {
      const block = { type: "tool_result", tool_use_id: m.tool_call_id, content: m.content || "" };
      const prev = messages[messages.length - 1];
      if (prev && prev.role === "user" && Array.isArray(prev.content)) prev.content.push(block);
      else messages.push({ role: "user", content: [block] });
    }
  }
  const tools = (body.tools || []).map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters
  }));
  const out2 = { model: body.model, max_tokens: 8192, stream: true, messages };
  if (system2) out2.system = system2;
  if (tools.length) out2.tools = tools;
  return out2;
}
function makeSseSink({ req, finish, isDone, onLine, limit = LIMITS.MAX_SSE_BUF }) {
  let buf = "", head = "", sawData = false;
  return {
    sawData: () => sawData,
    push(chunk) {
      if (head.length < 300) head += chunk.slice(0, 300 - head.length);
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.length > LIMITS.MAX_SSE_LINE) {
          req.destroy();
          finish(new Error("API stream line too large"));
          return;
        }
        if (line.trim().startsWith("data:")) sawData = true;
        onLine(line);
        if (isDone()) return;
      }
      if (buf.length > limit) {
        req.destroy();
        finish(new Error("API stream buffer too large"));
      }
    },
    end() {
      if (buf.trim() && buf.length <= LIMITS.MAX_SSE_LINE) onLine(buf);
      return head.trim();
    }
  };
}
function readErrorBody(res, finish) {
  let b = "";
  res.setEncoding("utf8");
  res.on("data", (d) => {
    if (b.length < LIMITS.MAX_ERROR_BODY) b += d.slice(0, LIMITS.MAX_ERROR_BODY - b.length);
  });
  res.on("end", () => finish(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)));
  res.on("error", (err) => finish(err));
}
function anthropicStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const { u, lib } = anthropicEndpoint();
    const data = JSON.stringify(toAnthropicBody(body));
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === "http:" ? 80 : 443),
      path: u.pathname + u.search,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
        "x-api-key": activeKey(),
        "anthropic-version": "2023-06-01",
        "User-Agent": `ishcode/${VERSION}`
      }
    });
    const { finish, isDone } = wire(req, {
      signal,
      timeoutMs: 6e4,
      maxMs: 9e5,
      settle: (err) => err ? reject(err) : resolve()
    });
    req.on("error", (err) => finish(err));
    req.on("response", (res) => {
      if (res.statusCode >= 400) {
        readErrorBody(res, finish);
        return;
      }
      let toolIdx = -1, promptToks = 0, outToks = 0;
      const blockToToolIdx = /* @__PURE__ */ new Map();
      const handleLine = (raw) => {
        const line = raw.trim();
        if (!line.startsWith("data:")) return;
        const p = line.slice(5).trim();
        let ev;
        try {
          ev = JSON.parse(p);
        } catch {
          return;
        }
        try {
          if (ev.type === "error") throw new Error(ev.error && ev.error.message || boundText(JSON.stringify(ev), 300));
          if (ev.type === "message_start" && ev.message && ev.message.usage) {
            promptToks = ev.message.usage.input_tokens || 0;
          } else if (ev.type === "content_block_start" && ev.content_block && ev.content_block.type === "tool_use") {
            toolIdx++;
            blockToToolIdx.set(ev.index, toolIdx);
            onChunk({ choices: [{ delta: { tool_calls: [{ index: toolIdx, id: ev.content_block.id, function: { name: ev.content_block.name, arguments: "" } }] } }] });
          } else if (ev.type === "content_block_delta" && ev.delta) {
            if (ev.delta.type === "text_delta" && ev.delta.text) {
              onChunk({ choices: [{ delta: { content: ev.delta.text } }] });
            } else if (ev.delta.type === "input_json_delta" && ev.delta.partial_json != null) {
              const ti = blockToToolIdx.get(ev.index) ?? 0;
              onChunk({ choices: [{ delta: { tool_calls: [{ index: ti, function: { arguments: ev.delta.partial_json } }] } }] });
            }
          } else if (ev.type === "message_delta") {
            if (ev.delta && ev.delta.stop_reason === "max_tokens") onChunk({ choices: [{ delta: {}, finish_reason: "length" }] });
            if (ev.usage) {
              outToks = ev.usage.output_tokens || outToks;
              onChunk({ usage: { prompt_tokens: promptToks, completion_tokens: outToks } });
            }
          }
        } catch (e) {
          req.destroy();
          finish(e);
        }
      };
      const sink = makeSseSink({ req, finish, isDone, onLine: handleLine });
      res.setEncoding("utf8");
      res.on("data", (d) => sink.push(d));
      res.on("end", () => {
        sink.end();
        finish();
      });
      res.on("error", (err) => finish(err));
      res.on("close", () => {
        if (!isDone()) finish(new Error("stream closed prematurely"));
      });
    });
    req.write(data);
    req.end();
  });
}
function openaiStream(body, signal, onChunk) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const u = new URL(cfg.baseURL.replace(/\/$/, "") + "/chat/completions");
    const lib = u.protocol === "http:" ? http : https;
    const data = JSON.stringify(body);
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === "http:" ? 80 : 443),
      path: u.pathname + u.search,
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), Authorization: "Bearer " + activeKey(), "HTTP-Referer": "https://github.com/xenxaarn/ishcode", "X-Title": "ishcode" }
    });
    const { finish, isDone } = wire(req, {
      signal,
      timeoutMs: 6e4,
      maxMs: 9e5,
      settle: (err) => err ? reject(err) : resolve()
    });
    req.on("error", (err) => finish(err));
    req.on("response", (res) => {
      if (res.statusCode >= 400) {
        readErrorBody(res, finish);
        return;
      }
      const handleLine = (raw) => {
        const line = raw.trim();
        if (!line.startsWith("data:")) return;
        const p = line.slice(5).trim();
        if (p === "[DONE]") return;
        let j;
        try {
          j = JSON.parse(p);
        } catch {
          return;
        }
        try {
          onChunk(j);
        } catch (e) {
          req.destroy();
          finish(e);
        }
      };
      const sink = makeSseSink({ req, finish, isDone, onLine: handleLine });
      res.setEncoding("utf8");
      res.on("data", (d) => sink.push(d));
      res.on("end", () => {
        const head = sink.end();
        finish(sink.sawData() ? void 0 : new Error(head.trim() ? `unexpected API response: ${head.trim()}` : "empty response from API"));
      });
      res.on("error", (err) => finish(err));
      res.on("close", () => {
        if (!isDone()) finish(new Error("stream closed prematurely"));
      });
    });
    req.write(data);
    req.end();
  });
}
function chatStream(body, signal, onChunk) {
  return isAnthropic() ? anthropicStream(body, signal, onChunk) : openaiStream(body, signal, onChunk);
}
var modelsCache = null;
var modelsCacheUrl = "";
var MAX_CACHED_MODELS = 400;
function getModels() {
  const anthropic = isAnthropic();
  const url = anthropic ? anthropicEndpoint().u.href.replace(/\/messages$/, "/models") + "?limit=100" : cfg.baseURL.replace(/\/$/, "") + "/models";
  if (modelsCache && modelsCacheUrl === url) return Promise.resolve(modelsCache);
  const headers = anthropic ? { "x-api-key": activeKey(), "anthropic-version": "2023-06-01" } : { Authorization: "Bearer " + activeKey() };
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "http:" ? http : https;
    let done = false;
    const fail = (e) => {
      if (done) return;
      done = true;
      reject(e);
    };
    const req = lib.get(u, { headers }, (res) => {
      let b = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        if (b.length > LIMITS.MAX_MODELS_BODY) {
          req.destroy();
          fail(new Error("models response too large"));
          return;
        }
        b += d;
      });
      res.on("error", fail);
      res.on("end", () => {
        if (done) return;
        if (res.statusCode >= 400) {
          fail(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`));
          return;
        }
        try {
          const parsed = JSON.parse(b);
          if (!Array.isArray(parsed.data)) {
            fail(new Error("invalid models response"));
            return;
          }
          const list = (anthropic ? parsed.data.map((m) => ({ id: m.id, context_length: m.max_input_tokens || 2e5 })) : parsed.data).slice(0, MAX_CACHED_MODELS).map((m) => ({
            id: m && String(m.id || ""),
            context_length: m && Number(m.context_length) || 0,
            name: m && typeof m.name === "string" ? m.name.slice(0, 200) : void 0
          })).filter((m) => m.id);
          modelsCache = list;
          modelsCacheUrl = url;
          done = true;
          resolve(list);
        } catch (e) {
          fail(e);
        }
      });
    });
    req.on("error", fail);
    req.setTimeout(15e3, () => req.destroy(new Error("timeout")));
  });
}
async function ctxLenFor(model) {
  const fallback = isAnthropic() ? 2e5 : LIMITS.DEFAULT_CTX_MAX;
  try {
    const m = (await getModels()).find((x) => x.id === model);
    const n = m && m.context_length || fallback;
    return n > 0 ? Math.min(n, 2e6) : fallback;
  } catch {
    return fallback;
  }
}
function resolveModel(arg, ids, listed = []) {
  if (ids.includes(arg)) return { model: arg };
  if (/^\d+$/.test(arg)) return listed[arg - 1] ? { model: listed[arg - 1] } : { matches: [] };
  if (arg.includes("/")) return { model: arg };
  const matches = ids.filter((id) => id.toLowerCase().includes(arg.toLowerCase()));
  if (matches.length > 1) return { matches };
  return { model: matches[0] || arg };
}

// src/complete.mjs
import fs2 from "node:fs";
import path2 from "node:path";
function completeLine(line, commands) {
  if (/^\/[^\s/]*$/.test(line)) return [commands.map((c) => "/" + c).filter((c) => c.startsWith(line)), line];
  const match = line.match(/(?:^|\s)@([^\s]*)$/);
  if (!match) return [[], line];
  const typed = match[1];
  const dir = typed.slice(0, typed.lastIndexOf("/") + 1), base = typed.slice(dir.length);
  try {
    const root = path2.resolve(process.cwd(), (dir || ".").replace(/^~(?=$|\/)/, HOME));
    const hits = [];
    if (fs2.opendirSync) {
      const d = fs2.opendirSync(root);
      try {
        let e;
        while (hits.length < 100 && (e = d.readSync())) {
          if (!e.name.startsWith(base) || !base.startsWith(".") && e.name.startsWith(".")) continue;
          hits.push(dir + e.name + (e.isDirectory() ? "/" : ""));
        }
      } finally {
        try {
          d.closeSync();
        } catch {
        }
      }
    } else {
      for (const e of fs2.readdirSync(root, { withFileTypes: true })) {
        if (hits.length >= 100) break;
        if (!e.name.startsWith(base) || !base.startsWith(".") && e.name.startsWith(".")) continue;
        hits.push(dir + e.name + (e.isDirectory() ? "/" : ""));
      }
    }
    return [hits.sort(), typed];
  } catch {
    return [[], typed];
  }
}

// src/session.mjs
import fs3 from "node:fs";
import path3 from "node:path";
function newSession() {
  return { id: Date.now().toString(36), cwd: process.cwd(), title: "", agent: "build", messages: [], messageCount: 0 };
}
function repairHistory(messages) {
  const out2 = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "tool") continue;
    if (!m.tool_calls) {
      out2.push(m);
      continue;
    }
    const results = /* @__PURE__ */ new Map();
    for (let j = i + 1; j < messages.length && messages[j].role === "tool"; j++) results.set(messages[j].tool_call_id, messages[j]);
    const calls = m.tool_calls.slice(0, LIMITS.MAX_TOOL_CALLS).map((c) => parseToolArgs(c.function && c.function.arguments) ? c : { ...c, function: { ...c.function, arguments: "{}" } });
    out2.push(calls.length === m.tool_calls.length && calls.every((c, k) => c === m.tool_calls[k]) ? m : { ...m, tool_calls: calls });
    for (const c of calls) out2.push(results.get(c.id) || { role: "tool", tool_call_id: c.id, content: "interrupted: no result" });
  }
  return out2;
}
function parseToolArgs(raw) {
  try {
    const a = JSON.parse(raw || "{}");
    return a && typeof a === "object" && !Array.isArray(a) ? a : null;
  } catch {
    return null;
  }
}
function msgChars(m) {
  let n = (m.role || "").length + approxChars(m.content);
  if (m.tool_calls) for (const c of m.tool_calls) n += (c.id || "").length + approxChars(c.function && c.function.arguments);
  return n;
}
function boundMessage(m) {
  const max = m.role === "tool" ? LIMITS.MAX_MSG_CHARS : LIMITS.MAX_MSG_CHARS * 3;
  let out2 = m;
  if (typeof m.content === "string" && m.content.length > max) out2 = { ...out2, content: boundText(m.content, max) };
  if (m.tool_calls) {
    const calls = m.tool_calls.slice(0, LIMITS.MAX_TOOL_CALLS).map((c) => {
      const args = c.function && c.function.arguments;
      if (typeof args === "string" && args.length > LIMITS.MAX_TOOL_ARGS) return { ...c, function: { ...c.function, arguments: "{}" } };
      return c;
    });
    out2 = { ...out2, tool_calls: calls };
  }
  return out2;
}
function trimHistory(messages, { maxMsgs = LIMITS.MAX_HISTORY_MSGS, maxChars = LIMITS.MAX_HISTORY_CHARS } = {}) {
  if (!Array.isArray(messages) || !messages.length) return messages || [];
  const bounded = messages.map(boundMessage);
  const groups = [];
  for (const m of bounded) {
    if (m.role === "tool" && groups.length) groups[groups.length - 1].push(m);
    else groups.push([m]);
  }
  const size = (g) => g.reduce((n, m) => n + msgChars(m), 0);
  let total = groups.reduce((n, g) => n + size(g), 0);
  let count = bounded.length;
  let keepFrom = 0;
  while (keepFrom < groups.length - 1 && (count > maxMsgs || total > maxChars)) {
    total -= size(groups[keepFrom]);
    count -= groups[keepFrom].length;
    keepFrom++;
  }
  let kept = groups.slice(keepFrom).reduce((a, g) => a.concat(g), []);
  for (let i = 0; i < kept.length && total > maxChars; i++) {
    const m = kept[i];
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > 1e3) {
      total -= m.content.length;
      const shorter = boundText(m.content, 1e3);
      kept[i] = { ...m, content: shorter };
      total += shorter.length;
    }
  }
  while (kept.length && kept[0].role === "tool") kept.shift();
  if (!kept.some((m) => m.role === "user")) kept.unshift({ role: "user", content: "[Earlier conversation trimmed to fit device memory]" });
  return kept;
}
function trimSession() {
  const s = state.session;
  if (!s || !Array.isArray(s.messages)) return;
  const trimmed = trimHistory(s.messages);
  if (trimmed.length !== s.messages.length || trimmed.some((m, i) => m !== s.messages[i])) s.messages = trimmed;
  s.messageCount = s.messages.length;
}
function atomicPrivateWrite(dest, content) {
  fs3.mkdirSync(path3.dirname(dest), { recursive: true, mode: 448 });
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs3.writeFileSync(tmp, content, { mode: 384 });
    fs3.chmodSync(tmp, 384);
    fs3.renameSync(tmp, dest);
    try {
      fs3.chmodSync(dest, 384);
    } catch {
    }
  } catch (e) {
    try {
      fs3.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
function saveSession(s = state.session) {
  if (!s || !Array.isArray(s.messages) || !s.messages.length) return;
  s.messages = trimHistory(s.messages);
  s.messageCount = s.messages.length;
  try {
    fs3.mkdirSync(SESS_DIR, { recursive: true, mode: 448 });
    try {
      fs3.chmodSync(SESS_DIR, 448);
    } catch {
    }
    atomicPrivateWrite(path3.join(SESS_DIR, s.id + ".json"), JSON.stringify(s));
  } catch {
  }
}
function readSessionMeta(file) {
  const full = path3.join(SESS_DIR, file);
  const st = fs3.statSync(full);
  const headBuf = Buffer.alloc(8192);
  const fd = fs3.openSync(full, "r");
  let head = "";
  try {
    head = headBuf.toString("utf8", 0, fs3.readSync(fd, headBuf, 0, headBuf.length, 0));
  } finally {
    fs3.closeSync(fd);
  }
  const field = (key) => {
    const m = head.match(new RegExp('"' + key + '":"((?:[^"\\\\]|\\\\.)*)"'));
    if (!m) return "";
    try {
      return JSON.parse('"' + m[1] + '"');
    } catch {
      return "";
    }
  };
  const needle = '"role":';
  let count = 0, pos = 0, carry = "";
  const chunk = Buffer.alloc(65536);
  const fd2 = fs3.openSync(full, "r");
  try {
    let n;
    while ((n = fs3.readSync(fd2, chunk, 0, chunk.length, pos)) > 0) {
      pos += n;
      const s = carry + chunk.toString("utf8", 0, n);
      let at = 0;
      while ((at = s.indexOf(needle, at)) >= 0) {
        count++;
        at += needle.length;
      }
      carry = s.slice(-(needle.length - 1));
    }
  } finally {
    fs3.closeSync(fd2);
  }
  return {
    id: field("id") || file.replace(/\.json$/, ""),
    cwd: field("cwd"),
    title: field("title"),
    agent: field("agent"),
    messageCount: count,
    mtimeMs: st.mtimeMs,
    file
  };
}
function listSessions(limit = 10) {
  try {
    return fs3.readdirSync(SESS_DIR).filter((f) => f.endsWith(".json")).map((f) => {
      try {
        return readSessionMeta(f);
      } catch {
        return null;
      }
    }).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
  } catch {
    return [];
  }
}
function findRecentSession(cwd) {
  try {
    const files = fs3.readdirSync(SESS_DIR).filter((f) => f.endsWith(".json")).map((f) => ({ f, mtimeMs: fs3.statSync(path3.join(SESS_DIR, f)).mtimeMs })).sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const { f } of files.slice(0, 60)) {
      try {
        const meta = readSessionMeta(f);
        if (meta.cwd === cwd) return meta;
      } catch {
      }
    }
  } catch {
  }
  return null;
}
function loadSession(id) {
  try {
    const s = JSON.parse(fs3.readFileSync(path3.join(SESS_DIR, String(id) + ".json"), "utf8"));
    if (!s || !Array.isArray(s.messages)) return null;
    s.messages = trimHistory(s.messages);
    s.messageCount = s.messages.length;
    return s;
  } catch {
    return null;
  }
}
function messageText(value) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
function renderSession(session, format = "md") {
  if (!session || !Array.isArray(session.messages)) throw new Error("invalid session");
  if (format === "json") {
    return JSON.stringify({ exportVersion: 1, exportedAt: (/* @__PURE__ */ new Date()).toISOString(), session }, null, 2) + "\n";
  }
  if (format !== "md") throw new Error("format must be md or json");
  const title = session.title || "ishcode session";
  const rows = [`# ${title}`, "", `- Working directory: ${session.cwd || ""}`, `- Session ID: ${session.id || ""}`, ""];
  for (const m of session.messages) {
    if (!m || !m.role) continue;
    const role = m.role === "tool" ? `Tool result${m.tool_call_id ? ` \xB7 ${m.tool_call_id}` : ""}` : m.role[0].toUpperCase() + m.role.slice(1);
    rows.push(`## ${role}`, "", messageText(m.content));
    for (const call of m.tool_calls || []) {
      const fn2 = call.function || {};
      rows.push("", `### Tool call: ${fn2.name || "unknown"}`, "", "```json", fn2.arguments || "{}", "```");
    }
    rows.push("");
  }
  return rows.join("\n").trimEnd() + "\n";
}
function exportSession(session, format = "md", destination) {
  if (!["md", "json"].includes(format)) throw new Error("format must be md or json");
  const dest = path3.resolve(process.cwd(), String(destination || `ishcode-session.${format}`).replace(/^~(?=$|\/)/, HOME));
  atomicPrivateWrite(dest, renderSession(session, format));
  return dest;
}

// src/agent.mjs
import fs7 from "node:fs";

// src/tools.mjs
import fs5 from "node:fs";
import path5 from "node:path";
import vm from "node:vm";
import http2 from "node:http";
import https2 from "node:https";
import { spawn } from "node:child_process";

// src/permissions.mjs
import fs4 from "node:fs";
import path4 from "node:path";
var DEFAULTS2 = {
  bash: { action: "shell", resource: (a) => a.command || "" },
  write: { action: "edit", resource: (a) => a.path || "" },
  edit: { action: "edit", resource: (a) => a.path || "" },
  read: { action: "read", resource: (a) => a.path || "" },
  glob: { action: "glob", resource: (a) => a.pattern || "" },
  grep: { action: "grep", resource: (a) => a.pattern || "" },
  webfetch: { action: "webfetch", resource: (a) => a.url || "" },
  subagent: { action: "subagent", resource: (a) => a.agent || "explore" }
};
var WILDCARD_CACHE = /* @__PURE__ */ new Map();
function wildcard(pattern, value) {
  let re = WILDCARD_CACHE.get(pattern);
  if (re === void 0) {
    let source = "";
    for (const ch of String(pattern)) {
      if (ch === "*") source += ".*";
      else if (ch === "?") source += ".";
      else source += "\\^$+?.()|[]{}".includes(ch) ? "\\" + ch : ch;
    }
    try {
      re = new RegExp("^" + source + "$", "s");
    } catch {
      re = null;
    }
    if (WILDCARD_CACHE.size > 500) WILDCARD_CACHE.clear();
    WILDCARD_CACHE.set(pattern, re);
  }
  try {
    return re ? re.test(String(value)) : false;
  } catch {
    return false;
  }
}
function matchRules(action, values, allowValues = values) {
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
  let decision = null;
  for (const rule of rules) {
    if (!rule || typeof rule !== "object") continue;
    if (typeof rule.action !== "string" || !wildcard(rule.action, action)) continue;
    if (typeof rule.resource !== "string" || !["allow", "ask", "deny"].includes(rule.effect)) continue;
    const candidates = rule.effect === "allow" ? allowValues : values;
    if (candidates.some((v) => wildcard(rule.resource, v))) decision = rule.effect;
  }
  return decision;
}
function permissionFor(action, resource = "", fallback = "ask") {
  return matchRules(action, [resource]) || fallback;
}
var RANK = { allow: 0, ask: 1, deny: 2 };
function shellPermission(rawCommand, fallback) {
  const command2 = String(rawCommand || "").slice(0, 2e4);
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
  const exact = rules.some((r) => r && r.effect === "allow" && r.resource === command2);
  const whole = matchRules("shell", [command2]);
  if (whole === "deny") return "deny";
  const inner = command2.split(/\n|;|&|\||`|\(|\)|\{|\}/).map((p) => p.replace(/\$$/, "").trim()).filter(Boolean);
  if (inner.some((part) => matchRules("shell", [part]) === "deny")) return "deny";
  const plain = command2.replace(/\d*>&\d+/g, "").replace(/\d*>\s*\/dev\/null/g, "");
  const parts = plain.split(/\n|;|&&|\|\||\||&/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 && !/[`>]|\$\(|<\(/.test(plain)) return whole || fallback;
  if (exact && whole === "allow") return "allow";
  let worst = "allow";
  for (const part of parts) {
    const d = matchRules("shell", [part]) || fallback;
    if (RANK[d] > RANK[worst]) worst = d;
  }
  if (/[`>]|\$\(|<\(/.test(plain) && RANK[fallback] > RANK[worst]) worst = fallback;
  return worst;
}
function realResolve(target) {
  let head = target;
  const tail = [];
  for (; ; ) {
    try {
      return path4.join(fs4.realpathSync(head), ...tail);
    } catch {
    }
    const up = path4.dirname(head);
    if (up === head) return target;
    tail.unshift(path4.basename(head));
    head = up;
  }
}
function isSecretPath(raw) {
  const abs = path4.resolve(process.cwd(), String(raw).replace(/^~(?=$|\/)/, HOME));
  const rel = path4.relative(realResolve(CFG_DIR), realResolve(abs));
  return rel !== ".." && !rel.startsWith(".." + path4.sep) && !path4.isAbsolute(rel);
}
function pathPermission(action, raw, fallback) {
  if (!raw) return permissionFor(action, raw, fallback);
  const abs = path4.resolve(process.cwd(), raw.replace(/^~(?=$|\/)/, HOME));
  const rel = path4.relative(process.cwd(), abs) || ".";
  const target = realResolve(abs);
  const realRel = path4.relative(realResolve(process.cwd()), target) || ".";
  const allowed = realRel === rel ? [rel, abs, target] : [realRel, target];
  return matchRules(action, [raw, rel, abs, realRel, target], allowed) || fallback;
}
function toolPermission(name, args = {}, mode = cfg.permission) {
  const spec = DEFAULTS2[name];
  if (spec) {
    const sensitive = ["bash", "write", "edit", "subagent", "webfetch"].includes(name);
    const fallback = sensitive ? mode === "auto" ? "allow" : "ask" : "allow";
    const resource = String(spec.resource(args));
    if (name === "bash") return /\.config\/+ishcode/.test(resource) ? "deny" : shellPermission(resource, fallback);
    if (["read", "write", "edit"].includes(name) && resource && isSecretPath(resource)) return "deny";
    if (["read", "write", "edit"].includes(name)) return pathPermission(spec.action, resource, fallback);
    return permissionFor(spec.action, resource, fallback);
  }
  if (name.startsWith("mcp_")) {
    return permissionFor(name, "*", mode === "auto" ? "allow" : "ask");
  }
  return "deny";
}
function validatePermissionRule(rule) {
  if (!rule || typeof rule !== "object") throw new Error("invalid permission rule");
  if (typeof rule.action !== "string" || !/^[a-z*?][a-z0-9_*?-]{0,63}$/i.test(rule.action)) throw new Error("invalid action");
  if (typeof rule.resource !== "string" || !rule.resource.trim() || rule.resource.length > 300) throw new Error("resource must be 1\u2013300 characters");
  if (!["allow", "ask", "deny"].includes(rule.effect)) throw new Error("effect must be allow, ask, or deny");
  return { action: rule.action, resource: rule.resource, effect: rule.effect };
}

// src/tools.mjs
var P = (p) => path5.resolve(process.cwd(), String(p).replace(/^~(?=$|\/)/, HOME));
var cap = (s, n = 2e4) => {
  const str = String(s == null ? "" : s);
  return str.length > n ? str.slice(0, n / 2) + "\n...[truncated]...\n" + str.slice(-n / 2) : str;
};
var isBinary = (buf) => buf.subarray(0, 512).includes(0);
var undoStack = [];
var undoBytes = 0;
function snap(f) {
  const ex = fs5.existsSync(f);
  let content = null, bytes = 0;
  if (ex) {
    if (fs5.statSync(f).size > 1e6) {
      undoStack.push({ f, skipped: true });
      return;
    }
    content = fs5.readFileSync(f, "utf8");
    bytes = Buffer.byteLength(content);
    if (bytes > 1e6) {
      undoStack.push({ f, skipped: true });
      return;
    }
  }
  undoStack.push({ f, existed: ex, content, mode: ex ? fs5.statSync(f).mode & 511 : null });
  undoBytes += bytes;
  while ((undoStack.length > LIMITS.MAX_SNAPSHOTS || undoBytes > LIMITS.MAX_SNAPSHOT_BYTES) && undoStack.length > 1) {
    const old = undoStack.shift();
    undoBytes -= old.content ? Buffer.byteLength(old.content) : 0;
  }
}
function writeAtomic(f, content, mode) {
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs5.writeFileSync(tmp, content, { mode: mode == null ? 438 : mode });
    if (mode != null) fs5.chmodSync(tmp, mode);
    fs5.renameSync(tmp, f);
  } catch (e) {
    try {
      fs5.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
function undo() {
  const s = undoStack.pop();
  if (!s) return null;
  if (s.content) undoBytes = Math.max(0, undoBytes - Buffer.byteLength(s.content));
  if (s.skipped) throw new Error(`cannot undo ${path5.relative(process.cwd(), s.f) || s.f}: it was over 1 MB, no snapshot kept`);
  if (s.existed) writeAtomic(s.f, s.content, s.mode);
  else {
    try {
      fs5.unlinkSync(s.f);
    } catch {
    }
  }
  return path5.relative(process.cwd(), s.f) || s.f;
}
function lineDiff(a, b) {
  const A = a.split("\n"), B = b.split("\n");
  let i = 0;
  while (i < A.length && i < B.length && A[i] === B[i]) i++;
  let j = 0;
  while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
  return { del: A.slice(i, A.length - j), add: B.slice(i, B.length - j), at: i + 1 };
}
function expandMentions(text) {
  const att = [];
  let extra = "";
  const seen = /* @__PURE__ */ new Set();
  let attachedChars = 0;
  const MAX_ATTACHED = 12e4, MAX_FILES = 8;
  for (const m of String(text || "").matchAll(/(?:^|\s)@([\w.\/~-]+)/g)) {
    if (att.length >= MAX_FILES || attachedChars >= MAX_ATTACHED) {
      att.push(`${m[1]} (skipped: attachment limit)`);
      continue;
    }
    const p = P(m[1]);
    if (seen.has(p)) continue;
    seen.add(p);
    try {
      const st = fs5.statSync(p);
      if (st.isFile() && st.size < 1e5) {
        const raw = fs5.readFileSync(p);
        if (isBinary(raw)) {
          att.push(`${m[1]} (skipped binary)`);
          continue;
        }
        const c = boundText(raw.toString("utf8"), 6e4);
        att.push(`${m[1]} (${c.split("\n").length} lines)`);
        extra += `

<file path="${m[1]}">
${c}
</file>`;
        attachedChars += c.length;
      }
    } catch {
    }
  }
  return { text: text + extra, attached: att };
}
var fn = (name, description, properties, required) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
var S = (d) => ({ type: "string", description: d });
var N = (d) => ({ type: "number", description: d });
var TOOLS = [
  fn("bash", "Run a shell command (sh). Returns combined stdout/stderr.", { command: S("command"), timeout: N("seconds, default 120") }, ["command"]),
  fn("read", "Read a file with line numbers, or list a directory.", { path: S("file or dir"), offset: N("start line (1-based)"), limit: N("max lines, default 2000") }, ["path"]),
  fn("write", "Create or overwrite a file.", { path: S("file"), content: S("full content") }, ["path", "content"]),
  fn("edit", "Replace exact text in a file. old_string must match exactly once unless replace_all.", { path: S("file"), old_string: S("text to find"), new_string: S("replacement"), replace_all: { type: "boolean" } }, ["path", "old_string", "new_string"]),
  fn("glob", "Find files by glob pattern like src/**/*.js.", { pattern: S("glob"), path: S("root dir, default cwd") }, ["pattern"]),
  fn("grep", "Search file contents with an extended regex.", { pattern: S("regex"), path: S("dir or file, default ."), include: S("filename glob, e.g. *.js") }, ["pattern"]),
  fn("webfetch", "Fetch a URL and return its text (HTML stripped).", { url: S("http(s) url") }, ["url"]),
  fn("subagent", "Ask a read-only Plan or Explore agent to investigate a focused task in fresh context. The child cannot edit files or start nested agents.", { task: S("focused investigation or planning prompt"), agent: { type: "string", enum: ["plan", "explore"], description: "role for the child; defaults to explore" } }, ["task"])
];
function toolsForAgent(agent = "build", mcpTools = []) {
  const role = ["build", "plan", "explore"].includes(agent) ? agent : "build";
  if (role === "build") return [...TOOLS.filter((t) => t.function.name !== "subagent"), TOOLS.find((t) => t.function.name === "subagent"), ...mcpTools];
  const readOnly = /* @__PURE__ */ new Set(["read", "glob", "grep", "webfetch"]);
  return TOOLS.filter((t) => readOnly.has(t.function.name));
}
function run(cmd, args, signal, timeout = 120) {
  return new Promise((res) => {
    if (signal && signal.aborted) {
      res({ ok: false, code: 130, text: "[aborted]" });
      return;
    }
    let done = false;
    const p = spawn(cmd, args, { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    let buf = "", timedOut = false, grace = null, killedForMemory = false;
    const MAX_RUN_BUF = 6e5;
    const add = (d) => {
      if (buf.length + d.length > MAX_RUN_BUF) {
        const keep = MAX_RUN_BUF - d.length;
        if (keep > 0) buf = (buf.slice(0, Math.floor(keep / 2)) + d + buf.slice(-Math.ceil(keep / 2))).slice(-MAX_RUN_BUF);
        else buf = d.slice(-MAX_RUN_BUF);
        killedForMemory = true;
        kill();
        return;
      }
      buf += d;
    };
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", add);
    p.stderr.on("data", add);
    const kill = () => {
      try {
        if (process.platform !== "win32" && p.pid) process.kill(-p.pid, "SIGKILL");
        else p.kill("SIGKILL");
      } catch {
        try {
          p.kill("SIGKILL");
        } catch {
        }
      }
    };
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      clearTimeout(grace);
      if (signal) signal.removeEventListener("abort", kill);
      res(r);
    };
    const result = (code) => ({ ok: code === 0 && !timedOut, code, text: cap(buf) + (timedOut ? "\n[timeout]" : "") + (killedForMemory ? "\n[output limit exceeded; killed]" : "") });
    const secs = Math.min(3600, Math.max(1, Number(timeout) || 120));
    const t = setTimeout(() => {
      timedOut = true;
      kill();
    }, secs * 1e3);
    if (signal) signal.addEventListener("abort", kill, { once: true });
    p.on("error", (e) => finish({ ok: false, text: "Error: " + e.message }));
    p.on("close", (code) => finish(result(code)));
    p.on("exit", (code) => {
      grace = setTimeout(() => {
        p.stdout.destroy();
        p.stderr.destroy();
        finish(result(code));
      }, 500);
    });
  });
}
function globRe(g) {
  let r = "";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") {
          i++;
          r += "(?:.*/)?";
        } else r += ".*";
      } else r += "[^/]*";
    } else if (ch === "?") r += "[^/]";
    else r += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + r + "$");
}
function walk(root, re, acc, rel = "", max = 300, depth = 0) {
  if (acc.length >= max || depth > 24) return;
  let ents;
  try {
    ents = fs5.readdirSync(path5.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (acc.length >= max) return;
    if (e.name === ".git" || e.name === "node_modules") continue;
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) walk(root, re, acc, r, max, depth + 1);
    else if (re.test(r)) acc.push(r);
  }
}
function listDir(f, max = 500) {
  if (fs5.opendirSync) {
    const names2 = [];
    let dir;
    try {
      dir = fs5.opendirSync(f);
    } catch (e) {
      return { names: names2, error: e };
    }
    try {
      let ent;
      while (names2.length < max && (ent = dir.readSync())) names2.push(ent.name + (ent.isDirectory() ? "/" : ""));
    } finally {
      try {
        dir.closeSync();
      } catch {
      }
    }
    return { names: names2, truncated: names2.length >= max };
  }
  const names = fs5.readdirSync(f, { withFileTypes: true }).slice(0, max).map((e) => e.name + (e.isDirectory() ? "/" : ""));
  return { names, truncated: names.length >= max };
}
function readLines(raw, off, lim, maxChars = 3e4) {
  let lineStart = 0, total = 0, text = "", emitted = 0, readEnd = false;
  for (let i = 0; i <= raw.length; i++) {
    if (i < raw.length && raw[i] !== 10) continue;
    if (i < raw.length || i > lineStart) total++;
    if (total >= off && emitted < lim && !readEnd) {
      const add = (text ? "\n" : "") + String(total).padStart(5) + "	" + raw.toString("utf8", lineStart, i);
      if (text.length + add.length > maxChars) {
        readEnd = true;
        text += "\n...[output truncated]";
      } else {
        text += add;
        emitted++;
      }
    }
    lineStart = i + 1;
  }
  return { text, total, end: off - 1 + emitted, readEnd };
}
var matchScript = new vm.Script("out = []; for (let i = 0; i < lines.length && out.length < max; i++) if (re.test(lines[i])) out.push(i);");
function matchLines(re, lines, max, ms) {
  const box = { re, lines, max, out: [] };
  matchScript.runInNewContext(box, { timeout: ms });
  return box.out;
}
function searchFiles(files, { relFor, re, signal }) {
  let budget = 5e3;
  const hits = [];
  let chars = 0;
  for (const f of files) {
    if (signal && signal.aborted) break;
    if (hits.length >= 200 || chars >= 6e4) break;
    let raw;
    try {
      const fst = fs5.statSync(f);
      if (fst.size > 2e6) continue;
      raw = fs5.readFileSync(f);
    } catch {
      continue;
    }
    if (isBinary(raw)) continue;
    const lines = raw.toString("utf8").split("\n");
    const rel = relFor(f);
    let found;
    const t0 = Date.now();
    try {
      found = matchLines(re, lines, 200 - hits.length, Math.max(1, budget));
    } catch {
      hits.push("[search timed out; use a simpler pattern or a narrower path]");
      break;
    }
    budget -= Date.now() - t0;
    for (const i of found) {
      const hit = `${rel}:${i + 1}:${lines[i].slice(0, 500)}`;
      hits.push(hit);
      chars += hit.length;
      if (chars >= 6e4) break;
    }
  }
  if (hits.length >= 200) hits.push("[stopped at 200 matches; narrow the pattern or path]");
  else if (chars >= 6e4) hits.push("[stopped at output limit; narrow the pattern or path]");
  return hits.length ? hits.join("\n") : "no matches";
}
function pureGrep(pattern, targetPath, include, signal) {
  if (typeof pattern !== "string") return "Error: pattern must be a string";
  if (pattern.length > 500) return "Error: pattern too long (max 500 characters)";
  let re;
  try {
    re = new RegExp(pattern, "i");
  } catch (e) {
    return "Error: invalid regex: " + e.message;
  }
  const base = P(targetPath || ".");
  const incRe = include ? globRe(include) : null;
  const files = [];
  const st = fs5.statSync(base);
  if (st.isFile()) files.push(base);
  else {
    const rels = [];
    walk(base, /.*/, rels, "", 2e3);
    for (const r of rels) {
      if (incRe && !incRe.test(path5.basename(r)) && !incRe.test(r)) continue;
      files.push(path5.join(base, r));
    }
  }
  const rules = Array.isArray(cfg.permissionRules) && cfg.permissionRules.length;
  const readable = files.filter((f) => rules ? toolPermission("read", { path: f }) === "allow" : !isSecretPath(f));
  let text = searchFiles(readable, { relFor: (f) => st.isFile() ? targetPath || f : path5.relative(base, f), re, signal });
  if (readable.length < files.length) text += `
[${files.length - readable.length} file(s) skipped by read rules]`;
  if (!st.isFile() && files.length >= 2e3) text += "\n[only the first 2000 files were searched]";
  return text;
}
function readRange(f, off, lim, maxChars = 3e4) {
  const fd = fs5.openSync(f, "r");
  try {
    const buf = Buffer.alloc(65536);
    let pos = 0, line = 1, emitted = 0, text = "", parts = [], len = 0, n;
    const flush = () => {
      const row = String(line).padStart(5) + "	" + Buffer.concat(parts).toString("utf8");
      if (text.length + row.length >= maxChars) return false;
      text += (text ? "\n" : "") + row;
      emitted++;
      parts = [];
      len = 0;
      return true;
    };
    const keep = (a, b) => {
      if (line < off || len >= maxChars) return;
      const piece = Buffer.from(buf.slice(a, Math.min(b, a + maxChars - len)));
      parts.push(piece);
      len += piece.length;
    };
    let full = false;
    while (!full && emitted < lim && (n = fs5.readSync(fd, buf, 0, buf.length, pos)) > 0) {
      if (pos === 0 && isBinary(buf.subarray(0, n))) return null;
      pos += n;
      let start = 0;
      for (let i = 0; i < n && emitted < lim; i++) {
        if (buf[i] !== 10) continue;
        keep(start, i);
        start = i + 1;
        if (line >= off && !flush()) {
          full = true;
          break;
        }
        line++;
      }
      if (!full && emitted < lim) keep(start, n);
    }
    if (!full && emitted < lim && len) flush();
    return { text, end: off - 1 + emitted };
  } finally {
    fs5.closeSync(fd);
  }
}
function fetchText(url, depth = 0, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      reject(e);
      return;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      reject(new Error("unsupported protocol: " + u.protocol));
      return;
    }
    const req = libGet(u);
    const { finish, cleanup } = wire(req, {
      signal,
      timeoutMs: 2e4,
      maxMs: 6e4,
      settle: (err, val) => err ? reject(err) : resolve(val)
    });
    req.on("error", (err) => finish(err));
    req.on("response", (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 4) {
        res.resume();
        cleanup();
        const next = new URL(res.headers.location, u);
        if (next.hostname !== u.hostname) {
          resolve({ status: res.statusCode, body: `Redirects to another host: ${next.href}` });
          return;
        }
        resolve(fetchText(next.href, depth + 1, signal));
        return;
      }
      let b = "", truncated = false;
      res.setEncoding("utf8");
      const limit = LIMITS.MAX_WEB_BODY;
      res.on("data", (d) => {
        if (b.length + d.length > limit) {
          b += d.slice(0, Math.max(0, limit - b.length));
          truncated = true;
          res.destroy();
          finish(null, { status: res.statusCode, body: b });
          return;
        }
        b += d;
      });
      res.on("end", () => finish(null, { status: res.statusCode, body: b, truncated }));
      res.on("error", (err) => finish(err));
    });
  });
}
function libGet(u) {
  const lib = u.protocol === "http:" ? http2 : https2;
  return lib.get(u, { headers: { "User-Agent": `ishcode/${VERSION}`, Accept: "text/html,text/plain,*/*" } });
}
var htmlText = (b) => /<html|<body|<!doctype/i.test(b) ? b.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim() : b;
async function execTool(name, a, signal) {
  try {
    switch (name) {
      case "bash": {
        const r = await run("sh", ["-c", a.command], signal, a.timeout || 120);
        return { ok: r.ok, text: r.text + (r.code ? `
[exit ${r.code}]` : "") };
      }
      case "read": {
        const f = P(a.path);
        const st = fs5.statSync(f);
        if (st.isDirectory()) {
          const d = listDir(f);
          return { ok: true, text: cap(d.names.join("\n"), 3e4) + (d.truncated ? "\n[only the first 500 entries were listed]" : "") };
        }
        const off = Math.max(1, Math.floor(Number(a.offset) || 1));
        const lim = Math.min(5e3, Math.max(1, Math.floor(Number(a.limit) || 2e3)));
        if (st.size > 2e6) {
          const big = readRange(f, off, lim);
          if (!big) return { ok: false, text: "Error: refusing to display a binary file" };
          return { ok: true, text: `${big.text}
[large file: showed lines ${off}-${big.end}; use offset ${big.end + 1} for more]` };
        }
        const raw = fs5.readFileSync(f);
        if (isBinary(raw)) return { ok: false, text: "Error: refusing to display a binary file" };
        const r = readLines(raw, off, lim);
        const more = r.end < r.total ? `
[lines ${off}-${r.end} of ${r.total}; use offset ${r.end + 1} for more]` : "";
        return { ok: true, text: r.text + more };
      }
      case "write": {
        if (signal && signal.aborted) return { ok: false, text: "[aborted]" };
        if (typeof a.content !== "string") return { ok: false, text: "Error: content must be a string" };
        const f = P(a.path);
        const had = fs5.existsSync(f);
        if (had && fs5.lstatSync(f).isSymbolicLink()) return { ok: false, text: "Error: refusing to overwrite a symbolic link" };
        if (had && fs5.statSync(f).size > 2e6) return { ok: false, text: "Error: refusing to replace files over 2 MB; use shell tools instead" };
        if (had && fs5.statSync(f).isFile() && isBinary(fs5.readFileSync(f).subarray(0, 512))) return { ok: false, text: "Error: refusing to overwrite a binary file" };
        const old = had ? fs5.readFileSync(f, "utf8") : "";
        const mode = had ? fs5.statSync(f).mode & 511 : null;
        snap(f);
        fs5.mkdirSync(path5.dirname(f), { recursive: true });
        writeAtomic(f, a.content, mode);
        return { ok: true, text: `wrote ${Buffer.byteLength(a.content)} bytes to ${a.path}`, diff: had ? lineDiff(boundText(old, 1e5), boundText(a.content, 1e5)) : { del: [], add: boundText(a.content, 2e4).split("\n"), at: 1, isNew: true } };
      }
      case "edit": {
        if (signal && signal.aborted) return { ok: false, text: "[aborted]" };
        if (typeof a.old_string !== "string" || typeof a.new_string !== "string") return { ok: false, text: "Error: old_string and new_string must be strings" };
        const f = P(a.path);
        if (fs5.lstatSync(f).isSymbolicLink()) return { ok: false, text: "Error: refusing to edit a symbolic link" };
        if (fs5.statSync(f).size > 2e6) return { ok: false, text: "Error: file exceeds 2 MB; use shell tools instead" };
        const raw = fs5.readFileSync(f);
        if (isBinary(raw.subarray(0, 512))) return { ok: false, text: "Error: refusing to edit a binary file" };
        const t = raw.toString("utf8");
        const n = a.old_string ? t.split(a.old_string).length - 1 : 0;
        if (n === 0) return { ok: false, text: "Error: old_string not found" };
        if (n > 1 && !a.replace_all) return { ok: false, text: `Error: old_string matches ${n} times; add context or set replace_all` };
        const updated = t.split(a.old_string).join(a.new_string);
        const mode = fs5.statSync(f).mode & 511;
        snap(f);
        writeAtomic(f, updated, mode);
        return { ok: true, text: `edited ${a.path} (${n} replacement${n > 1 ? "s" : ""})`, diff: lineDiff(boundText(t, 1e5), boundText(updated, 1e5)) };
      }
      case "glob": {
        const acc = [];
        walk(P(a.path || "."), globRe(a.pattern), acc);
        return { ok: true, text: (acc.join("\n") || "no matches") + (acc.length >= 300 ? "\n[stopped at 300 matches]" : "") };
      }
      case "grep": {
        return { ok: true, text: pureGrep(a.pattern, a.path, a.include, signal) };
      }
      case "webfetch": {
        const r = await fetchText(a.url, 0, signal);
        return { ok: r.status < 400, text: cap(`[${r.status}]
` + htmlText(r.body), 15e3) + (r.truncated ? "\n[page truncated]" : "") };
      }
      default:
        return { ok: false, text: "Error: unknown tool " + name };
    }
  } catch (e) {
    return { ok: false, text: "Error: " + e.message };
  }
}
var toolLabel = (n, a) => ({ bash: a.command, read: a.path, write: a.path, edit: a.path, glob: a.pattern, grep: a.pattern + (a.path ? " " + a.path : ""), webfetch: a.url })[n] || "";

// src/mcp.mjs
import fs6 from "node:fs";
import { spawn as spawn2 } from "node:child_process";
var runtimes = /* @__PURE__ */ new Map();
var toolIndex = /* @__PURE__ */ new Map();
var loaded = false;
var definitions = [];
var failures = [];
var configuredNames = [];
var MAX_SERVERS = 16;
var MAX_TOOLS = 64;
var REQUEST_TIMEOUT = 6e4;
function readConfig(configPath = MCP_FILE) {
  let parsed;
  try {
    parsed = JSON.parse(fs6.readFileSync(configPath, "utf8"));
    try {
      fs6.chmodSync(configPath, 384);
    } catch {
    }
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw new Error(`cannot read MCP config ${configPath}: ${e.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("MCP config must be a JSON object");
  const servers = parsed.servers || {};
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw new Error('MCP config "servers" must be an object');
  return servers;
}
var safeName = (value) => String(value).replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "tool";
function serverEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/(API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)) env[key] = value;
  }
  return { ...env, ...extra };
}
var StdioClient = class {
  constructor(name, spec) {
    this.name = name;
    this.child = spawn2(spec.command, spec.args || [], {
      cwd: spec.cwd || process.cwd(),
      env: serverEnv(spec.env || {}),
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.pending = /* @__PURE__ */ new Map();
    this.buffer = "";
    this.nextId = 1;
    this.closed = false;
    this.stderr = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.onData(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4e3);
      if (this.stderr.length > 8e3) this.stderr = this.stderr.slice(-4e3);
    });
    this.child.on("error", (error) => this.failAll(error));
    this.child.on("close", (code) => {
      this.closed = true;
      this.failAll(new Error(`MCP server ${this.name} exited (${code})${this.stderr ? ": " + this.stderr.trim() : ""}`));
    });
  }
  onData(chunk) {
    if (this.buffer.length + chunk.length > LIMITS.MAX_MCP_BUF) {
      this.buffer = "";
      this.failAll(new Error(`MCP server ${this.name} sent too much buffered output`));
      this.child.kill();
      return;
    }
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      if (line.length > LIMITS.MAX_MCP_BUF) {
        this.buffer = "";
        this.failAll(new Error(`MCP server ${this.name} sent an oversized line`));
        this.child.kill();
        return;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id == null) continue;
      const waiter = this.pending.get(String(message.id));
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      this.pending.delete(String(message.id));
      if (message.error) waiter.reject(new Error(message.error.message || boundText(JSON.stringify(message.error), 300)));
      else waiter.resolve(message.result || {});
    }
    if (this.buffer.length > LIMITS.MAX_MCP_BUF) {
      this.buffer = "";
      this.failAll(new Error(`MCP server ${this.name} sent too much buffered output`));
      this.child.kill();
    }
  }
  failAll(error) {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }
  async waitForSpawn() {
    if (this.closed) throw new Error(`MCP server ${this.name} is not running`);
    await new Promise((resolve, reject) => {
      const onSpawn = () => {
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        this.child.removeListener("spawn", onSpawn);
        this.child.removeListener("error", onError);
      };
      this.child.once("spawn", onSpawn);
      this.child.once("error", onError);
    });
  }
  request(method, params = {}, signal = null) {
    if (this.closed) return Promise.reject(new Error(`MCP server ${this.name} is closed`));
    if (signal && signal.aborted) return Promise.reject(new Error("aborted"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const key = String(id);
      const onAbort = () => {
        const waiter = this.pending.get(key);
        if (!waiter) return;
        clearTimeout(waiter.timer);
        this.pending.delete(key);
        reject(new Error("aborted"));
      };
      const timer = setTimeout(() => {
        this.pending.delete(key);
        if (signal) signal.removeEventListener("abort", onAbort);
        reject(new Error(`MCP ${method} timed out after ${REQUEST_TIMEOUT / 1e3}s`));
      }, REQUEST_TIMEOUT);
      this.pending.set(key, {
        timer,
        resolve: (value) => {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (error) => {
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(error);
        }
      });
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(key);
        if (signal) signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    });
  }
  notify(method, params = {}) {
    if (this.closed) return;
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
    }
  }
  async initialize() {
    await this.waitForSpawn();
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "ishcode", version: VERSION }
    });
    this.notify("notifications/initialized");
  }
  close(force = false) {
    if (this.closed) return;
    this.failAll(new Error(`MCP server ${this.name} disconnected`));
    try {
      this.child.stdin.end();
    } catch {
    }
    const child = this.child;
    if (force) {
      try {
        child.kill();
      } catch {
      }
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
      }
    }, 500);
    if (timer.unref) timer.unref();
  }
};
function normalizeSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return { type: "object", properties: {} };
  let result;
  try {
    result = JSON.parse(JSON.stringify(schema));
  } catch {
    return { type: "object", properties: {} };
  }
  if (JSON.stringify(result).length > LIMITS.MAX_MCP_SCHEMA) return { type: "object", properties: {} };
  if (!result.type) result.type = "object";
  if (result.type === "object" && (!result.properties || typeof result.properties !== "object")) result.properties = {};
  return result;
}
async function getMcpTools(force = false, configPath = MCP_FILE) {
  if (loaded && !force) return definitions;
  if (force) closeMcp();
  loaded = true;
  definitions = [];
  toolIndex.clear();
  failures = [];
  let servers;
  try {
    servers = readConfig(configPath);
  } catch (error) {
    failures.push(error.message);
    return definitions;
  }
  const entries = Object.entries(servers).slice(0, MAX_SERVERS);
  configuredNames = entries.map(([name]) => name);
  for (const [serverName, spec] of entries) {
    if (!spec || typeof spec.command !== "string" || !spec.command.trim() || !Array.isArray(spec.args || []) || !(spec.args || []).every((x) => typeof x === "string") || spec.env != null && (typeof spec.env !== "object" || Array.isArray(spec.env) || !Object.values(spec.env).every((x) => typeof x === "string"))) {
      failures.push(`${serverName}: expected { command: string, args?: string[] }`);
      continue;
    }
    try {
      let client = runtimes.get(serverName);
      if (!client || client.closed) {
        client = new StdioClient(serverName, spec);
        runtimes.set(serverName, client);
        await client.initialize();
      }
      const listed = await client.request("tools/list", {});
      for (const tool of listed.tools || []) {
        if (definitions.length >= MAX_TOOLS) break;
        if (!tool || typeof tool.name !== "string") continue;
        const exposedName = `mcp_${safeName(serverName)}_${safeName(tool.name)}`;
        if (toolIndex.has(exposedName)) {
          failures.push(`${serverName}/${tool.name}: duplicate normalized tool name`);
          continue;
        }
        const schema = normalizeSchema(tool.inputSchema || tool.input_schema);
        definitions.push({
          type: "function",
          function: {
            name: exposedName,
            description: `[MCP ${serverName}] ${String(tool.description || tool.name).slice(0, 1e3)}`,
            parameters: schema
          }
        });
        toolIndex.set(exposedName, { client, serverName, toolName: tool.name });
      }
    } catch (error) {
      failures.push(`${serverName}: ${error.message}`);
      const client = runtimes.get(serverName);
      if (client) {
        client.close();
        runtimes.delete(serverName);
      }
    }
  }
  return definitions;
}
function isMcpTool(name) {
  return toolIndex.has(name);
}
async function callMcpTool(name, args, signal) {
  const info = toolIndex.get(name);
  if (!info) return { ok: false, text: "Error: MCP tool is no longer available; run /mcp reload" };
  try {
    const result = await info.client.request("tools/call", { name: info.toolName, arguments: args || {} }, signal);
    const blocks = Array.isArray(result.content) ? result.content.slice(0, 100) : [];
    let text = "";
    for (const block of blocks) {
      if (text.length >= 3e4) break;
      const part = block && block.type === "text" ? String(block.text || "").slice(0, 3e4) : `[${block && block.type || "content"} result omitted]`;
      text += (text ? "\n" : "") + part;
    }
    const bounded = text.length > 3e4 ? text.slice(0, 3e4) + "\n...[MCP output truncated]" : text;
    return { ok: !result.isError, text: bounded || "(no text output)" };
  } catch (error) {
    return { ok: false, text: `MCP ${info.serverName}/${info.toolName}: ${error.message}` };
  }
}
function mcpStatus() {
  return { configured: runtimes.size, servers: [...configuredNames], tools: definitions.length, failures: [...failures], configPath: MCP_FILE };
}
function closeMcp(force = false) {
  for (const client of runtimes.values()) client.close(force);
  runtimes.clear();
  toolIndex.clear();
  definitions = [];
  configuredNames = [];
  failures = [];
  loaded = false;
}
process.once("exit", () => closeMcp(true));

// src/agent.mjs
var ask = (q, signal) => new Promise((resolve, reject) => {
  if (!state.rl) {
    reject(new Error("interactive input unavailable"));
    return;
  }
  if (signal && signal.aborted) {
    reject(new Error("aborted"));
    return;
  }
  let settled = false;
  const done = (err, ans) => {
    if (settled) return;
    settled = true;
    if (signal) signal.removeEventListener("abort", onAbort);
    err ? reject(err) : resolve(ans);
  };
  const onAbort = () => done(new Error("aborted"));
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  try {
    const opts = process.versions.node.split(".")[0] >= 17 ? { signal } : void 0;
    state.rl.question(q, opts, (ans) => done(null, ans));
  } catch (e) {
    done(e);
  }
});
var abortableSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) {
    reject(new Error("aborted"));
    return;
  }
  const onAbort = () => {
    clearTimeout(t);
    reject(new Error("aborted"));
  };
  const t = setTimeout(() => {
    if (signal) signal.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
});
function recordToolOutput(name, label, ok, text, diff) {
  const entry = {
    name,
    label,
    ok,
    text: (text || "").slice(0, 2e4),
    diff: diff ? {
      isNew: !!diff.isNew,
      at: diff.at,
      del: (diff.del || []).slice(0, 400).map((l) => String(l).slice(0, 500)),
      add: (diff.add || []).slice(0, 400).map((l) => String(l).slice(0, 500))
    } : null,
    at: Date.now()
  };
  state.toolOutputs.unshift(entry);
  if (state.toolOutputs.length > 20) state.toolOutputs.length = 20;
  return 1;
}
function readHead(file, max) {
  let fd;
  try {
    fd = fs7.openSync(file, "r");
    const b = Buffer.alloc(max);
    return b.toString("utf8", 0, fs7.readSync(fd, b, 0, max, 0));
  } catch {
    return "";
  } finally {
    if (fd != null) {
      try {
        fs7.closeSync(fd);
      } catch {
      }
    }
  }
}
function system() {
  const agent = state.session && state.session.agent || "build";
  const role = agent === "plan" ? "You are in Plan mode. Inspect the project and produce a concise, actionable implementation plan. You are read-only: do not claim to make edits or run commands that modify files." : agent === "explore" ? "You are in Explore mode. Search and read the project to answer the question accurately. Stay read-only and report relevant paths and findings." : "You are in Build mode. Implement the requested change, verify it, and report what changed. For independent codebase analysis, you may delegate a focused read-only task to a Plan or Explore subagent.";
  let s = `You are ishcode, a terse terminal coding agent. ${role} You run inside iSH (Alpine Linux, i686, emulated, slow, little RAM) on an iPhone, and the user types on a phone keyboard, so keep replies short and action-oriented. Use tools to inspect and change files instead of guessing. Prefer small targeted commands (busybox userland; avoid heavy builds or installs unless asked). Read a file before editing it. Never dump large outputs. Working directory: ${process.cwd()}. Date: ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.`;
  for (const f of ["AGENTS.md", "CLAUDE.md"]) {
    const text = readHead(f, 8e3);
    if (text) {
      s += `

# ${f}
` + text;
      break;
    }
  }
  return s;
}
function buildMessages() {
  const m = repairHistory(trimHistory(state.session.messages));
  const sys = { role: "system", content: system() };
  const budget = LIMITS.MAX_REQUEST_CHARS - sys.content.length;
  let used = 0;
  for (const x of m) used += (x.role || "").length + (typeof x.content === "string" ? x.content.length : 0) + (x.tool_calls ? x.tool_calls.reduce((n, t) => n + (t.function && t.function.arguments || "").length, 0) : 0);
  const outMsgs = [];
  for (const x of m) {
    let item = x;
    if (x.role === "tool" && typeof x.content === "string" && x.content.length > 1500 && used > budget) {
      const keep = Math.max(300, Math.min(1500, x.content.length - (used - budget)));
      const shorter = x.content.slice(0, keep) + "\n...[old output trimmed]";
      used -= x.content.length - shorter.length;
      item = { ...x, content: shorter };
    }
    outMsgs.push(item);
  }
  while (outMsgs.length > 2 && used > budget) {
    const first = outMsgs.shift();
    used -= (first.role || "").length + (typeof first.content === "string" ? first.content.length : 0) + (first.tool_calls ? first.tool_calls.reduce((n, t) => n + (t.function && t.function.arguments || "").length, 0) : 0);
    while (outMsgs.length && outMsgs[0].role === "tool") {
      const t = outMsgs.shift();
      used -= (t.role || "").length + (typeof t.content === "string" ? t.content.length : 0);
    }
  }
  if (!outMsgs.some((x) => x.role === "user")) outMsgs.unshift({ role: "user", content: "[Earlier conversation trimmed to fit device memory]" });
  return [sys, ...outMsgs];
}
async function runSubagent(args, signal) {
  if (state.subagentDepth >= 1) return { ok: false, text: "Subagents cannot start nested subagents" };
  if (memPressure() === "critical") return { ok: false, text: "Subagent unavailable: device memory is low" };
  const task = String(args.task || "").trim();
  if (!task) return { ok: false, text: "Subagent task must not be empty" };
  const agent = args.agent === "plan" ? "plan" : "explore";
  const parentSession = state.session, parentCtx = state.lastCtx, parentDepth = state.subagentDepth;
  const oldCwd = process.cwd();
  const child = { id: Date.now().toString(36) + "-child", cwd: parentSession.cwd || oldCwd, title: `${agent}: ${task.slice(0, 48)}`, agent, messages: [{ role: "user", content: task.slice(0, 12e3) }] };
  state.session = child;
  state.lastCtx = 0;
  state.subagentDepth = parentDepth + 1;
  try {
    if (child.cwd !== oldCwd) process.chdir(child.cwd);
  } catch {
  }
  setQuiet(true);
  try {
    await runTurn(signal);
    const last = child.messages[child.messages.length - 1];
    return { ok: !!last && last.role === "assistant", text: last && last.role === "assistant" ? String(last.content || "").slice(0, 12e3) : "Subagent returned no final response" };
  } catch (error) {
    return { ok: false, text: `Subagent failed: ${error.message}` };
  } finally {
    setQuiet(false);
    try {
      if (process.cwd() !== oldCwd) process.chdir(oldCwd);
    } catch {
    }
    state.session = parentSession;
    state.lastCtx = parentCtx;
    state.subagentDepth = parentDepth;
  }
}
var REQUEST_MARK = "\n\n[Current request, verbatim]\n";
function shedHistory(targetChars) {
  const s = state.session;
  if (!s || !Array.isArray(s.messages) || s.messages.length < 3) return false;
  const before = s.messages.length;
  s.messages = trimHistory(s.messages, { maxMsgs: Math.max(4, Math.floor(LIMITS.MAX_HISTORY_MSGS / 2)), maxChars: targetChars });
  s.messageCount = s.messages.length;
  return s.messages.length < before;
}
async function compact(signal) {
  const m = state.session.messages;
  const users = m.map((x, i) => x.role === "user" ? i : -1).filter((i) => i >= 0);
  let cut = users.length >= 3 ? users[users.length - 2] : users[users.length - 1];
  const steps = m.map((x, i) => x.tool_calls ? i : -1).filter((i) => i > (cut || 0));
  if (steps.length > 2) cut = steps[steps.length - 2];
  if (cut == null || cut <= 0) {
    shedHistory(LIMITS.MAX_HISTORY_CHARS / 2);
    return false;
  }
  let transcript = "", lines = 0;
  for (let i = cut - 1; i >= 0 && transcript.length < 6e4; i--) {
    const x = m[i];
    let part = `[${x.role}] ` + (typeof x.content === "string" ? x.content : "");
    if (x.tool_calls) part += " tool_calls: " + x.tool_calls.map((t) => t.function.name + " " + t.function.arguments).join("; ");
    if (part.length > 4e3) part = part.slice(0, 4e3) + "...";
    if (transcript.length + part.length > 6e4) part = part.slice(0, 6e4 - transcript.length);
    transcript = part + "\n" + transcript;
    lines++;
  }
  let summary = "";
  try {
    await chatStream({ model: cfg.model, stream: true, messages: [
      { role: "system", content: "Summarize this coding-session transcript for your own future context. Keep goals, decisions, files touched, commands run, current state and open TODOs. Dense, under 400 words." },
      { role: "user", content: transcript }
    ] }, signal, (j) => {
      if (j.error) throw new Error(j.error.message || boundText(JSON.stringify(j.error), 300));
      const d = j.choices && j.choices[0] && j.choices[0].delta;
      if (d && typeof d.content === "string") summary += d.content;
      if (summary.length > 12e3) summary = boundText(summary, 8e3);
    });
  } catch (e) {
    if (e.message === "aborted") throw e;
    shedHistory(LIMITS.MAX_HISTORY_CHARS / 2);
    return false;
  }
  if (!summary.trim()) return false;
  summary = boundText(summary.trim(), 8e3);
  const head = { role: "user", content: "[Summary of earlier conversation]\n" + summary };
  const tail = m.slice(cut);
  if (tail[0].role === "user") state.session.messages = [head, { role: "assistant", content: "Got it. Continuing." }, ...tail];
  else {
    const asked = m.slice(0, cut).filter((x) => x.role === "user").pop();
    if (asked) {
      const text = String(asked.content), at = text.indexOf(REQUEST_MARK);
      head.content += REQUEST_MARK + (at >= 0 ? text.slice(at + REQUEST_MARK.length) : text.slice(0, 4e3));
    }
    state.session.messages = [head, ...tail];
  }
  trimSession();
  state.lastCtx = 0;
  return true;
}
function approvalPreview(name, a, label) {
  const lines = (value, mark) => {
    const all = String(value == null ? "" : value).slice(0, 2e4).split("\n");
    const shown = all.slice(0, 12).map((l) => mark + l.slice(0, 300));
    if (all.length > 12) shown.push(`${mark}... +${all.length - 12} more lines`);
    return shown.join("\n");
  };
  let text = "";
  if (name === "bash") text = String(a.command || "").slice(0, 1e4) === label ? "" : String(a.command || "").slice(0, 1e4);
  else if (name === "write") text = lines(a.content, "+ ");
  else if (name === "edit") text = lines(a.old_string, "- ") + "\n" + lines(a.new_string, "+ ") + (a.replace_all ? "\n(all matches)" : "");
  else if (name === "subagent") text = String(a.task || "").slice(0, 1e4);
  else if (name.startsWith("mcp_")) text = JSON.stringify(boundText(JSON.stringify(a), 1e4));
  else if (toolLabel(name, a) !== label) text = toolLabel(name, a);
  return safeTerminal(cap(text, 3e3));
}
async function authorize(name, a, label, availableNames, agent, signal) {
  if (!availableNames.has(name)) return { ok: false, text: `Permission denied: ${name} is not available to the ${agent} agent` };
  let scope = name;
  if (name === "webfetch") {
    try {
      scope += ":" + new URL(a.url).host;
    } catch {
      scope += ":" + a.url;
    }
  }
  const grant = `${state.session.id}:${scope}`;
  const decision = toolPermission(name, a, state.grants.has(grant) ? "auto" : cfg.permission);
  if (decision === "deny") return { ok: false, text: `Permission denied by policy for ${name}` };
  if (decision !== "ask") return null;
  if (!state.rl) return { ok: false, text: "Permission requires interactive approval; configure an allow rule or run interactively" };
  const preview = approvalPreview(name, a, label);
  if (preview) preview.split("\n").forEach((l) => process.stdout.write(`   ${l}
`));
  const typed = (await ask(` ${amber("allow")} ${amber(name)} ${dim("[Y/n/a=always]")} `, signal)).trim();
  const ans = typed.toLowerCase();
  if (ans === "a" || ans === "always") state.grants.add(grant);
  else if (ans === "n" || ans === "no") return { ok: false, text: "User denied permission" };
  else if (ans && ans !== "y" && ans !== "yes") return { ok: false, text: `User denied permission and said: ${typed}` };
  return null;
}
function showResult(name, label, r) {
  const refIdx = recordToolOutput(name, label, r.ok, r.text, r.diff);
  const lines = safeTerminal(String(r.text || "").slice(0, 3e4)).split("\n").filter((l) => l.trim());
  const w = Math.max(10, cols() - 6);
  for (const l of lines.slice(0, 4)) out(`   ${r.ok ? dim(l.slice(0, w)) : red(l.slice(0, w))}
`);
  if (lines.length > 4) out(`   ${dim(`... +${lines.length - 4} lines \xB7 /out ${refIdx}`)}
`);
  if (r.diff) {
    const d = r.diff;
    if (d.isNew) out(`   ${green("+" + d.add.length + " lines")}
`);
    else {
      d.del.slice(0, 8).forEach((l, i) => out(`   ${red(String(d.at + i).padStart(4) + " - " + safeTerminal(l).slice(0, w - 8))}
`));
      if (d.del.length > 8) out(`   ${dim("... +" + (d.del.length - 8) + " removed \xB7 /out " + refIdx)}
`);
      d.add.slice(0, 8).forEach((l, i) => out(`   ${green(String(d.at + i).padStart(4) + " + " + safeTerminal(l).slice(0, w - 8))}
`));
      if (d.add.length > 8) out(`   ${dim("... +" + (d.add.length - 8) + " added \xB7 /out " + refIdx)}
`);
    }
  }
}
async function runTurn(signal) {
  const t0 = Date.now();
  const mdSt = { fence: false };
  for (let step = 0; step < 40; step++) {
    const pressure = memPressure();
    if (pressure === "critical" || state.ctxMax && state.lastCtx > state.ctxMax * cfg.compactAt || pressure === "high") {
      spinStart("compacting");
      try {
        if (await compact(signal)) {
          spinStop();
          out(` ${dim("context compacted")}
`);
        }
      } catch (e) {
        spinStop();
        if (e.message === "aborted") throw e;
      }
      spinStop();
      if (memPressure() === "critical") {
        shedHistory(LIMITS.MAX_HISTORY_CHARS / 3);
        if (memPressure() === "critical") {
          out(`
 ${amber("stopped: device memory is low; try /compact or /new")}
`);
          return;
        }
      }
    }
    let text = "", pending = "", usage = null, shown = false, cutOff = false;
    const calls = [];
    const t1 = Date.now();
    const agent = state.session.agent || "build";
    const mcpTools = agent === "build" ? await getMcpTools() : [];
    const availableTools = toolsForAgent(agent, mcpTools);
    const availableNames = new Set(availableTools.map((t) => t.function.name));
    const body = { model: cfg.model, messages: buildMessages(), tools: availableTools, stream: true, usage: { include: true } };
    if (cfg.effort) body.reasoning = { effort: cfg.effort };
    const first = () => {
      if (!shown) {
        spinStop();
        shown = true;
        out("\n");
      }
    };
    for (let attempt = 0; ; attempt++) {
      spinStart();
      try {
        await chatStream(body, signal, (j) => {
          if (j.error) throw new Error(j.error.message || boundText(JSON.stringify(j.error), 300));
          if (j.usage) usage = j.usage;
          const choice = j.choices && j.choices[0];
          if (choice && choice.finish_reason === "length") cutOff = true;
          const d = choice && choice.delta;
          if (!d) return;
          if (typeof d.content === "string" && d.content) {
            first();
            if (text.length < LIMITS.MAX_STREAM_TEXT) {
              const room = LIMITS.MAX_STREAM_TEXT - text.length;
              text += d.content.length > room ? d.content.slice(0, room) + "\n...[reply truncated]" : d.content;
            }
            pending += d.content;
            if (pending.length > 16e3) pending = pending.slice(-8e3);
            let i;
            while ((i = pending.indexOf("\n")) >= 0) {
              out(mdLine(pending.slice(0, i), mdSt) + "\n");
              pending = pending.slice(i + 1);
            }
          }
          for (const tc of d.tool_calls || []) {
            const k = tc.index != null ? tc.index : tc.id ? calls.length : Math.max(0, calls.length - 1);
            if (k < 0 || k >= LIMITS.MAX_TOOL_CALLS) continue;
            const c = calls[k] || (calls[k] = { id: "", name: "", args: "" });
            if (tc.id) c.id = tc.id;
            if (tc.function && tc.function.name) c.name = (c.name + tc.function.name).slice(0, 120);
            if (tc.function && typeof tc.function.arguments === "string") {
              if (c.args.length < LIMITS.MAX_TOOL_ARGS) c.args += tc.function.arguments.slice(0, LIMITS.MAX_TOOL_ARGS - c.args.length);
            }
          }
        });
        break;
      } catch (e) {
        spinStop();
        const transient = /^HTTP (429|5)|^timeout$|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|stream closed prematurely|empty response/.test(e.message);
        if (attempt < 2 && !shown && transient) {
          calls.length = 0;
          text = "";
          pending = "";
          usage = null;
          await abortableSleep(2e3 * (attempt + 1), signal);
          continue;
        }
        throw e;
      }
    }
    spinStop();
    if (pending) out(mdLine(pending, mdSt) + "\n");
    if (usage && usage.prompt_tokens) state.lastCtx = usage.prompt_tokens;
    const real = calls.filter(Boolean).slice(0, LIMITS.MAX_TOOL_CALLS);
    if (!real.length) {
      state.session.messages.push({ role: "assistant", content: text });
      trimSession();
      const dur = (Date.now() - t0) / 1e3, sec = Math.max(0.1, (Date.now() - t1) / 1e3);
      const toks = usage && usage.completion_tokens ? usage.completion_tokens : Math.round(text.length / 4);
      if (cutOff) out(`
 ${amber("reply cut off at the output limit")} ${dim('\xB7 say "continue"')}
`);
      else if (!text.trim()) out(`
 ${amber("model returned an empty reply")}
`);
      out(`
 ${purple(agent[0].toUpperCase() + agent.slice(1))} ${dim(`\xB7 ${shortModel()} \xB7 ${dur.toFixed(1)}s \xB7 ${Math.round(toks / sec)} tok/s`)}
`);
      return;
    }
    const msgs = state.session.messages;
    msgs.push({ role: "assistant", content: text || null, tool_calls: real.map((c, i) => ({ id: c.id || "call_" + step + "_" + i, type: "function", function: { name: c.name, arguments: c.args || "{}" } })) });
    const ids = msgs[msgs.length - 1].tool_calls.map((t) => t.id);
    for (let i = 0; i < real.length; i++) {
      const c = real[i], id = ids[i];
      if (signal && signal.aborted) {
        msgs.push({ role: "tool", tool_call_id: id, content: "aborted by user" });
        continue;
      }
      const parsed = parseToolArgs(c.args), a = parsed || {};
      const label = safeTerminal(toolLabel(c.name, a)).replace(/\s+/g, " ").slice(0, Math.max(10, cols() - c.name.length - 6));
      out(` ${dim("\u25B8")} ${amber(safeTerminal(c.name))} ${dim(label)}
`);
      let r = parsed ? await authorize(c.name, a, label, availableNames, agent, signal) : { ok: false, text: "Error: arguments were not a valid JSON object (output may have been cut off; try a smaller write)" };
      if (!r) {
        spinStart("running");
        try {
          if (c.name === "subagent") r = await runSubagent(a, signal);
          else if (isMcpTool(c.name)) r = await callMcpTool(c.name, a, signal);
          else r = await execTool(c.name, a, signal);
        } finally {
          spinStop();
        }
        if (!r || typeof r !== "object") r = { ok: false, text: "Error: tool returned no result" };
      }
      showResult(c.name, label, r);
      msgs.push({ role: "tool", tool_call_id: id, content: boundText(r.text || "(no output)", LIMITS.MAX_MSG_CHARS) });
      trimSession();
    }
    if (!state.subagentDepth) saveSession();
    if (signal && signal.aborted) throw new Error("aborted");
  }
  out(`
 ${dim("stopped after 40 steps")}
`);
}

// src/worktree.mjs
import fs8 from "node:fs";
import path6 from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
function git(args, cwd = process.cwd()) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    const text = error.stderr ? String(error.stderr).trim() : error.message;
    throw new Error(text || "git command failed");
  }
}
function listWorktrees(cwd = process.cwd()) {
  const output = git(["worktree", "list", "--porcelain"], cwd);
  const result = [];
  let current = null;
  for (const line of output.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) result.push(current);
      current = { path: line.slice(9), branch: "", head: "", bare: false, detached: false };
    } else if (current && line.startsWith("branch ")) current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (current && line.startsWith("HEAD ")) current.head = line.slice(5);
    else if (current && line === "bare") current.bare = true;
    else if (current && line === "detached") current.detached = true;
  }
  if (current) result.push(current);
  return result;
}
function createWorktree(name, cwd = process.cwd()) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(name)) throw new Error("name must be 1\u201340 letters, digits, dots, dashes, or underscores");
  const root = git(["rev-parse", "--show-toplevel"], cwd);
  const parent = path6.dirname(root);
  const destination = path6.join(parent, `${path6.basename(root)}-ish-${name}`);
  if (fs8.existsSync(destination)) throw new Error(`destination already exists: ${destination}`);
  const branch = `ishcode/${name}`;
  const exists = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: root, stdio: "ignore" }).status === 0;
  const args = exists ? ["worktree", "add", destination, branch] : ["worktree", "add", "-b", branch, destination, "HEAD"];
  git(args, root);
  return { path: destination, branch };
}
function removeWorktree(target, cwd = process.cwd()) {
  const root = git(["rev-parse", "--show-toplevel"], cwd);
  const entries = listWorktrees(root);
  const mainPath = entries.length ? path6.resolve(entries[0].path) : path6.resolve(root);
  const requested = path6.resolve(cwd, target);
  const entry = entries.find((item) => path6.resolve(item.path) === requested);
  if (!entry) throw new Error("path is not a registered Git worktree");
  if (path6.resolve(entry.path) === mainPath) throw new Error("refusing to remove the main checkout");
  if (!fs8.existsSync(entry.path)) throw new Error("worktree directory does not exist");
  git(["worktree", "remove", entry.path], root);
  return entry;
}
function isWorktree(pathname, cwd = process.cwd()) {
  const requested = path6.resolve(cwd, pathname);
  return listWorktrees(cwd).some((item) => path6.resolve(item.path) === requested);
}

// src/main.mjs
var INIT = "Inspect this project (list the structure, read the key files) and write a concise AGENTS.md in the project root covering: what it is, how to build/test/run, layout, and conventions. Keep it under 40 lines.";
function addTab(session) {
  saveSession();
  while (state.tabs.length >= LIMITS.MAX_TABS) {
    let idx = state.tabs.findIndex((_, i) => i !== state.activeTab);
    if (idx < 0) break;
    state.tabs.splice(idx, 1);
    if (idx < state.activeTab) state.activeTab--;
  }
  state.tabs.push(session);
  state.activeTab = state.tabs.length - 1;
  state.session = session;
  state.lastCtx = 0;
}
function initTabs() {
  const s = newSession();
  state.tabs = [s];
  state.activeTab = 0;
  state.session = s;
}
function activateSession(session) {
  if (!["build", "plan", "explore"].includes(session.agent)) session.agent = "build";
  try {
    if (session.cwd && fs9.statSync(session.cwd).isDirectory()) process.chdir(session.cwd);
  } catch {
  }
}
function switchTab(idx) {
  if (idx < 0 || idx >= state.tabs.length) return false;
  saveSession();
  state.activeTab = idx;
  state.session = state.tabs[idx];
  activateSession(state.session);
  state.lastCtx = 0;
  return true;
}
initTabs();
async function refreshCtx() {
  const override = Number(process.env.ISHCODE_CTXMAX);
  state.ctxMax = override > 0 ? Math.min(2e5, override) : await ctxLenFor(cfg.model);
}
function showPrompt() {
  const ctx = state.lastCtx ? "  " + dim(fmtK(state.lastCtx) + (state.ctxMax ? ` (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : "")) : "";
  const tab = state.tabs.length > 1 ? " " + dim(`\xB7 tab ${state.activeTab + 1}/${state.tabs.length}`) : "";
  const prov = isAnthropic() ? " " + dim("\xB7 anthropic") : "";
  const meta = `${purple("\u2503")} ${purple((state.session.agent || "build")[0].toUpperCase() + (state.session.agent || "build").slice(1))} ${dim("\xB7 " + shortModel())}${prov}${cfg.effort ? " " + dim("\xB7") + " " + amber(cfg.effort) : ""}${cfg.permission === "ask" ? " " + dim("\xB7 ask") : ""}${tab}${ctx}`;
  out("\n\n" + meta + "\x1B[1A\r");
  state.rl.setPrompt(purple("\u2503") + " ");
  state.rl.prompt();
}
var HELP = [
  ["/menu", "command palette (pick by number)"],
  ["/out [n|last]", "expand recent tool output"],
  ["/status", "show active model, context, session, and permission status"],
  ["/export [md|json] [path]", "export the active conversation"],
  ["/retry", "retry the last unanswered request"],
  ["/clear", "clear the terminal screen without resetting chat"],
  ["/agent [build|plan|explore]", "switch agent profile for this session"],
  ["/policy [list|add|clear]", "manage allow/ask/deny tool rules"],
  ["/mcp [reload]", "inspect or reload local stdio MCP servers"],
  ["/worktree <list|create|open|remove>", "isolate work in a Git worktree"],
  ["/tabs", "list open session tabs"],
  ["/tab <new|next|prev|n|close>", "manage session tabs"],
  ["/provider <auto|openai|anthropic>", "switch API provider"],
  ["/model <id|n|part>", "set model"],
  ["/models [filter|free]", "list available models"],
  ["/key <key>", "set API key for active provider"],
  ["/effort low|medium|high|off", "reasoning effort"],
  ["/perm", "toggle auto / ask"],
  ["/compact", "summarize old context"],
  ["/undo", "revert last file edit"],
  ["/init", "generate AGENTS.md"],
  ["@file", "attach a file to your message"],
  ["/new", "new session in current tab"],
  ["/resume [n]", "list or load sessions"],
  ["!cmd", "run shell cmd yourself"],
  ["/exit", "quit"]
];
var PALETTE = [
  ["/status", "show current run and session status"],
  ["/export md", "export conversation as Markdown"],
  ["/retry", "retry unanswered request"],
  ["/clear", "clear terminal screen"],
  ["/agent", "switch Build, Plan, or Explore mode"],
  ["/policy", "view tool permission rules"],
  ["/mcp", "view MCP server status"],
  ["/worktree list", "list Git worktrees"],
  ["/out", "expand last tool output"],
  ["/tabs", "list session tabs"],
  ["/tab new", "open new session tab"],
  ["/models free", "list free models"],
  ["/compact", "summarize old context"],
  ["/undo", "revert last file edit"],
  ["/perm", "toggle auto / ask"],
  ["/init", "generate AGENTS.md"],
  ["/resume", "list saved sessions"],
  ["/new", "new session"],
  ["/help", "show all commands"],
  ["/exit", "quit"]
];
function printToolOutput(arg) {
  const list = state.toolOutputs;
  if (!list.length) {
    out(" " + dim("no tool output recorded yet") + "\n");
    return;
  }
  if (!arg) {
    list.forEach((o2, i) => {
      const lines = o2.text.split("\n").length;
      const name = safeTerminal(o2.name), label = safeTerminal(o2.label || "");
      out(` ${amber(String(i + 1).padStart(2))} ${o2.ok ? green(name) : red(name)} ${dim(label.slice(0, 40))} ${dim(`\xB7 ${lines} lines`)}
`);
    });
    return;
  }
  const idx = arg === "last" ? 0 : parseInt(arg, 10) - 1;
  const o = list[idx];
  if (!o) {
    out(" " + red("no such output") + dim(` (1-${list.length})`) + "\n");
    return;
  }
  out(`
 ${amber(safeTerminal(o.name))} ${dim(safeTerminal(o.label || ""))}
`);
  if (o.diff && !o.diff.isNew) {
    o.diff.del.slice(0, 400).forEach((l, i) => out(` ${red(String(o.diff.at + i).padStart(4) + " - " + safeTerminal(l))}
`));
    o.diff.add.slice(0, 400).forEach((l, i) => out(` ${green(String(o.diff.at + i).padStart(4) + " + " + safeTerminal(l))}
`));
  }
  safeTerminal(String(o.text || "").slice(0, 3e4)).split("\n").forEach((l) => out(" " + (o.ok ? dim(l) : red(l)) + "\n"));
}
async function runPalette() {
  out("\n");
  PALETTE.forEach(([c, d], i) => out(` ${amber(String(i + 1).padStart(2))} ${green(c.padEnd(14))} ${dim(d)}
`));
  const pick = (await ask(`
 ${amber("pick #")} ${dim("(enter to cancel)")} `)).trim();
  if (!pick) return null;
  const entry = PALETTE[parseInt(pick, 10) - 1];
  if (!entry) {
    out(" " + red("invalid selection") + "\n");
    return null;
  }
  return entry[0];
}
async function command(line, signal) {
  const [cmd, ...rest] = line.slice(1).split(/\s+/);
  const arg = rest.join(" ").trim();
  const say = (s) => out(" " + s + "\n");
  try {
    const h = Object.prototype.hasOwnProperty.call(COMMANDS, cmd) ? COMMANDS[cmd] : null;
    if (!h) {
      say(red("unknown command") + dim(" (try /help or /menu)"));
      return;
    }
    await h(arg, say, signal);
  } catch (e) {
    spinStop();
    say(red("x " + safeTerminal(e.message)));
  }
}
var cmdHelp = (arg, say) => {
  out("\n");
  HELP.forEach(([c, d]) => say(`${amber(c.padEnd(32))}${dim(d)}`));
};
var cmdOut = (arg, say) => {
  printToolOutput(arg);
};
var cmdStatus = (arg, say) => {
  const context = state.lastCtx ? `${fmtK(state.lastCtx)} tokens${state.ctxMax ? ` / ${fmtK(state.ctxMax)} (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : ""}` : "not measured yet";
  say(`${bold("ishcode")} ${VERSION} ${dim("\xB7 " + safeTerminal(process.cwd()))}`);
  say(`model: ${green(safeTerminal(cfg.model))} ${dim("\xB7 provider: " + (isAnthropic() ? "Anthropic" : "OpenAI-compatible"))}`);
  say(`permission: ${amber(cfg.permission)} ${dim("\xB7 API key: " + (activeKey() ? "configured" : "missing"))}`);
  say(`agent: ${green(state.session.agent || "build")} ${dim("\xB7 context: " + context + " \xB7 messages: " + state.session.messages.length)}`);
  say(`session: ${safeTerminal(state.session.title || "(untitled)")} ${dim("\xB7 " + state.session.id)}`);
};
var cmdAgent = (arg, say) => {
  const roles = ["build", "plan", "explore"];
  if (!arg) {
    say(`agent: ${green(state.session.agent || "build")} ${dim("\xB7 available: " + roles.join(", "))}`);
    return;
  }
  if (!roles.includes(arg.toLowerCase())) {
    say(red("usage: /agent build|plan|explore"));
    return;
  }
  state.session.agent = arg.toLowerCase();
  saveSession();
  say(`agent set to ${green(state.session.agent)}`);
};
var cmdPolicy = (arg, say) => {
  if (!arg || arg === "list") {
    say(`default: ${amber(cfg.permission)} ${dim("(mutating tools and MCP calls)")}`);
    const rules2 = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
    if (!rules2.length) say(dim("no explicit rules; read-only tools are allowed"));
    rules2.forEach((r, i) => say(`${String(i + 1).padStart(2)} ${safeTerminal(r.action)} ${safeTerminal(r.effect)} ${safeTerminal(r.resource)}`));
    return;
  }
  if (arg === "clear") {
    persist("permissionRules", []);
    say(dim("permission rules cleared"));
    return;
  }
  const match = arg.match(/^add\s+(\S+)\s+(allow|ask|deny)\s+([\s\S]+)$/i);
  if (!match) {
    say(red("usage: /policy add <action> <allow|ask|deny> <resource>"));
    return;
  }
  const rule = validatePermissionRule({ action: match[1], effect: match[2].toLowerCase(), resource: match[3].trim() });
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules.slice() : [];
  rules.push(rule);
  persist("permissionRules", rules);
  say(`added ${amber(rule.action)} ${green(rule.effect)} ${safeTerminal(rule.resource)}`);
};
var cmdMcp = async (arg, say) => {
  if (arg && arg !== "reload") {
    say(red("usage: /mcp [reload]"));
    return;
  }
  await getMcpTools(arg === "reload");
  const info = mcpStatus();
  say(`config: ${safeTerminal(info.configPath)}`);
  say(`servers: ${info.servers.length ? info.servers.map(safeTerminal).join(", ") : "none"} ${dim("\xB7 tools: " + info.tools)}`);
  info.failures.forEach((error) => say(red(safeTerminal(error))));
  if (!info.servers.length) say(dim("create the servers map in mcp.json, then run /mcp reload"));
};
var openWorktreeTab = (target) => {
  process.chdir(target);
  addTab(newSession());
};
var cmdWorktree = async (arg, say, signal) => {
  const [sub = "list", ...parts] = arg.trim().split(/\s+/);
  const value = parts.join(" ").trim();
  if (sub === "list") {
    const entries = listWorktrees();
    entries.forEach((entry, i) => say(`${amber(String(i + 1))} ${safeTerminal(entry.branch || "(detached)")} ${dim(entry.path)}`));
  } else if (sub === "create") {
    if (!value) {
      say(red("usage: /worktree create <name>"));
      return;
    }
    const result = createWorktree(value);
    openWorktreeTab(result.path);
    say(`created ${green(result.branch)} ${dim("\xB7 opened new tab at " + result.path)}`);
  } else if (sub === "open") {
    if (!value) {
      say(red("usage: /worktree open <path>"));
      return;
    }
    const target = path7.resolve(process.cwd(), value);
    if (!isWorktree(target)) {
      say(red("not a registered Git worktree"));
      return;
    }
    openWorktreeTab(target);
    say(`opened worktree ${dim(target)}`);
  } else if (sub === "remove") {
    if (!value) {
      say(red("usage: /worktree remove <path-or-branch>"));
      return;
    }
    const entries = listWorktrees();
    const targetPath = path7.resolve(process.cwd(), value);
    const entry = entries.find((item) => path7.resolve(item.path) === targetPath || item.branch === value);
    if (!entry) {
      say(red("worktree not found"));
      return;
    }
    if (path7.resolve(process.cwd()) === path7.resolve(entry.path)) {
      say(red("switch to another worktree before removing the active one"));
      return;
    }
    const answer = (await ask(` ${amber("remove worktree")} ${dim(entry.path)} ${dim("[y/N]")} `, signal)).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      say(dim("cancelled"));
      return;
    }
    removeWorktree(entry.path);
    say(`removed ${dim(entry.path)}`);
  } else say(red("usage: /worktree list|create <name>|open <path>|remove <path-or-branch>"));
};
var cmdExport = (arg, say) => {
  let format = "md", destination = arg.trim();
  const match = destination.match(/^(md|json)(?:\s+|$)/i);
  if (match) {
    format = match[1].toLowerCase();
    destination = destination.slice(match[0].length).trim();
  } else if (/\.json$/i.test(destination)) format = "json";
  trimSession();
  const file = exportSession(state.session, format, destination || void 0);
  say(`exported ${format} to ${safeTerminal(path7.relative(process.cwd(), file) || file)}`);
};
var cmdClear = () => {
  if (process.stdout.isTTY) out("\x1B[2J\x1B[H");
  else out("\n");
};
var cmdTabs = (arg, say) => {
  state.tabs.forEach((s, i) => {
    const mark = i === state.activeTab ? purple("\u25CF") : dim("\u25CB");
    say(`${mark} ${amber(String(i + 1))} ${safeTerminal(s.title || "(untitled)")} ${dim("\xB7 " + s.messages.length + " msgs")}`);
  });
};
var cmdTab = async (arg, say) => {
  if (!arg || arg === "list") {
    await command("/tabs");
    return;
  }
  if (arg === "new") {
    addTab(newSession());
    say(green(`opened tab ${state.activeTab + 1}`));
  } else if (arg === "next") {
    switchTab((state.activeTab + 1) % state.tabs.length);
    say(`tab ${amber(String(state.activeTab + 1))}/${state.tabs.length}`);
  } else if (arg === "prev") {
    switchTab((state.activeTab - 1 + state.tabs.length) % state.tabs.length);
    say(`tab ${amber(String(state.activeTab + 1))}/${state.tabs.length}`);
  } else if (arg === "close") {
    saveSession();
    if (state.tabs.length <= 1) {
      initTabs();
      state.lastCtx = 0;
      say(dim("reset last tab"));
    } else {
      state.tabs.splice(state.activeTab, 1);
      state.activeTab = Math.min(state.activeTab, state.tabs.length - 1);
      state.session = state.tabs[state.activeTab];
      activateSession(state.session);
      state.lastCtx = 0;
      say(`closed \xB7 now on tab ${amber(String(state.activeTab + 1))}/${state.tabs.length}`);
    }
  } else {
    const idx = parseInt(arg, 10) - 1;
    if (!switchTab(idx)) say(red("no such tab"));
    else say(`tab ${amber(String(state.activeTab + 1))}/${state.tabs.length} ${dim(safeTerminal(state.session.title || "(untitled)"))}`);
  }
};
var cmdProvider = async (arg, say) => {
  if (["auto", "openai", "anthropic"].includes(arg)) {
    persist("provider", arg);
    await refreshCtx();
  } else if (arg) {
    say(red("usage: /provider auto|openai|anthropic"));
    return;
  }
  say(`provider: ${green(cfg.provider)} ${dim("(active: " + (isAnthropic() ? "anthropic" : "openai") + ")")}`);
};
var listModels = (ids, say, context = {}) => {
  state.modelList = ids.slice(0, 15);
  state.modelList.forEach((id, i) => say(`${amber(String(i + 1).padStart(2))} ${green(safeTerminal(id))}${context[id] ? " " + dim(fmtK(context[id])) : ""}`));
  if (ids.length > 15) say(dim(`+${ids.length - 15} more; add a longer filter`));
  if (ids.length) say(dim("pick with /model <n>"));
};
var cmdModel = async (arg, say) => {
  if (arg) {
    let ids = [];
    try {
      ids = (await getModels()).map((m) => m.id);
    } catch {
    }
    const picked = resolveModel(arg, ids, state.modelList);
    if (picked.matches) {
      if (!picked.matches.length) say(red("no such number; run /models first"));
      else {
        say(dim("several models match:"));
        listModels(picked.matches, say);
      }
      return;
    }
    persist("model", picked.model);
    await refreshCtx();
  }
  say(`model: ${green(cfg.model)}${state.ctxMax ? dim(" \xB7 ctx " + fmtK(state.ctxMax)) : ""}`);
};
var cmdModels = async (arg, say) => {
  const all = await getModels();
  const f = arg.toLowerCase();
  const list = all.filter((m) => f === "free" ? m.id.endsWith(":free") : m.id.toLowerCase().includes(f));
  if (!list.length) say(dim("no match"));
  listModels(list.map((m) => m.id), say, Object.fromEntries(list.map((m) => [m.id, m.context_length])));
};
var cmdKey = (arg, say) => {
  const kName = isAnthropic() ? "anthropicKey" : "apiKey";
  const cur = activeKey();
  if (arg) {
    persist(kName, arg);
    say(green(`${kName} saved`));
  } else say(cur ? dim(`${kName} set (${cur.slice(0, 8)}...)`) : red(`no ${kName}; use /key <key>`));
};
var cmdEffort = (arg, say) => {
  if (["low", "medium", "high"].includes(arg)) persist("effort", arg);
  else if (arg === "off") persist("effort", "");
  else if (arg) {
    say(red("usage: /effort low|medium|high|off"));
    return;
  }
  say(`effort: ${cfg.effort || "default"}`);
};
var cmdPerm = (arg, say) => {
  persist("permission", cfg.permission === "auto" ? "ask" : "auto");
  state.grants.clear();
  say(`permissions: ${amber(cfg.permission)}`);
};
var cmdCompact = async (arg, say, signal) => {
  spinStart("compacting");
  const ok = await compact(signal);
  spinStop();
  say(ok ? green("context compacted") : dim("nothing to compact"));
};
var cmdUndo = (arg, say) => {
  const r = undo();
  say(r ? green("reverted ") + r : dim("nothing to undo"));
};
var cmdNew = (arg, say) => {
  saveSession();
  state.session = newSession();
  state.tabs[state.activeTab] = state.session;
  state.lastCtx = 0;
  say(dim("new session"));
};
var cmdResume = (arg, say) => {
  const all = listSessions(20);
  if (!arg) {
    if (!all.length) say(dim("no saved sessions"));
    all.forEach((s2, i) => say(`${amber(String(i + 1))} ${safeTerminal(boundText(s2.title || "(untitled)", 80))} ${dim("\xB7 " + s2.messageCount + " msgs \xB7 " + safeTerminal(s2.cwd))}`));
    return;
  }
  const meta = all[parseInt(arg, 10) - 1];
  if (!meta) {
    say(red("no such session"));
    return;
  }
  const s = loadSession(meta.id);
  if (!s) {
    say(red("session could not be loaded"));
    return;
  }
  saveSession();
  state.session = s;
  state.tabs[state.activeTab] = s;
  activateSession(s);
  state.lastCtx = 0;
  say(`resumed ${green(safeTerminal(boundText(s.title || s.id, 80)))} ${dim("(" + s.messages.length + " messages)")}`);
};
var cmdExit = (arg, say) => {
  saveSession();
  out("\x1B[?25h\n");
  process.exit(0);
};
var COMMANDS = {
  help: cmdHelp,
  out: cmdOut,
  status: cmdStatus,
  agent: cmdAgent,
  policy: cmdPolicy,
  mcp: cmdMcp,
  worktree: cmdWorktree,
  export: cmdExport,
  clear: cmdClear,
  tabs: cmdTabs,
  tab: cmdTab,
  provider: cmdProvider,
  model: cmdModel,
  models: cmdModels,
  key: cmdKey,
  effort: cmdEffort,
  perm: cmdPerm,
  compact: cmdCompact,
  undo: cmdUndo,
  new: cmdNew,
  resume: cmdResume,
  exit: cmdExit,
  quit: cmdExit
};
async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === "-h" || rawArgs[0] === "--help") {
    out(`ishcode ${VERSION}
usage: ishcode [-c] [--model ID] [--agent ROLE] [--no-color]                 interactive
       ishcode [--yes] [--model ID] [--agent ROLE] [--no-color] "prompt" one-shot

-c, --continue resume the last session from this directory
--yes         allow bash/write/edit tools in one-shot mode (default: denied)
--model ID    use a model for this run (default: ${cfg.model})
--agent ROLE  use build, plan, or explore for this run
--no-color    disable ANSI colors (also supported via NO_COLOR)
--version     print version

env: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, ISHCODE_BASE, ISHCODE_PROVIDER
`);
    return;
  }
  if (rawArgs[0] === "--version" || rawArgs[0] === "-v") {
    out(`ishcode ${VERSION}
`);
    return;
  }
  let resume = false, oneShotYes = false, promptArgs = [], parsingOptions = true, initialAgent = "";
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (parsingOptions && (a === "-c" || a === "--continue")) {
      resume = true;
      continue;
    }
    if (parsingOptions && a === "--yes") {
      oneShotYes = true;
      continue;
    }
    if (parsingOptions && a === "--agent") {
      if (!["build", "plan", "explore"].includes((rawArgs[i + 1] || "").toLowerCase())) {
        out("usage: --agent build|plan|explore\n");
        process.exitCode = 2;
        return;
      }
      initialAgent = rawArgs[++i].toLowerCase();
      continue;
    }
    if (parsingOptions && a === "--no-color") {
      process.env.NO_COLOR = "1";
      continue;
    }
    if (parsingOptions && a === "--model") {
      if (!rawArgs[i + 1]) {
        out("missing value for --model\n");
        process.exitCode = 2;
        return;
      }
      cfg.model = rawArgs[++i];
      continue;
    }
    if (parsingOptions && a.startsWith("--")) {
      out(`unknown option: ${a} (try --help)
`);
      process.exitCode = 2;
      return;
    }
    parsingOptions = false;
    promptArgs.push(a);
  }
  if (resume) {
    const lastMeta = findRecentSession(process.cwd());
    const last = lastMeta && loadSession(lastMeta.id);
    if (last) {
      state.session = last;
      state.tabs = [last];
      activateSession(last);
    }
    out(last ? ` ${dim("resumed")} ${green(safeTerminal(boundText(last.title || last.id, 80)))} ${dim(`(${last.messages.length} messages)`)}
` : ` ${dim("no saved session for this directory")}
`);
  }
  if (initialAgent) state.session.agent = initialAgent;
  if (oneShotYes && !promptArgs.length) {
    out("--yes is only valid with a one-shot prompt\n");
    process.exitCode = 2;
    return;
  }
  if (promptArgs.length) {
    cfg.permission = oneShotYes ? "auto" : "ask";
    if (!activeKey()) {
      out("no API key: set OPENROUTER_API_KEY or ANTHROPIC_API_KEY, or run ishcode once to enter it\n");
      process.exit(1);
    }
    const prompt = boundText(promptArgs.join(" "), LIMITS.MAX_MSG_CHARS);
    state.session.messages.push({ role: "user", content: prompt });
    state.session.title = state.session.title || prompt.slice(0, 60);
    saveSession();
    try {
      await runTurn(new AbortController().signal);
    } catch (e) {
      spinStop();
      out(`
 ${red("x " + safeTerminal(e.message))}
`);
      process.exitCode = 1;
    }
    saveSession();
    return;
  }
  let hist = [];
  try {
    const st = fs9.statSync(HIST_FILE);
    const len = Math.min(st.size, LIMITS.MAX_HIST_FILE);
    const b = Buffer.alloc(len);
    const fd = fs9.openSync(HIST_FILE, "r");
    try {
      fs9.readSync(fd, b, 0, len, st.size - len);
    } finally {
      fs9.closeSync(fd);
    }
    hist = b.toString("utf8").split("\n").filter((l) => l && l.length <= 1e3).slice(-200).reverse();
  } catch {
  }
  state.rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY, historySize: 200, history: hist, completer: (line) => completeLine(line, Object.keys(COMMANDS)) });
  const rl = state.rl;
  out(`
 ${purple(bold("ishcode"))} ${dim(VERSION + " \xB7 " + cfg.model + " \xB7 " + process.cwd().replace(HOME, "~"))}
 ${dim("/menu palette \xB7 /help commands \xB7 ctrl+c to interrupt")}
`);
  if (!activeKey()) {
    const label = isAnthropic() ? "Anthropic" : "OpenRouter";
    const hint = isAnthropic() ? "console.anthropic.com" : "openrouter.ai/keys";
    out(`
 ${amber(`Paste your ${label} API key`)} ${dim(`(${hint})`)}
`);
    const k = (await ask(" key: ")).trim();
    if (k) persist(isAnthropic() ? "anthropicKey" : "apiKey", k);
  }
  refreshCtx().catch(() => {
  });
  let busy = false, ac = null, armed = false;
  rl.on("SIGINT", () => {
    if (busy) {
      ac.abort();
      return;
    }
    if (rl.line) {
      rl.write(null, { ctrl: true, name: "u" });
      return;
    }
    if (armed) {
      saveSession();
      out("\x1B[?25h\n");
      process.exit(0);
    }
    armed = true;
    setTimeout(() => armed = false, 2e3);
    out(`

 ${dim("press ctrl+c again to exit")}
`);
    showPrompt();
  });
  rl.on("close", () => {
    saveSession();
    out("\x1B[?25h\n");
    process.exit(0);
  });
  let pend = [], timer = null;
  const recordHistory = (line) => {
    if (line.length > 1e3) return;
    try {
      fs9.mkdirSync(path7.dirname(HIST_FILE), { recursive: true });
      fs9.appendFileSync(HIST_FILE, line.replace(/\n/g, " ") + "\n", { mode: 384 });
      const st = fs9.statSync(HIST_FILE);
      if (st.size > LIMITS.MAX_HIST_FILE) {
        const keep = fs9.readFileSync(HIST_FILE, "utf8").split("\n").filter(Boolean).slice(-150);
        fs9.writeFileSync(HIST_FILE, keep.join("\n") + "\n", { mode: 384 });
      }
    } catch {
    }
  };
  const watchdog = setInterval(() => {
    if (memPressure() === "critical") {
      shedHistory(LIMITS.MAX_HISTORY_CHARS / 3);
      state.toolOutputs.length = Math.min(state.toolOutputs.length, 5);
    }
  }, 3e4);
  if (watchdog.unref) watchdog.unref();
  rl.on("line", (raw) => {
    if (busy) return;
    pend.push(boundText(raw, LIMITS.MAX_MSG_CHARS));
    if (pend.length > 20) pend.shift();
    clearTimeout(timer);
    timer = setTimeout(flush, 40);
  });
  async function flush() {
    const lines = pend;
    pend = [];
    if (!lines.length) return;
    if (process.stdin.isTTY && process.stdout.isTTY) {
      let rows = 0;
      lines.forEach((l, i) => {
        rows += Math.max(1, Math.ceil(((i ? 0 : 2) + l.length) / cols()));
      });
      out(`\x1B[${rows}A\r\x1B[J`);
    }
    let line = lines.join("\n").trim();
    if (!line) {
      showPrompt();
      return;
    }
    if (line === "/" || line === "/menu") {
      const picked = await runPalette();
      if (!picked) {
        showPrompt();
        return;
      }
      line = picked;
    }
    if (!/^\/key(\s|$)/.test(line)) recordHistory(line);
    let send = line;
    if (line === "/init") send = INIT;
    else if (line === "/retry") {
      const last = state.session.messages[state.session.messages.length - 1];
      if (!last || last.role !== "user") {
        out(` ${dim("nothing unanswered to retry")}
`);
        showPrompt();
        return;
      }
      if (!activeKey()) {
        out(` ${red("no API key")} ${dim("use /key <key>")}
`);
        showPrompt();
        return;
      }
      panel("retry last unanswered request");
      busy = true;
      ac = new AbortController();
      try {
        await runTurn(ac.signal);
      } catch (e) {
        spinStop();
        out(e.message === "aborted" ? `
 ${dim("interrupted")}
` : `
 ${red("x " + safeTerminal(e.message))}
`);
      }
      busy = false;
      saveSession();
      showPrompt();
      return;
    } else if (line[0] === "/") {
      busy = true;
      ac = new AbortController();
      await command(line, ac.signal);
      busy = false;
      showPrompt();
      return;
    } else if (line[0] === "!") {
      panel(line);
      busy = true;
      ac = new AbortController();
      spinStart("running");
      const r = await run("sh", ["-c", line.slice(1)], ac.signal, 60);
      spinStop();
      safeTerminal(r.text).split("\n").forEach((l) => out(" " + dim(l) + "\n"));
      if (r.code) out(` ${red("exit " + r.code)}
`);
      busy = false;
      showPrompt();
      return;
    }
    if (!activeKey()) {
      out(` ${red("no API key")} ${dim("use /key <key>")}
`);
      showPrompt();
      return;
    }
    panel(boundText(line, LIMITS.MAX_TERMINAL_TEXT));
    const m = expandMentions(send);
    m.attached.forEach((x) => out(` ${dim("+ " + x)}
`));
    busy = true;
    ac = new AbortController();
    state.session.messages.push({ role: "user", content: m.text });
    if (!state.session.title) state.session.title = line.slice(0, 60);
    saveSession();
    try {
      await runTurn(ac.signal);
    } catch (e) {
      spinStop();
      out(e.message === "aborted" ? `
 ${dim("interrupted")}
` : `
 ${red("x " + safeTerminal(e.message))}
`);
    }
    busy = false;
    saveSession();
    showPrompt();
  }
  showPrompt();
}
process.on("unhandledRejection", (err) => {
  try {
    spinStop();
    out(`
 ${red("x " + safeTerminal(String(err && err.message || err)).slice(0, 300))}
`);
  } catch {
  }
});
process.on("uncaughtException", (err) => {
  try {
    spinStop();
    out(`
 ${red("x " + safeTerminal(String(err && err.message || err)).slice(0, 300))}
`);
  } catch {
  }
});
main();
