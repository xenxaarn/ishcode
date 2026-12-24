import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { cfg, state } from '../src/config.mjs';
import { setQuiet } from '../src/term.mjs';
import { toolPermission } from '../src/permissions.mjs';
import { execTool, undo, run } from '../src/tools.mjs';
import { repairHistory } from '../src/session.mjs';
import { runTurn } from '../src/agent.mjs';

async function inTmp(fn) {
  const old = process.cwd(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-reg-'));
  process.chdir(dir);
  try { await fn(dir); } finally { process.chdir(old); fs.rmSync(dir, { recursive: true, force: true }); }
}
function withRules(mode, rules, fn) {
  const saved = [cfg.permission, cfg.permissionRules];
  cfg.permission = mode; cfg.permissionRules = rules;
  try { fn(); } finally { [cfg.permission, cfg.permissionRules] = saved; }
}
const sh = command => toolPermission('bash', { command });

test('shell rules cannot be bypassed with chains or newlines', () => {
  withRules('ask', [{ action: 'shell', resource: 'git status*', effect: 'allow' }], () => {
    assert.equal(sh('git status --short 2>&1'), 'allow');
    for (const c of ['git status; rm -rf x', 'git status && rm x', 'git status\nrm x', 'git status $(rm x)', 'git status > f']) assert.equal(sh(c), 'ask', c);
  });
  withRules('auto', [{ action: 'shell', resource: 'rm *', effect: 'deny' }], () => {
    for (const c of ['rm -rf x', 'ls; rm x', 'ls\nrm x', 'ls && rm x\necho']) assert.equal(sh(c), 'deny', c);
  });
});

test('path rules apply to aliases and allow rules cannot be traversed', () => inTmp(dir => {
  withRules('auto', [{ action: 'edit', resource: '.env*', effect: 'deny' }], () => {
    for (const p of ['.env', './.env', 'a/../.env', path.join(process.cwd(), '.env')]) assert.equal(toolPermission('write', { path: p }), 'deny', p);
  });
  withRules('ask', [{ action: 'edit', resource: 'src/*', effect: 'allow' }], () => {
    assert.equal(toolPermission('write', { path: 'src/a' }), 'allow');
    assert.equal(toolPermission('write', { path: 'src/../.env' }), 'ask');
  });
}));

test('edit without new_string leaves the file alone', () => inTmp(async () => {
  fs.writeFileSync('a.txt', 'one two');
  assert.equal((await execTool('edit', { path: 'a.txt', old_string: 'two' })).ok, false);
  assert.equal(fs.readFileSync('a.txt', 'utf8'), 'one two');
}));

test('undo after an unsnapshotted large write does not revert another file', () => inTmp(async () => {
  await execTool('write', { path: 'small', content: 'keep' });
  fs.writeFileSync('big', 'x'.repeat(1.5e6));
  await execTool('write', { path: 'big', content: 'new' });
  assert.throws(() => undo(), /cannot undo/);
  assert.equal(fs.readFileSync('small', 'utf8'), 'keep');
}));

test('a background child does not hang run()', async () => {
  const t0 = Date.now();
  const r = await run('sh', ['-c', 'sleep 5 & echo hi'], null, 30);
  assert.equal(r.ok, true); assert.match(r.text, /hi/);
  assert.ok(Date.now() - t0 < 3000);
});

test('repairHistory fills missing results and drops bad arguments', () => {
  const call = (id, args) => ({ id, type: 'function', function: { name: 'read', arguments: args } });
  const fixed = repairHistory([{ role: 'assistant', tool_calls: [call('a', '{}'), call('b', '{"pa')] }, { role: 'tool', tool_call_id: 'a', content: 'ok' }, { role: 'user', content: 'next' }]);
  assert.deepEqual(fixed.map(m => m.role), ['assistant', 'tool', 'tool', 'user']);
  assert.equal(fixed[2].tool_call_id, 'b');
  assert.equal(fixed[0].tool_calls[1].function.arguments, '{}');
});

test('runTurn retries a dropped connection and sends repaired history', async () => {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', d => (b += d));
    req.on('end', () => {
      bodies.push(JSON.parse(b));
      if (bodies.length === 1) { req.socket.destroy(); return; }
      res.end('data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const saved = { ...cfg };
  Object.assign(cfg, { baseURL: `http://127.0.0.1:${server.address().port}`, provider: 'openai', apiKey: 'test' });
  state.session = { agent: 'explore', messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'read', arguments: '{}' } }] }, { role: 'user', content: 'continue' }] };
  setQuiet(true);
  try {
    await runTurn(new AbortController().signal);
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[1].messages.map(m => m.role), ['system', 'assistant', 'tool', 'user']);
    assert.equal(state.session.messages.at(-1).content, 'done');
  } finally { setQuiet(false); Object.assign(cfg, saved); server.close(); }
});
