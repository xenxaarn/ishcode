import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export const VERSION = '0.3.0';
export const HOME = os.homedir();
export const CFG_DIR = path.join(HOME, '.config', 'ishcode');
export const CFG_FILE = path.join(CFG_DIR, 'config.json');
export const SESS_DIR = path.join(HOME, '.local', 'share', 'ishcode', 'sessions');
export const HIST_FILE = path.join(HOME, '.local', 'share', 'ishcode', 'history');
const DEFAULTS = { apiKey: '', baseURL: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat-v3.1:free', effort: '', permission: 'auto', compactAt: 0.8 };
let fileCfg = {};
try { fileCfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch {}
export const cfg = { ...DEFAULTS, ...fileCfg };
if (process.env.OPENROUTER_API_KEY) cfg.apiKey = process.env.OPENROUTER_API_KEY;
if (process.env.ISHCODE_BASE) cfg.baseURL = process.env.ISHCODE_BASE;
export function persist(k, v) {
  cfg[k] = v; fileCfg[k] = v;
  fs.mkdirSync(CFG_DIR, { recursive: true });
  const tmp = `${CFG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(fileCfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CFG_FILE);
  try { fs.chmodSync(CFG_FILE, 0o600); } catch {}
}
export const state = { session: null, rl: null, lastCtx: 0, ctxMax: 0 };
