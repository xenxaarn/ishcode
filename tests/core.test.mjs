import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execTool, undo, lineDiff, expandMentions } from '../src/tools.mjs';
import { safeTerminal } from '../src/term.mjs';

let dir;
let originalCwd;

beforeEach(() => {
  originalCwd = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-test-'));
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lineDiff captures changed lines and insertion location', () => {
  assert.deepEqual(lineDiff('one\ntwo\nthree', 'one\nnew\nthree'), {
    del: ['two'], add: ['new'], at: 2,
  });
});

test('write is atomic at the interface and undo restores prior content', async () => {
  fs.writeFileSync('note.txt', 'before\n');
  const result = await execTool('write', { path: 'note.txt', content: 'after\n' });
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync('note.txt', 'utf8'), 'after\n');
  assert.equal(undo(), 'note.txt');
  assert.equal(fs.readFileSync('note.txt', 'utf8'), 'before\n');
});

test('undo removes a newly-created file', async () => {
  const result = await execTool('write', { path: 'nested/new.txt', content: 'created' });
  assert.equal(result.ok, true);
  assert.equal(undo(), path.join('nested', 'new.txt'));
  assert.equal(fs.existsSync('nested/new.txt'), false);
});

test('edit requires an unambiguous match and reports the whole-file diff', async () => {
  fs.writeFileSync('edit.txt', 'alpha\nneedle\nomega\n');
  const ambiguous = await execTool('edit', { path: 'edit.txt', old_string: 'a', new_string: 'b' });
  assert.equal(ambiguous.ok, false);
  const edited = await execTool('edit', { path: 'edit.txt', old_string: 'needle', new_string: 'changed' });
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.diff.del, ['needle']);
  assert.deepEqual(edited.diff.add, ['changed']);
  assert.equal(undo(), 'edit.txt');
  assert.equal(fs.readFileSync('edit.txt', 'utf8'), 'alpha\nneedle\nomega\n');
});

test('read rejects binary files and bounds line limits', async () => {
  fs.writeFileSync('image.bin', Buffer.from([0, 1, 2]));
  assert.match((await execTool('read', { path: 'image.bin' })).text, /binary/);
  fs.writeFileSync('lines.txt', 'a\nb\nc\n');
  const read = await execTool('read', { path: 'lines.txt', offset: 2, limit: 1 });
  assert.match(read.text, /2\tb/);
  assert.doesNotMatch(read.text, /3\tc/);
});

test('write refuses binary files and symbolic links', async () => {
  fs.writeFileSync('binary.dat', Buffer.from([0, 1, 2]));
  assert.equal((await execTool('write', { path: 'binary.dat', content: 'text' })).ok, false);
  fs.writeFileSync('target.txt', 'safe');
  fs.symlinkSync('target.txt', 'link.txt');
  assert.equal((await execTool('write', { path: 'link.txt', content: 'unsafe' })).ok, false);
  assert.equal(fs.readFileSync('target.txt', 'utf8'), 'safe');
});

test('file mentions attach readable files but skip binary files', () => {
  fs.writeFileSync('source.js', 'export const answer = 42;');
  fs.writeFileSync('asset.bin', Buffer.from([0, 1]));
  const result = expandMentions('Please inspect @source.js and @asset.bin');
  assert.match(result.text, /export const answer = 42/);
  assert.deepEqual(result.attached, ['source.js (1 lines)', 'asset.bin (skipped binary)']);
});

test('terminal sanitizer strips escape codes and control characters but keeps layout', () => {
  assert.equal(safeTerminal('ok\x1b[2J\x07\nnext\tline'), 'ok\nnext\tline');
});
