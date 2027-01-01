import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execTool } from '../src/tools.mjs';
import { toolPermission } from '../src/permissions.mjs';
import { CFG_FILE } from '../src/config.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ish-hard-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('config is off limits and webfetch asks', () => {
  for (const mode of ['ask', 'auto']) {
    assert.equal(toolPermission('read', { path: CFG_FILE }, mode), 'deny');
    assert.equal(toolPermission('bash', { command: 'cat ~/.config/ishcode/config.json' }, mode), 'deny');
  }
  assert.equal(toolPermission('webfetch', { url: 'https://example.com' }, 'ask'), 'ask');
});

test('catastrophic regex times out', async () => {
  const f = path.join(dir, 'a.txt');
  fs.writeFileSync(f, 'a'.repeat(40) + '!');
  const r = await execTool('grep', { pattern: '^(a+)+$', path: f });
  assert.match(r.text, /timed out/);
});

test('reads a range from a file over 2 MB', async () => {
  const f = path.join(dir, 'big.txt');
  fs.writeFileSync(f, Array.from({ length: 200000 }, (_, i) => `line ${i + 1} é`).join('\n'));
  const r = await execTool('read', { path: f, offset: 150000, limit: 2 });
  assert.match(r.text, /150000\tline 150000 é\n150001\tline 150001 é\n/);
  assert.doesNotMatch(r.text, /line 150002/);
  const last = await execTool('read', { path: f, offset: 200000 });
  assert.match(last.text, /line 200000 é/);
});
