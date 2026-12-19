import test from 'node:test';
import assert from 'node:assert/strict';
import { cfg } from '../src/config.mjs';
import { toolPermission, permissionFor, validatePermissionRule } from '../src/permissions.mjs';
import { toolsForAgent } from '../src/tools.mjs';

test('permission rules are ordered, scoped, and default-safe', () => {
  const oldMode = cfg.permission;
  const oldRules = cfg.permissionRules;
  try {
    cfg.permission = 'ask';
    cfg.permissionRules = [];
    assert.equal(toolPermission('read', { path: 'src/main.mjs' }), 'allow');
    assert.equal(toolPermission('bash', { command: 'git status' }), 'ask');
    cfg.permissionRules = [
      { action: 'shell', resource: 'git *', effect: 'allow' },
      { action: 'shell', resource: 'git push*', effect: 'deny' },
      { action: 'edit', resource: '.env*', effect: 'deny' },
    ];
    assert.equal(toolPermission('bash', { command: 'git status --short' }), 'allow');
    assert.equal(toolPermission('bash', { command: 'git push origin main' }), 'deny');
    assert.equal(toolPermission('write', { path: '.env.local' }), 'deny');
    cfg.permissionRules.push({ action: 'mcp_*', resource: '*', effect: 'allow' });
    assert.equal(toolPermission('mcp_demo_echo', {}), 'allow');
    assert.equal(permissionFor('edit', 'src/app.mjs'), 'ask');
  } finally {
    cfg.permission = oldMode;
    cfg.permissionRules = oldRules;
  }
});

test('auto mode changes defaults but explicit denies still win', () => {
  const oldMode = cfg.permission;
  const oldRules = cfg.permissionRules;
  try {
    cfg.permission = 'auto';
    cfg.permissionRules = [{ action: 'edit', resource: 'secrets/*', effect: 'deny' }];
    assert.equal(toolPermission('edit', { path: 'src/main.mjs' }), 'allow');
    assert.equal(toolPermission('edit', { path: 'secrets/token.txt' }), 'deny');
  } finally {
    cfg.permission = oldMode;
    cfg.permissionRules = oldRules;
  }
});

test('permission rules validate effect, action, and resource', () => {
  assert.deepEqual(validatePermissionRule({ action: 'shell', resource: 'git status*', effect: 'allow' }), {
    action: 'shell', resource: 'git status*', effect: 'allow',
  });
  assert.throws(() => validatePermissionRule({ action: 'shell', resource: '*', effect: 'maybe' }), /effect/);
});

test('plan and explore profiles expose only read-only tools', () => {
  for (const role of ['plan', 'explore']) {
    const names = toolsForAgent(role).map(tool => tool.function.name);
    assert.deepEqual(names.sort(), ['glob', 'grep', 'read', 'webfetch']);
  }
  const build = toolsForAgent('build').map(tool => tool.function.name);
  assert.ok(build.includes('write'));
  assert.ok(build.includes('subagent'));
});
