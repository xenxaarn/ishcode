import { cfg } from './config.mjs';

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
  try { return new RegExp('^' + source + '$').test(String(value)); }
  catch { return false; }
}

export function permissionFor(action, resource = '', fallback = 'ask') {
  const rules = Array.isArray(cfg.permissionRules) ? cfg.permissionRules : [];
  let decision = null;
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    if (typeof rule.action !== 'string' || !wildcard(rule.action, action)) continue;
    if (typeof rule.resource !== 'string' || !wildcard(rule.resource, resource)) continue;
    if (['allow', 'ask', 'deny'].includes(rule.effect)) decision = rule.effect;
  }
  return decision || fallback;
}

export function toolPermission(name, args = {}) {
  const spec = DEFAULTS[name];
  if (spec) {
    const sensitive = ['bash', 'write', 'edit', 'subagent'].includes(name);
    const fallback = sensitive ? (cfg.permission === 'auto' ? 'allow' : 'ask') : 'allow';
    return permissionFor(spec.action, spec.resource(args), fallback);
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
