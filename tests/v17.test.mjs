import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// Point HOME at a scratch directory before config.mjs reads it.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-home-'));
const { cfg, state, SESS_DIR } = await import('../src/config.mjs');
const { toolPermission } = await import('../src/permissions.mjs');
const { execTool } = await import('../src/tools.mjs');
const { compact, runTurn, approvalPreview } = await import('../src/agent.mjs');
const { resolveModel } = await import('../src/api.mjs');
const { completeLine } = await import('../src/complete.mjs');
const { safeTerminal, setQuiet } = await import('../src/term.mjs');

async function inTmp(fn) {
  const old = process.cwd(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-v17-'));
  process.chdir(dir);
  try { await fn(dir); } finally { process.chdir(old); fs.rmSync(dir, { recursive: true, force: true }); }
}
async function withCfg(values, fn) {
  const saved = { ...cfg };
  Object.assign(cfg, values);
  try { await fn(); } finally { Object.assign(cfg, saved); }
}
async function withServer(reply, fn) {
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', d => (b += d));
    req.on('end', () => reply(JSON.parse(b), res));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    await withCfg({ baseURL: `http://127.0.0.1:${server.address().port}`, provider: 'openai', apiKey: 'test' }, fn);
  } finally { server.close(); }
}
const sse = delta => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`;
const call = { id: 'a', type: 'function', function: { name: 'read', arguments: '{}' } };

test('read rules cover grep and symlinks', () => inTmp(async () => {
  fs.writeFileSync('.env', 'SECRET=abc\n');
  fs.writeFileSync('ok.txt', 'SECRET is documented here\n');
  fs.symlinkSync('.env', 'innocent');
  await withCfg({ permissionRules: [{ action: 'read', resource: '.env*', effect: 'deny' }] }, async () => {
    assert.equal(toolPermission('read', { path: 'innocent' }), 'deny');
    const { text } = await execTool('grep', { pattern: 'SECRET' });
    assert.doesNotMatch(text, /abc/);
    assert.match(text, /ok\.txt/);
    assert.match(text, /2 file\(s\) skipped/);
  });
}));

test('allow rules do not follow a symlinked directory out of scope', () => inTmp(async () => {
  fs.mkdirSync('src'); fs.mkdirSync('other'); fs.symlinkSync('../other', 'src/link');
  await withCfg({ permission: 'ask', permissionRules: [{ action: 'edit', resource: 'src/*', effect: 'allow' }] }, () => {
    assert.equal(toolPermission('write', { path: 'src/new.js' }), 'allow');
    assert.equal(toolPermission('write', { path: 'src/link/new.js' }), 'ask');
  });
}));

test('deny rules see inside substitutions and subshells', () => withCfg(
  { permission: 'auto', permissionRules: [{ action: 'shell', resource: 'rm *', effect: 'deny' }] }, () => {
    for (const command of ['echo $(rm x)', 'echo `rm x`', '(rm x)', '{ rm x; }']) assert.equal(toolPermission('bash', { command }), 'deny', command);
    assert.equal(toolPermission('bash', { command: 'echo ${HOME}' }), 'allow');
  }));

test('a carriage return cannot hide part of a command', () => {
  assert.equal(safeTerminal('rm -rf x\recho safe'), 'rm -rf x\necho safe');
});

test('approval preview shows what the one-line label cuts off', () => {
  const command = 'echo start; echo HIDDEN_TAIL';
  assert.match(approvalPreview('bash', { command }, command.slice(0, 10)), /HIDDEN_TAIL/);
  assert.equal(approvalPreview('bash', { command }, command), '');
  assert.match(approvalPreview('edit', { old_string: 'a', new_string: 'b' }, 'f'), /- a\n\+ b/);
});

test('truncated reads say so', () => inTmp(async () => {
  fs.writeFileSync('n.txt', '1\n2\n3\n');
  assert.match((await execTool('read', { path: 'n.txt', limit: 2 })).text, /lines 1-2 of 3; use offset 3/);
  assert.doesNotMatch((await execTool('read', { path: 'n.txt' })).text, /for more/);
}));

test('compaction works inside one long turn, repeatedly', async () => {
  const step = [{ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'a', content: 'x' }];
  const steps = () => Array(4).fill(step).flat();
  state.session = { id: 't', messages: [{ role: 'user', content: 'ORIGINAL TASK' }, ...steps()] };
  await withServer((body, res) => res.end(sse({ content: 'summary' })), async () => {
    for (let round = 0; round < 2; round++) {
      assert.equal(await compact(new AbortController().signal), true);
      const m = state.session.messages;
      assert.deepEqual(m.map(x => x.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
      assert.equal(m[0].content.split('ORIGINAL TASK').length, 2);
      state.session.messages.push(...steps());
    }
  });
});

test('a finished tool step is saved even if the next request fails', () => inTmp(async () => {
  state.session = { id: 'saved', cwd: process.cwd(), agent: 'explore', messages: [{ role: 'user', content: 'go' }] };
  let n = 0;
  setQuiet(true);
  try {
    await withServer((body, res) => {
      if (n++ === 0) res.end(sse({ tool_calls: [{ index: 0, id: 'g', function: { name: 'glob', arguments: '{"pattern":"*"}' } }] }));
      else { res.statusCode = 400; res.end('nope'); }
    }, async () => { await assert.rejects(runTurn(new AbortController().signal), /HTTP 400/); });
  } finally { setQuiet(false); }
  const saved = JSON.parse(fs.readFileSync(path.join(SESS_DIR, 'saved.json'), 'utf8'));
  assert.deepEqual(saved.messages.map(m => m.role), ['user', 'assistant', 'tool']);
}));

test('a 200 response without a stream is an error, not an empty reply', async () => {
  state.session = { id: 'e', agent: 'explore', messages: [{ role: 'user', content: 'go' }] };
  setQuiet(true);
  try {
    await withServer((body, res) => res.end('{"error":"model offline"}'), async () => {
      await assert.rejects(runTurn(new AbortController().signal), /model offline/);
    });
  } finally { setQuiet(false); }
});

test('session grants replace only the default prompt', () => withCfg(
  { permission: 'ask', permissionRules: [{ action: 'shell', resource: 'git push*', effect: 'ask' }] }, () => {
    assert.equal(toolPermission('bash', { command: 'ls' }, 'auto'), 'allow');
    assert.equal(toolPermission('bash', { command: 'git push' }, 'auto'), 'ask');
  }));

test('model picker and Tab completion', () => inTmp(async () => {
  const ids = ['a/one', 'b/one-mini', 'c/two'];
  assert.deepEqual(resolveModel('two', ids), { model: 'c/two' });
  assert.deepEqual(resolveModel('one', ids).matches, ['a/one', 'b/one-mini']);
  assert.deepEqual(resolveModel('2', ids, ids), { model: 'b/one-mini' });
  assert.deepEqual(resolveModel('x/custom', ids), { model: 'x/custom' });
  fs.mkdirSync('src'); fs.writeFileSync('src/main.js', '');
  assert.deepEqual(completeLine('/mo', ['model', 'models', 'new'])[0], ['/model', '/models']);
  assert.deepEqual(completeLine('look at @src/ma', [])[0], ['src/main.js']);
  assert.deepEqual(completeLine('@s', [])[0], ['src/']);
}));
