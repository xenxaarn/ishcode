import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportSession, renderSession } from '../src/session.mjs';
import { purple } from '../src/term.mjs';

let dir;
let originalCwd;

beforeEach(() => {
  originalCwd = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-session-test-'));
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Markdown export includes conversation and tool calls', () => {
  const session = {
    id: 'test-1', cwd: '/project', title: 'Fix the app',
    messages: [
      { role: 'user', content: 'Please fix this.' },
      { role: 'assistant', content: 'I will inspect the files.', tool_calls: [
        { function: { name: 'read', arguments: '{"path":"src/main.mjs"}' } },
      ] },
      { role: 'tool', tool_call_id: 'call-1', content: 'Found the entry point.' },
    ],
  };
  const markdown = renderSession(session);
  assert.match(markdown, /^# Fix the app/m);
  assert.match(markdown, /Please fix this\./);
  assert.match(markdown, /Tool call: read/);
  assert.match(markdown, /Found the entry point\./);
});

test('JSON export can be parsed and private export files are mode 0600', () => {
  const session = { id: 'test-2', cwd: dir, title: 'Export', messages: [{ role: 'user', content: 'hello' }] };
  const dest = exportSession(session, 'json', 'out/session.json');
  const parsed = JSON.parse(fs.readFileSync(dest, 'utf8'));
  assert.equal(parsed.exportVersion, 1);
  assert.equal(parsed.session.title, 'Export');
  assert.equal(fs.statSync(dest).mode & 0o777, 0o600);
});

test('export rejects unsupported formats and malformed sessions', () => {
  assert.throws(() => renderSession({ messages: [] }, 'html'), /format must be md or json/);
  assert.throws(() => renderSession(null), /invalid session/);
});

test('NO_COLOR disables ANSI styles dynamically', () => {
  const previous = process.env.NO_COLOR;
  process.env.NO_COLOR = '1';
  try { assert.equal(purple('plain'), 'plain'); }
  finally {
    if (previous === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = previous;
  }
});
