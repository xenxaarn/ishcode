import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { MCP_FILE, VERSION } from './config.mjs';
import { LIMITS, boundText } from './memory.mjs';

const runtimes = new Map();
const toolIndex = new Map();
let loaded = false;
let definitions = [];
let failures = [];
let configuredNames = [];

const MAX_SERVERS = 16;
const MAX_TOOLS = 64;
const REQUEST_TIMEOUT = 60000;

function readConfig(configPath = MCP_FILE) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    try { fs.chmodSync(configPath, 0o600); } catch {}
  }
  catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`cannot read MCP config ${configPath}: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('MCP config must be a JSON object');
  const servers = parsed.servers || {};
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('MCP config "servers" must be an object');
  return servers;
}

const safeName = value => String(value).replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'tool';
function serverEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/(API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key)) env[key] = value;
  }
  return { ...env, ...extra };
}

class StdioClient {
  constructor(name, spec) {
    this.name = name;
    this.child = spawn(spec.command, spec.args || [], {
      cwd: spec.cwd || process.cwd(),
      env: serverEnv(spec.env || {}),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.pending = new Map();
    this.buffer = '';
    this.nextId = 1;
    this.closed = false;
    this.stderr = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => this.onData(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-4000); if (this.stderr.length > 8000) this.stderr = this.stderr.slice(-4000); });
    this.child.on('error', error => this.failAll(error));
    this.child.on('close', code => {
      this.closed = true;
      this.failAll(new Error(`MCP server ${this.name} exited (${code})${this.stderr ? ': ' + this.stderr.trim() : ''}`));
    });
  }

  onData(chunk) {
    if (this.buffer.length + chunk.length > LIMITS.MAX_MCP_BUF) {
      this.buffer = '';
      this.failAll(new Error(`MCP server ${this.name} sent too much buffered output`));
      this.child.kill();
      return;
    }
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      if (line.length > LIMITS.MAX_MCP_BUF) {
        this.buffer = '';
        this.failAll(new Error(`MCP server ${this.name} sent an oversized line`));
        this.child.kill();
        return;
      }
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id == null) continue;
      const waiter = this.pending.get(String(message.id));
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      this.pending.delete(String(message.id));
      if (message.error) waiter.reject(new Error(message.error.message || boundText(JSON.stringify(message.error), 300)));
      else waiter.resolve(message.result || {});
    }
    if (this.buffer.length > LIMITS.MAX_MCP_BUF) {
      this.buffer = '';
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
      const onSpawn = () => { cleanup(); resolve(); };
      const onError = error => { cleanup(); reject(error); };
      const cleanup = () => {
        this.child.removeListener('spawn', onSpawn);
        this.child.removeListener('error', onError);
      };
      this.child.once('spawn', onSpawn);
      this.child.once('error', onError);
    });
  }

  request(method, params = {}, signal = null) {
    if (this.closed) return Promise.reject(new Error(`MCP server ${this.name} is closed`));
    if (signal && signal.aborted) return Promise.reject(new Error('aborted'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const key = String(id);
      const onAbort = () => {
        const waiter = this.pending.get(key);
        if (!waiter) return;
        clearTimeout(waiter.timer);
        this.pending.delete(key);
        reject(new Error('aborted'));
      };
      const timer = setTimeout(() => {
        this.pending.delete(key);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(new Error(`MCP ${method} timed out after ${REQUEST_TIMEOUT / 1000}s`));
      }, REQUEST_TIMEOUT);
      this.pending.set(key, {
        timer,
        resolve: value => { if (signal) signal.removeEventListener('abort', onAbort); resolve(value); },
        reject: error => { if (signal) signal.removeEventListener('abort', onAbort); reject(error); },
      });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(key);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    });
  }

  notify(method, params = {}) {
    if (this.closed) return;
    try { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); } catch {}
  }

  async initialize() {
    await this.waitForSpawn();
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'ishcode', version: VERSION },
    });
    this.notify('notifications/initialized');
  }

  close(force = false) {
    if (this.closed) return;
    this.failAll(new Error(`MCP server ${this.name} disconnected`));
    try { this.child.stdin.end(); } catch {}
    const child = this.child;
    if (force) { try { child.kill(); } catch {} return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 500);
    if (timer.unref) timer.unref();
  }
}

function normalizeSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { type: 'object', properties: {} };
  let result;
  try { result = JSON.parse(JSON.stringify(schema)); }
  catch { return { type: 'object', properties: {} }; }
  if (JSON.stringify(result).length > LIMITS.MAX_MCP_SCHEMA) return { type: 'object', properties: {} };
  if (!result.type) result.type = 'object';
  if (result.type === 'object' && (!result.properties || typeof result.properties !== 'object')) result.properties = {};
  return result;
}

export async function getMcpTools(force = false, configPath = MCP_FILE) {
  if (loaded && !force) return definitions;
  if (force) closeMcp();
  loaded = true;
  definitions = [];
  toolIndex.clear();
  failures = [];
  let servers;
  try { servers = readConfig(configPath); }
  catch (error) { failures.push(error.message); return definitions; }
  const entries = Object.entries(servers).slice(0, MAX_SERVERS);
  configuredNames = entries.map(([name]) => name);
  for (const [serverName, spec] of entries) {
    if (!spec || typeof spec.command !== 'string' || !spec.command.trim() || !Array.isArray(spec.args || []) || !(spec.args || []).every(x => typeof x === 'string') || (spec.env != null && (typeof spec.env !== 'object' || Array.isArray(spec.env) || !Object.values(spec.env).every(x => typeof x === 'string')))) {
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
      const listed = await client.request('tools/list', {});
      for (const tool of (listed.tools || [])) {
        if (definitions.length >= MAX_TOOLS) break;
        if (!tool || typeof tool.name !== 'string') continue;
        const exposedName = `mcp_${safeName(serverName)}_${safeName(tool.name)}`;
        if (toolIndex.has(exposedName)) { failures.push(`${serverName}/${tool.name}: duplicate normalized tool name`); continue; }
        const schema = normalizeSchema(tool.inputSchema || tool.input_schema);
        definitions.push({
          type: 'function',
          function: {
            name: exposedName,
            description: `[MCP ${serverName}] ${String(tool.description || tool.name).slice(0, 1000)}`,
            parameters: schema,
          },
        });
        toolIndex.set(exposedName, { client, serverName, toolName: tool.name });
      }
    } catch (error) {
      failures.push(`${serverName}: ${error.message}`);
      const client = runtimes.get(serverName);
      if (client) { client.close(); runtimes.delete(serverName); }
    }
  }
  return definitions;
}

export function isMcpTool(name) { return toolIndex.has(name); }
export async function callMcpTool(name, args, signal) {
  const info = toolIndex.get(name);
  if (!info) return { ok: false, text: 'Error: MCP tool is no longer available; run /mcp reload' };
  try {
    const result = await info.client.request('tools/call', { name: info.toolName, arguments: args || {} }, signal);
    const blocks = Array.isArray(result.content) ? result.content.slice(0, 100) : [];
    let text = '';
    for (const block of blocks) {
      if (text.length >= 30000) break;
      const part = block && block.type === 'text' ? String(block.text || '').slice(0, 30000) : `[${block && block.type || 'content'} result omitted]`;
      text += (text ? '\n' : '') + part;
    }
    const bounded = text.length > 30000 ? text.slice(0, 30000) + '\n...[MCP output truncated]' : text;
    return { ok: !result.isError, text: bounded || '(no text output)' };
  } catch (error) { return { ok: false, text: `MCP ${info.serverName}/${info.toolName}: ${error.message}` }; }
}

export function mcpStatus() {
  return { configured: runtimes.size, servers: [...configuredNames], tools: definitions.length, failures: [...failures], configPath: MCP_FILE };
}

export function closeMcp(force = false) {
  for (const client of runtimes.values()) client.close(force);
  runtimes.clear();
  toolIndex.clear();
  definitions = [];
  configuredNames = [];
  failures = [];
  loaded = false;
}

process.once('exit', () => closeMcp(true));
