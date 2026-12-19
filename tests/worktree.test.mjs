import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createWorktree, listWorktrees, removeWorktree } from '../src/worktree.mjs';

const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
let dir;
let repo;
let originalCwd;

beforeEach(() => {
  originalCwd = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-worktree-test-'));
  repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'ishcode test']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'ishcode@example.invalid']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  execFileSync('git', ['-C', repo, 'add', 'README.md']);
  execFileSync('git', ['-C', repo, 'commit', '-qm', 'fixture']);
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('create, list, and safely remove an isolated worktree', { skip: !gitAvailable }, () => {
  const created = createWorktree('feature-1');
  assert.equal(created.branch, 'ishcode/feature-1');
  assert.equal(fs.existsSync(path.join(created.path, 'README.md')), true);
  assert.ok(listWorktrees().some(item => item.path === created.path));
  assert.throws(() => removeWorktree(repo), /main checkout/);
  removeWorktree(created.path);
  assert.equal(fs.existsSync(created.path), false);
});

test('worktree names are validated before Git is invoked', { skip: !gitAvailable }, () => {
  assert.throws(() => createWorktree('../escape'), /name must be/);
});
