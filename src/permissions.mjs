import path from 'node:path';
import { cfg, HOME } from './config.mjs';

const DEFAULTS = {
  bash: { action: 'shell', resource: a => a.command || '' },
  write: { action: 'edit', resource: a => a.path || '' },
  edit: { action: 'edit', resource: a => a.path || '' },
  read: { action: 'read', resource: a => a.path || '' },
  glob: { action: 'glob', resource: a => a.pattern || '' },
  grep: { action: 'grep', resource: a => a.pattern || '' },
  webfetch: { action: 'webfetch', resource: a => a.url || '' },
  subagent: { action: 'subagent', resource: a => a.agent || 'explore' },
};

function wildcard(pattern, value) {
  let source = '';
  for (const ch of String(pattern)) {
    if (ch === '*') source += '.*';
    else if (ch === '?') source += '.';
    else source += ('\\^$+?.()|[]{}'.includes(ch) ? '\\' + ch : ch);
  }
  // 's' lets '*' span newlines, so multi-line commands cannot slip past a rule.
  try { return new RegExp('^' + source + '$', 's').test(String(value)); }
  catch { return false; }
}

// `values` are aliases of one resource. `allowValues` limits which of them may grant access.
function matchRules(action, values, allowValues = values) {
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
  let decision = null;
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    if (typeof rule.action !== 'string' || !wildcard(rule.action, action)) continue;
    if (typeof rule.resource !== 'string' || !['allow', 'ask', 'deny'].includes(rule.effect)) continue;
    const candidates = rule.effect === 'allow' ? allowValues : values;
    if (candidates.some(v => wildcard(rule.resource, v))) decision = rule.effect;
  }
  return decision;
}

export function permissionFor(action, resource = '', fallback = 'ask') {
  return matchRules(action, [resource]) || fallback;
}

const RANK = { allow: 0, ask: 1, deny: 2 };

// Each command in a chain must pass on its own: `git status*` must not allow
// `git status; rm -rf x`. This is a guard rail, not a shell parser or a sandbox.
function shellPermission(command, fallback) {
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
  const exact = rules.some(r => r && r.effect === 'allow' && r.resource === command);
  const whole = matchRules('shell', [command]);
  if (whole === 'deny') return 'deny';
  const plain = command.replace(/\d*>&\d+/g, '').replace(/\d*>\s*\/dev\/null/g, '');
  const parts = plain.split(/\n|;|&&|\|\||\||&/).map(p => p.trim()).filter(Boolean);
  if (parts.length < 2 && !/[`>]|\$\(|<\(/.test(plain)) return whole || fallback;
  if (exact && whole === 'allow') return 'allow';
  let worst = 'allow';
  for (const part of parts) {
    const d = matchRules('shell', [part]) || fallback;
    if (RANK[d] > RANK[worst]) worst = d;
  }
  // Substitutions and redirects can do more than the prefix says: ignore allow rules.
  if (/[`>]|\$\(|<\(/.test(plain) && RANK[fallback] > RANK[worst]) worst = fallback;
  return worst;
}

function pathPermission(action, raw, fallback) {
  if (!raw) return permissionFor(action, raw, fallback);
  const abs = path.resolve(process.cwd(), raw.replace(/^~(?=$|\/)/, HOME));
  const real = [path.relative(process.cwd(), abs) || '.', abs];
  return matchRules(action, [raw, ...real], real) || fallback;
}

export function toolPermission(name, args = {}) {
  const spec = DEFAULTS[name];
  if (spec) {
    const sensitive = ['bash', 'write', 'edit', 'subagent'].includes(name);
    const fallback = sensitive ? (cfg.permission === 'auto' ? 'allow' : 'ask') : 'allow';
    const resource = String(spec.resource(args));
    if (name === 'bash') return shellPermission(resource, fallback);
    if (['read', 'write', 'edit'].includes(name)) return pathPermission(spec.action, resource, fallback);
    return permissionFor(spec.action, resource, fallback);
  }
  // MCP tools are explicitly named mcp_<server>_<tool>; the whole tool name is the rule action.
  if (name.startsWith('mcp_')) {
    return permissionFor(name, '*', cfg.permission === 'auto' ? 'allow' : 'ask');
  }
  return 'deny';
}

export function validatePermissionRule(rule) {
  if (!rule || typeof rule !== 'object') throw new Error('invalid permission rule');
  if (typeof rule.action !== 'string' || !/^[a-z*?][a-z0-9_*?-]{0,63}$/i.test(rule.action)) throw new Error('invalid action');
  if (typeof rule.resource !== 'string' || !rule.resource.trim() || rule.resource.length > 300) throw new Error('resource must be 1–300 characters');
  if (!['allow', 'ask', 'deny'].includes(rule.effect)) throw new Error('effect must be allow, ask, or deny');
  return { action: rule.action, resource: rule.resource, effect: rule.effect };
}

export const DEFAULT_PERMISSION_ACTIONS = ['shell', 'edit', 'read', 'glob', 'grep', 'webfetch', 'subagent', 'mcp_*'];
