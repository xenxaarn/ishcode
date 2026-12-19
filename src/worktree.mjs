import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

function git(args, cwd = process.cwd()) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (error) {
    const text = error.stderr ? String(error.stderr).trim() : error.message;
    throw new Error(text || 'git command failed');
  }
}

export function listWorktrees(cwd = process.cwd()) {
  const output = git(['worktree', 'list', '--porcelain'], cwd);
  const result = [];
  let current = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current) result.push(current);
      current = { path: line.slice(9), branch: '', head: '', bare: false, detached: false };
    } else if (current && line.startsWith('branch ')) current.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (current && line.startsWith('HEAD ')) current.head = line.slice(5);
    else if (current && line === 'bare') current.bare = true;
    else if (current && line === 'detached') current.detached = true;
  }
  if (current) result.push(current);
  return result;
}

export function createWorktree(name, cwd = process.cwd()) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(name)) throw new Error('name must be 1–40 letters, digits, dots, dashes, or underscores');
  const root = git(['rev-parse', '--show-toplevel'], cwd);
  const parent = path.dirname(root);
  const destination = path.join(parent, `${path.basename(root)}-ish-${name}`);
  if (fs.existsSync(destination)) throw new Error(`destination already exists: ${destination}`);
  const branch = `ishcode/${name}`;
  const exists = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: root, stdio: 'ignore' }).status === 0;
  const args = exists ? ['worktree', 'add', destination, branch] : ['worktree', 'add', '-b', branch, destination, 'HEAD'];
  git(args, root);
  return { path: destination, branch };
}

export function removeWorktree(target, cwd = process.cwd()) {
  const root = git(['rev-parse', '--show-toplevel'], cwd);
  const entries = listWorktrees(root);
  const mainPath = entries.length ? path.resolve(entries[0].path) : path.resolve(root);
  const requested = path.resolve(cwd, target);
  const entry = entries.find(item => path.resolve(item.path) === requested);
  if (!entry) throw new Error('path is not a registered Git worktree');
  if (path.resolve(entry.path) === mainPath) throw new Error('refusing to remove the main checkout');
  if (!fs.existsSync(entry.path)) throw new Error('worktree directory does not exist');
  git(['worktree', 'remove', entry.path], root);
  return entry;
}

export function isWorktree(pathname, cwd = process.cwd()) {
  const requested = path.resolve(cwd, pathname);
  return listWorktrees(cwd).some(item => path.resolve(item.path) === requested);
}
