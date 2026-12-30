import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LIMITS } from './memory.mjs';
export const VERSION = '0.17.1';
export const HOME = os.homedir();
export const CFG_DIR = path.join(HOME, '.config', 'ishcode');
export const CFG_FILE = path.join(CFG_DIR, 'config.json');
export const MCP_FILE = path.join(CFG_DIR, 'mcp.json');
export const SESS_DIR = path.join(HOME, '.local', 'share', 'ishcode', 'sessions');
export const HIST_FILE = path.join(HOME, '.local', 'share', 'ishcode', 'history');
const DEFAULTS = {
  apiKey: '',
  anthropicKey: '',
  provider: 'auto', // 'auto' | 'openai' | 'anthropic'
  baseURL: 'https://openrouter.ai/api/v1',
  model: 'deepseek/deepseek-v4.1-flash-1214:free',
  effort: '',
  permission: 'ask',
  permissionRules: [],
  compactAt: 0.8,
};
let fileCfg = {};
try { fileCfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch {}
export const cfg = { ...DEFAULTS, ...fileCfg };
try { if (fs.existsSync(CFG_FILE)) fs.chmodSync(CFG_FILE, 0o600); } catch {}
if (process.env.OPENROUTER_API_KEY) cfg.apiKey = process.env.OPENROUTER_API_KEY;
if (process.env.ANTHROPIC_API_KEY) cfg.anthropicKey = process.env.ANTHROPIC_API_KEY;
if (process.env.ISHCODE_BASE) cfg.baseURL = process.env.ISHCODE_BASE;
if (process.env.ISHCODE_PROVIDER) cfg.provider = process.env.ISHCODE_PROVIDER;

export function isAnthropic() {
  if (cfg.provider === 'anthropic') return true;
  if (cfg.provider === 'openai') return false;
  return /anthropic\.com/i.test(cfg.baseURL) || (/^claude-/i.test(cfg.model) && !!cfg.anthropicKey && !process.env.ISHCODE_BASE);
}
export function activeKey() {
  return isAnthropic() ? (cfg.anthropicKey || cfg.apiKey) : cfg.apiKey;
}
export function persist(k, v) {
  cfg[k] = v; fileCfg[k] = v;
  if (k === 'permissionRules' && Array.isArray(v)) fileCfg[k] = v.slice(0, 100);
  fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(CFG_DIR, 0o700); } catch {}
  const tmp = `${CFG_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(fileCfg, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, CFG_FILE);
    try { fs.chmodSync(CFG_FILE, 0o600); } catch {}
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}
export const state = { session: null, tabs: [], activeTab: 0, toolOutputs: [], rl: null, lastCtx: 0, ctxMax: LIMITS.DEFAULT_CTX_MAX, subagentDepth: 0, grants: new Set(), modelList: [], asking: false };
export const shortModel = () => (cfg.model || '').split('/').pop();
