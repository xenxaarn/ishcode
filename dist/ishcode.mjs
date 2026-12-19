#!/usr/bin/env node

// src/main.mjs
import fs5 from "node:fs";
import path4 from "node:path";
import readline from "node:readline";

// src/config.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var VERSION = "0.10.0";
var HOME = os.homedir();
var CFG_DIR = path.join(HOME, ".config", "ishcode");
var CFG_FILE = path.join(CFG_DIR, "config.json");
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
var state = { session: null, tabs: [], activeTab: 0, toolOutputs: [], rl: null, lastCtx: 0, ctxMax: 0 };
var shortModel = () => (cfg.model || "").split("/").pop();

// src/term.mjs
var out = (s) => process.stdout.write(s);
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
  return String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}
function panel(text) {
  const inner = Math.max(10, cols() - 3);
  const rows = [];
  for (const raw of safeTerminal(text).split("\n")) {
    let s = raw;
    do {
      rows.push(s.slice(0, inner));
      s = s.slice(inner);
    } while (s.length);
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
  if (!process.stdout.isTTY || spin) return;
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
function wire(req, { signal, timeoutMs = 6e4, settle }) {
  let done = false;
  const cleanup = () => {
    if (signal) signal.removeEventListener("abort", onAbort);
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
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  req.setTimeout(timeoutMs, () => {
    req.destroy();
    finish(new Error("timeout"));
  });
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
  const out2 = { model: body.model, max_tokens: 4096, stream: true, messages };
  if (system2) out2.system = system2;
  if (tools.length) out2.tools = tools;
  return out2;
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
      settle: (err) => err ? reject(err) : resolve()
    });
    req.on("error", (err) => finish(err));
    req.on("response", (res) => {
      if (res.statusCode >= 400) {
        let b = "";
        res.setEncoding("utf8");
        res.on("data", (d) => b += d);
        res.on("end", () => finish(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)));
        res.on("error", (err) => finish(err));
        return;
      }
      let buf = "", toolIdx = -1, promptToks = 0, outToks = 0;
      const blockToToolIdx = /* @__PURE__ */ new Map();
      res.setEncoding("utf8");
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
          if (ev.type === "error") throw new Error(ev.error && ev.error.message || JSON.stringify(ev));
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
          } else if (ev.type === "message_delta" && ev.usage) {
            outToks = ev.usage.output_tokens || outToks;
            onChunk({ usage: { prompt_tokens: promptToks, completion_tokens: outToks } });
          }
        } catch (e) {
          req.destroy();
          finish(e);
        }
      };
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          handleLine(line);
          if (isDone()) return;
        }
      });
      res.on("end", () => {
        if (buf.trim()) handleLine(buf);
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
      settle: (err) => err ? reject(err) : resolve()
    });
    req.on("error", (err) => finish(err));
    req.on("response", (res) => {
      if (res.statusCode >= 400) {
        let b = "";
        res.setEncoding("utf8");
        res.on("data", (d) => b += d);
        res.on("end", () => finish(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`)));
        res.on("error", (err) => finish(err));
        return;
      }
      let buf = "";
      res.setEncoding("utf8");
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
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          handleLine(line);
          if (isDone()) return;
        }
      });
      res.on("end", () => {
        if (buf.trim()) handleLine(buf);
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
function chatStream(body, signal, onChunk) {
  return isAnthropic() ? anthropicStream(body, signal, onChunk) : openaiStream(body, signal, onChunk);
}
var modelsCache = null;
var modelsCacheBase = "";
function getModels() {
  if (isAnthropic()) {
    return Promise.resolve([
      { id: "claude-sonnet-4-20250514", context_length: 2e5 },
      { id: "claude-3-5-haiku-20241022", context_length: 2e5 },
      { id: "claude-3-7-sonnet-20250219", context_length: 2e5 }
    ]);
  }
  const base = cfg.baseURL.replace(/\/$/, "");
  if (modelsCache && modelsCacheBase === base) return Promise.resolve(modelsCache);
  return new Promise((resolve, reject) => {
    const u = new URL(base + "/models");
    const lib = u.protocol === "http:" ? http : https;
    const req = lib.get(u, { headers: { Authorization: "Bearer " + activeKey() } }, (res) => {
      let b = "";
      res.setEncoding("utf8");
      res.on("data", (d) => b += d);
      res.on("error", reject);
      res.on("end", () => {
        if (res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${b.slice(0, 300)}`));
          return;
        }
        try {
          const parsed = JSON.parse(b);
          if (!Array.isArray(parsed.data)) {
            reject(new Error("invalid models response"));
            return;
          }
          modelsCache = parsed.data;
          modelsCacheBase = base;
          resolve(modelsCache);
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(15e3, () => req.destroy(new Error("timeout")));
  });
}
async function ctxLenFor(model) {
  try {
    const m = (await getModels()).find((x) => x.id === model);
    return m && m.context_length || 0;
  } catch {
    return 0;
  }
}

// src/session.mjs
import fs2 from "node:fs";
import path2 from "node:path";
function newSession() {
  return { id: Date.now().toString(36), cwd: process.cwd(), title: "", messages: [] };
}
function atomicPrivateWrite(dest, content) {
  fs2.mkdirSync(path2.dirname(dest), { recursive: true, mode: 448 });
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs2.writeFileSync(tmp, content, { mode: 384 });
    fs2.chmodSync(tmp, 384);
    fs2.renameSync(tmp, dest);
    try {
      fs2.chmodSync(dest, 384);
    } catch {
    }
  } catch (e) {
    try {
      fs2.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
function saveSession() {
  const s = state.session;
  if (!s || !s.messages.length) return;
  try {
    fs2.mkdirSync(SESS_DIR, { recursive: true, mode: 448 });
    try {
      fs2.chmodSync(SESS_DIR, 448);
    } catch {
    }
    atomicPrivateWrite(path2.join(SESS_DIR, s.id + ".json"), JSON.stringify(s));
  } catch {
  }
}
function listSessions() {
  try {
    return fs2.readdirSync(SESS_DIR).filter((f) => f.endsWith(".json")).map((f) => {
      try {
        return { f, t: fs2.statSync(path2.join(SESS_DIR, f)).mtimeMs };
      } catch {
        return null;
      }
    }).filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 10).map((x) => {
      try {
        return JSON.parse(fs2.readFileSync(path2.join(SESS_DIR, x.f), "utf8"));
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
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
  const dest = path2.resolve(process.cwd(), String(destination || `ishcode-session.${format}`).replace(/^~(?=$|\/)/, HOME));
  atomicPrivateWrite(dest, renderSession(session, format));
  return dest;
}

// src/agent.mjs
import fs4 from "node:fs";

// src/tools.mjs
import fs3 from "node:fs";
import path3 from "node:path";
import http2 from "node:http";
import https2 from "node:https";
import { spawn } from "node:child_process";
var P = (p) => path3.resolve(process.cwd(), String(p).replace(/^~(?=$|\/)/, HOME));
var cap = (s, n = 2e4) => s.length > n ? s.slice(0, n / 2) + "\n...[truncated]...\n" + s.slice(-n / 2) : s;
var isBinary = (buf) => buf.subarray(0, 512).includes(0);
var undoStack = [];
function snap(f) {
  const ex = fs3.existsSync(f);
  if (ex) {
    try {
      if (fs3.statSync(f).size > 1e6) return;
    } catch {
      return;
    }
  }
  undoStack.push({ f, existed: ex, content: ex ? fs3.readFileSync(f, "utf8") : null, mode: ex ? fs3.statSync(f).mode & 511 : null });
  if (undoStack.length > 50) undoStack.shift();
}
function writeAtomic(f, content, mode) {
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs3.writeFileSync(tmp, content, { mode: mode == null ? 438 : mode });
    if (mode != null) fs3.chmodSync(tmp, mode);
    fs3.renameSync(tmp, f);
  } catch (e) {
    try {
      fs3.unlinkSync(tmp);
    } catch {
    }
    throw e;
  }
}
function undo() {
  const s = undoStack.pop();
  if (!s) return null;
  if (s.existed) writeAtomic(s.f, s.content, s.mode);
  else {
    try {
      fs3.unlinkSync(s.f);
    } catch {
    }
  }
  return path3.relative(process.cwd(), s.f) || s.f;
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
  for (const m of text.matchAll(/(?:^|\s)@([\w.\/~-]+)/g)) {
    const p = P(m[1]);
    if (seen.has(p)) continue;
    seen.add(p);
    try {
      const st = fs3.statSync(p);
      if (st.isFile() && st.size < 1e5) {
        const raw = fs3.readFileSync(p);
        if (isBinary(raw)) {
          att.push(`${m[1]} (skipped binary)`);
          continue;
        }
        const c = raw.toString("utf8");
        att.push(`${m[1]} (${c.split("\n").length} lines)`);
        extra += `

<file path="${m[1]}">
${c}
</file>`;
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
  fn("webfetch", "Fetch a URL and return its text (HTML stripped).", { url: S("http(s) url") }, ["url"])
];
function run(cmd, args, signal, timeout = 120) {
  return new Promise((res) => {
    if (signal && signal.aborted) {
      res({ ok: false, code: 130, text: "[aborted]" });
      return;
    }
    let done = false;
    const p = spawn(cmd, args, { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    let buf = "";
    const add = (d) => {
      buf += d;
      if (buf.length > 2e6) buf = buf.slice(-1e6);
    };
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
      if (signal) signal.removeEventListener("abort", kill);
      res(r);
    };
    const t = setTimeout(() => {
      kill();
      buf += "\n[timeout]";
    }, timeout * 1e3);
    if (signal) signal.addEventListener("abort", kill, { once: true });
    p.on("error", (e) => finish({ ok: false, text: "Error: " + e.message }));
    p.on("close", (code) => finish({ ok: code === 0, code, text: cap(buf) }));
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
function walk(root, re, acc, rel = "", max = 300) {
  if (acc.length >= max) return;
  let ents;
  try {
    ents = fs3.readdirSync(path3.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (acc.length >= max) return;
    if (e.name === ".git" || e.name === "node_modules") continue;
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) walk(root, re, acc, r, max);
    else if (re.test(r)) acc.push(r);
  }
}
function searchFiles(files, { relFor, re, signal }) {
  const hits = [];
  for (const f of files) {
    if (signal && signal.aborted) break;
    if (hits.length >= 200) break;
    let raw;
    try {
      const fst = fs3.statSync(f);
      if (fst.size > 2e6) continue;
      raw = fs3.readFileSync(f);
    } catch {
      continue;
    }
    if (isBinary(raw)) continue;
    const lines = raw.toString("utf8").split("\n");
    const rel = relFor(f);
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        hits.push(`${rel}:${i + 1}:${lines[i]}`);
        if (hits.length >= 200) break;
      }
    }
  }
  return hits.length ? hits.join("\n") : "no matches";
}
function pureGrep(pattern, targetPath, include, signal) {
  const re = new RegExp(pattern, "i");
  const base = P(targetPath || ".");
  const incRe = include ? globRe(include) : null;
  const files = [];
  const st = fs3.statSync(base);
  if (st.isFile()) files.push(base);
  else {
    const rels = [];
    walk(base, /.*/, rels, "", 2e3);
    for (const r of rels) {
      if (incRe && !incRe.test(path3.basename(r)) && !incRe.test(r)) continue;
      files.push(path3.join(base, r));
    }
  }
  return searchFiles(files, { relFor: (f) => st.isFile() ? targetPath || f : path3.relative(base, f), re, signal });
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
    const lib = u.protocol === "http:" ? http2 : https2;
    const req = lib.get(u, { headers: { "User-Agent": `ishcode/${VERSION}`, Accept: "text/html,text/plain,*/*" } });
    const { finish, cleanup } = wire(req, {
      signal,
      timeoutMs: 2e4,
      settle: (err, val) => err ? reject(err) : resolve(val)
    });
    req.on("error", (err) => finish(err));
    req.on("response", (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 4) {
        res.resume();
        cleanup();
        resolve(fetchText(new URL(res.headers.location, u).href, depth + 1, signal));
        return;
      }
      let b = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        b += d;
        if (b.length > 2e6) {
          const body = b.slice(0, 2e6);
          res.destroy();
          finish(null, { status: res.statusCode, body });
        }
      });
      res.on("end", () => finish(null, { status: res.statusCode, body: b }));
      res.on("error", (err) => finish(err));
    });
  });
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
        const st = fs3.statSync(f);
        if (st.isDirectory()) return { ok: true, text: cap(fs3.readdirSync(f, { withFileTypes: true }).map((e) => e.name + (e.isDirectory() ? "/" : "")).join("\n"), 3e4) };
        if (st.size > 2e6) return { ok: false, text: "Error: file exceeds 2 MB; use a smaller range or shell tools" };
        const raw = fs3.readFileSync(f);
        if (isBinary(raw)) return { ok: false, text: "Error: refusing to display a binary file" };
        const off = Math.max(1, Math.floor(Number(a.offset) || 1));
        const lim = Math.min(5e3, Math.max(1, Math.floor(Number(a.limit) || 2e3)));
        const lines = raw.toString("utf8").split("\n").slice(off - 1, off - 1 + lim);
        return { ok: true, text: cap(lines.map((l, i) => `${String(off + i).padStart(5)}	${l}`).join("\n"), 3e4) };
      }
      case "write": {
        if (signal && signal.aborted) return { ok: false, text: "[aborted]" };
        const f = P(a.path);
        const had = fs3.existsSync(f);
        if (had && fs3.lstatSync(f).isSymbolicLink()) return { ok: false, text: "Error: refusing to overwrite a symbolic link" };
        if (had && fs3.statSync(f).size > 2e6) return { ok: false, text: "Error: refusing to replace files over 2 MB; use shell tools instead" };
        if (had && fs3.statSync(f).isFile() && isBinary(fs3.readFileSync(f).subarray(0, 512))) return { ok: false, text: "Error: refusing to overwrite a binary file" };
        const old = had ? fs3.readFileSync(f, "utf8") : "";
        const mode = had ? fs3.statSync(f).mode & 511 : null;
        snap(f);
        fs3.mkdirSync(path3.dirname(f), { recursive: true });
        writeAtomic(f, a.content, mode);
        return { ok: true, text: `wrote ${Buffer.byteLength(a.content)} bytes to ${a.path}`, diff: had ? lineDiff(old, a.content) : { del: [], add: a.content.split("\n"), at: 1, isNew: true } };
      }
      case "edit": {
        if (signal && signal.aborted) return { ok: false, text: "[aborted]" };
        const f = P(a.path);
        if (fs3.lstatSync(f).isSymbolicLink()) return { ok: false, text: "Error: refusing to edit a symbolic link" };
        if (fs3.statSync(f).size > 2e6) return { ok: false, text: "Error: file exceeds 2 MB; use shell tools instead" };
        const raw = fs3.readFileSync(f);
        if (isBinary(raw.subarray(0, 512))) return { ok: false, text: "Error: refusing to edit a binary file" };
        const t = raw.toString("utf8");
        const n = a.old_string ? t.split(a.old_string).length - 1 : 0;
        if (n === 0) return { ok: false, text: "Error: old_string not found" };
        if (n > 1 && !a.replace_all) return { ok: false, text: `Error: old_string matches ${n} times; add context or set replace_all` };
        const updated = t.split(a.old_string).join(a.new_string);
        const mode = fs3.statSync(f).mode & 511;
        snap(f);
        writeAtomic(f, updated, mode);
        return { ok: true, text: `edited ${a.path} (${n} replacement${n > 1 ? "s" : ""})`, diff: lineDiff(t, updated) };
      }
      case "glob": {
        const acc = [];
        walk(P(a.path || "."), globRe(a.pattern), acc);
        return { ok: true, text: acc.join("\n") || "no matches" };
      }
      case "grep": {
        return { ok: true, text: pureGrep(a.pattern, a.path, a.include, signal) };
      }
      case "webfetch": {
        const r = await fetchText(a.url, 0, signal);
        return { ok: r.status < 400, text: cap(`[${r.status}]
` + htmlText(r.body), 15e3) };
      }
      default:
        return { ok: false, text: "Error: unknown tool " + name };
    }
  } catch (e) {
    return { ok: false, text: "Error: " + e.message };
  }
}
var toolLabel = (n, a) => ({ bash: a.command, read: a.path, write: a.path, edit: a.path, glob: a.pattern, grep: a.pattern + (a.path ? " " + a.path : ""), webfetch: a.url })[n] || "";

// src/agent.mjs
var ask = (q, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) {
    reject(new Error("aborted"));
    return;
  }
  const onAbort = () => reject(new Error("aborted"));
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  state.rl.question(q, { signal }, (ans) => {
    if (signal) signal.removeEventListener("abort", onAbort);
    resolve(ans);
  });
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
  const entry = { name, label, ok, text: (text || "").slice(0, 2e4), diff: diff || null, at: Date.now() };
  state.toolOutputs.unshift(entry);
  if (state.toolOutputs.length > 20) state.toolOutputs.length = 20;
  return 1;
}
function system() {
  let s = `You are ishcode, a terse terminal coding agent. You run inside iSH (Alpine Linux, i686, emulated, slow, little RAM) on an iPhone, and the user types on a phone keyboard, so keep replies short and action-oriented. Use tools to inspect and change files instead of guessing. Prefer small targeted commands (busybox userland; avoid heavy builds or installs unless asked). Read a file before editing it. Never dump large outputs. Working directory: ${process.cwd()}. Date: ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.`;
  for (const f of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      s += `

# ${f}
` + fs4.readFileSync(f, "utf8").slice(0, 8e3);
      break;
    } catch {
    }
  }
  return s;
}
function buildMessages() {
  const m = state.session.messages;
  const n = m.length;
  return m.map((x, i) => x.role === "tool" && i < n - 8 && typeof x.content === "string" && x.content.length > 1500 ? { ...x, content: x.content.slice(0, 1500) + "\n...[old output trimmed]" } : x);
}
async function compact(signal) {
  const m = state.session.messages;
  const users = m.map((x, i) => x.role === "user" ? i : -1).filter((i) => i >= 0);
  const cut = users.length >= 3 ? users[users.length - 2] : users[users.length - 1];
  if (cut == null || cut <= 0) return false;
  const transcript = m.slice(0, cut).map((x) => `[${x.role}] ` + (typeof x.content === "string" ? x.content : "") + (x.tool_calls ? " tool_calls: " + x.tool_calls.map((t) => t.function.name + " " + t.function.arguments).join("; ") : "")).join("\n").slice(-6e4);
  let summary = "";
  await chatStream({ model: cfg.model, stream: true, messages: [
    { role: "system", content: "Summarize this coding-session transcript for your own future context. Keep goals, decisions, files touched, commands run, current state and open TODOs. Dense, under 400 words." },
    { role: "user", content: transcript }
  ] }, signal, (j) => {
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
    const d = j.choices && j.choices[0] && j.choices[0].delta;
    if (d && d.content) summary += d.content;
  });
  if (!summary.trim()) return false;
  state.session.messages = [{ role: "user", content: "[Summary of earlier conversation]\n" + summary.trim() }, { role: "assistant", content: "Got it. Continuing." }, ...m.slice(cut)];
  state.lastCtx = 0;
  return true;
}
async function runTurn(signal) {
  const t0 = Date.now();
  const mdSt = { fence: false };
  for (let step = 0; step < 40; step++) {
    if (state.ctxMax && state.lastCtx > state.ctxMax * cfg.compactAt) {
      spinStart("compacting");
      try {
        if (await compact(signal)) {
          spinStop();
          out(` ${dim("context compacted")}
`);
        }
      } catch (e) {
        if (e.message === "aborted") throw e;
      }
      spinStop();
    }
    let text = "", pending = "", usage = null, shown = false;
    const calls = [];
    const t1 = Date.now();
    const body = { model: cfg.model, messages: [{ role: "system", content: system() }, ...buildMessages()], tools: TOOLS, stream: true, usage: { include: true } };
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
          if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
          if (j.usage) usage = j.usage;
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          if (!d) return;
          if (d.content) {
            first();
            text += d.content;
            pending += d.content;
            let i;
            while ((i = pending.indexOf("\n")) >= 0) {
              out(mdLine(pending.slice(0, i), mdSt) + "\n");
              pending = pending.slice(i + 1);
            }
          }
          for (const tc of d.tool_calls || []) {
            const k = tc.index != null ? tc.index : tc.id ? calls.length : Math.max(0, calls.length - 1);
            const c = calls[k] || (calls[k] = { id: "", name: "", args: "" });
            if (tc.id) c.id = tc.id;
            if (tc.function && tc.function.name) c.name += tc.function.name;
            if (tc.function && tc.function.arguments) c.args += tc.function.arguments;
          }
        });
        break;
      } catch (e) {
        spinStop();
        if (attempt < 2 && !shown && /^HTTP (429|5)/.test(e.message)) {
          await abortableSleep(2e3 * (attempt + 1), signal);
          continue;
        }
        throw e;
      }
    }
    spinStop();
    if (pending) out(mdLine(pending, mdSt) + "\n");
    if (usage && usage.prompt_tokens) state.lastCtx = usage.prompt_tokens;
    const real = calls.filter(Boolean);
    if (!real.length) {
      state.session.messages.push({ role: "assistant", content: text });
      const dur = (Date.now() - t0) / 1e3, sec = Math.max(0.1, (Date.now() - t1) / 1e3);
      const toks = usage && usage.completion_tokens ? usage.completion_tokens : Math.round(text.length / 4);
      out(`
 ${purple("Build")} ${dim(`\xB7 ${shortModel()} \xB7 ${dur.toFixed(1)}s \xB7 ${Math.round(toks / sec)} tok/s`)}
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
      let a = {}, parseErr = null;
      try {
        a = JSON.parse(c.args || "{}");
      } catch (e) {
        parseErr = e;
      }
      const label = safeTerminal(toolLabel(c.name, a)).replace(/\s+/g, " ").slice(0, Math.max(10, cols() - c.name.length - 6));
      out(` ${dim("\u25B8")} ${amber(safeTerminal(c.name))} ${dim(label)}
`);
      let r;
      if (parseErr) r = { ok: false, text: "Error: invalid JSON arguments: " + parseErr.message };
      else if (cfg.permission === "ask" && ["bash", "write", "edit"].includes(c.name)) {
        if (!state.rl) r = { ok: false, text: "Permission denied in one-shot mode; rerun with --yes to allow mutating tools" };
        else {
          const ans = (await ask(` ${amber("allow?")} ${dim("[Y/n]")} `, signal)).trim().toLowerCase();
          if (ans === "n" || ans === "no") r = { ok: false, text: "User denied permission" };
        }
      }
      if (!r) {
        spinStart("running");
        r = await execTool(c.name, a, signal);
        spinStop();
      }
      const refIdx = recordToolOutput(c.name, label, r.ok, r.text, r.diff);
      const lines = safeTerminal(r.text).split("\n").filter((l) => l.trim());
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
          d.del.slice(0, 8).forEach((l, i2) => out(`   ${red(String(d.at + i2).padStart(4) + " - " + safeTerminal(l).slice(0, w - 8))}
`));
          if (d.del.length > 8) out(`   ${dim("... +" + (d.del.length - 8) + " removed \xB7 /out " + refIdx)}
`);
          d.add.slice(0, 8).forEach((l, i2) => out(`   ${green(String(d.at + i2).padStart(4) + " + " + safeTerminal(l).slice(0, w - 8))}
`));
          if (d.add.length > 8) out(`   ${dim("... +" + (d.add.length - 8) + " added \xB7 /out " + refIdx)}
`);
        }
      }
      msgs.push({ role: "tool", tool_call_id: id, content: r.text || "(no output)" });
    }
    if (signal && signal.aborted) throw new Error("aborted");
  }
  out(`
 ${dim("stopped after 40 steps")}
`);
}

// src/main.mjs
var INIT = "Inspect this project (list the structure, read the key files) and write a concise AGENTS.md in the project root covering: what it is, how to build/test/run, layout, and conventions. Keep it under 40 lines.";
function initTabs() {
  const s = newSession();
  state.tabs = [s];
  state.activeTab = 0;
  state.session = s;
}
function switchTab(idx) {
  if (idx < 0 || idx >= state.tabs.length) return false;
  saveSession();
  state.activeTab = idx;
  state.session = state.tabs[idx];
  state.lastCtx = 0;
  return true;
}
initTabs();
async function refreshCtx() {
  state.ctxMax = Number(process.env.ISHCODE_CTXMAX) || await ctxLenFor(cfg.model);
}
function showPrompt() {
  const ctx = state.lastCtx ? "  " + dim(fmtK(state.lastCtx) + (state.ctxMax ? ` (${Math.round(state.lastCtx / state.ctxMax * 100)}%)` : "")) : "";
  const tab = state.tabs.length > 1 ? " " + dim(`\xB7 tab ${state.activeTab + 1}/${state.tabs.length}`) : "";
  const prov = isAnthropic() ? " " + dim("\xB7 anthropic") : "";
  const meta = `${purple("\u2503")} ${purple("Build")} ${dim("\xB7 " + shortModel())}${prov}${cfg.effort ? " " + dim("\xB7") + " " + amber(cfg.effort) : ""}${cfg.permission === "ask" ? " " + dim("\xB7 ask") : ""}${tab}${ctx}`;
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
  ["/tabs", "list open session tabs"],
  ["/tab <new|next|prev|n|close>", "manage session tabs"],
  ["/provider <auto|openai|anthropic>", "switch API provider"],
  ["/model <id>", "set model"],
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
    o.diff.del.forEach((l, i) => out(` ${red(String(o.diff.at + i).padStart(4) + " - " + safeTerminal(l))}
`));
    o.diff.add.forEach((l, i) => out(` ${green(String(o.diff.at + i).padStart(4) + " + " + safeTerminal(l))}
`));
  }
  safeTerminal(o.text).split("\n").forEach((l) => out(" " + (o.ok ? dim(l) : red(l)) + "\n"));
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
async function command(line) {
  const [cmd, ...rest] = line.slice(1).split(/\s+/);
  const arg = rest.join(" ").trim();
  const say = (s) => out(" " + s + "\n");
  try {
    const h = Object.prototype.hasOwnProperty.call(COMMANDS, cmd) ? COMMANDS[cmd] : null;
    if (!h) {
      say(red("unknown command") + dim(" (try /help or /menu)"));
      return;
    }
    await h(arg, say);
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
  say(`context: ${context} ${dim("\xB7 messages: " + state.session.messages.length)}`);
  say(`session: ${safeTerminal(state.session.title || "(untitled)")} ${dim("\xB7 " + state.session.id)}`);
};
var cmdExport = (arg, say) => {
  let format = "md", destination = arg.trim();
  const match = destination.match(/^(md|json)(?:\s+|$)/i);
  if (match) {
    format = match[1].toLowerCase();
    destination = destination.slice(match[0].length).trim();
  } else if (/\.json$/i.test(destination)) format = "json";
  const file = exportSession(state.session, format, destination || void 0);
  say(`exported ${format} to ${safeTerminal(path4.relative(process.cwd(), file) || file)}`);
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
    saveSession();
    const s = newSession();
    state.tabs.push(s);
    state.activeTab = state.tabs.length - 1;
    state.session = s;
    state.lastCtx = 0;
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
var cmdModel = async (arg, say) => {
  if (arg) {
    persist("model", arg);
    await refreshCtx();
  }
  say(`model: ${green(cfg.model)}${state.ctxMax ? dim(" \xB7 ctx " + fmtK(state.ctxMax)) : ""}`);
};
var cmdModels = async (arg, say) => {
  const all = await getModels();
  const f = arg.toLowerCase();
  const list = all.filter((m) => f === "free" ? m.id.endsWith(":free") : m.id.toLowerCase().includes(f)).slice(0, 15);
  if (!list.length) say(dim("no match"));
  list.forEach((m) => say(`${green(m.id)} ${dim(fmtK(m.context_length || 0))}`));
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
  say(`permissions: ${amber(cfg.permission)}`);
};
var cmdCompact = async (arg, say) => {
  spinStart("compacting");
  const ok = await compact(new AbortController().signal);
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
  const all = listSessions();
  if (!arg) {
    if (!all.length) say(dim("no saved sessions"));
    all.forEach((s2, i) => say(`${amber(String(i + 1))} ${safeTerminal(s2.title || "(untitled)")} ${dim("\xB7 " + s2.messages.length + " msgs \xB7 " + safeTerminal(s2.cwd))}`));
    return;
  }
  const s = all[parseInt(arg, 10) - 1];
  if (!s) {
    say(red("no such session"));
    return;
  }
  saveSession();
  state.session = s;
  state.tabs[state.activeTab] = s;
  state.lastCtx = 0;
  say(`resumed ${green(safeTerminal(s.title || s.id))} ${dim("(" + s.messages.length + " messages)")}`);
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
usage: ishcode [--model ID] [--no-color]                 interactive
       ishcode [--yes] [--model ID] [--no-color] "prompt" one-shot

--yes         allow bash/write/edit tools in one-shot mode (default: denied)
--model ID    use a model for this run (default: ${cfg.model})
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
  let oneShotYes = false, promptArgs = [], parsingOptions = true;
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (parsingOptions && a === "--yes") {
      oneShotYes = true;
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
  if (oneShotYes && !promptArgs.length) {
    out("--yes is only valid with a one-shot prompt\n");
    process.exitCode = 2;
    return;
  }
  if (promptArgs.length) {
    if (oneShotYes) cfg.permission = "auto";
    if (!activeKey()) {
      out("no API key: set OPENROUTER_API_KEY or ANTHROPIC_API_KEY, or run ishcode once to enter it\n");
      process.exit(1);
    }
    state.session.messages.push({ role: "user", content: promptArgs.join(" ") });
    state.session.title = promptArgs.join(" ").slice(0, 60);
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
    hist = fs5.readFileSync(HIST_FILE, "utf8").split("\n").filter(Boolean).slice(-200).reverse();
  } catch {
  }
  state.rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY, historySize: 200, history: hist });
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
  rl.on("line", (raw) => {
    if (busy) return;
    pend.push(raw);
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
    if (!/^\/key(\s|$)/.test(line)) {
      try {
        fs5.mkdirSync(path4.dirname(HIST_FILE), { recursive: true });
        fs5.appendFileSync(HIST_FILE, line.replace(/\n/g, " ") + "\n", { mode: 384 });
      } catch {
      }
    }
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
      await command(line);
      showPrompt();
      return;
    } else if (line[0] === "!") {
      panel(line);
      busy = true;
      ac = new AbortController();
      spinStart("running");
      const r = await run("sh", ["-c", line.slice(1)], ac.signal, 60);
      spinStop();
      r.text.split("\n").forEach((l) => out(" " + dim(l) + "\n"));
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
    panel(line);
    const m = expandMentions(send);
    m.attached.forEach((x) => out(` ${dim("+ " + x)}
`));
    busy = true;
    ac = new AbortController();
    state.session.messages.push({ role: "user", content: m.text });
    if (!state.session.title) state.session.title = line.slice(0, 60);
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
main();
