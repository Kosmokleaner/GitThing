// Test helpers: isolated git configuration and throw-away repositories.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let isolated = false;
let baseDir = null;

/**
 * Make git ignore the developer's own configuration (signing, hooks paths,
 * autocrlf, default branch …) so tests behave the same everywhere.
 */
export function isolateGit() {
  if (isolated) return;
  isolated = true;
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitthing-test-'));
  const globalConfig = path.join(baseDir, 'gitconfig');
  fs.writeFileSync(
    globalConfig,
    [
      '[user]',
      '\tname = GitThing Test',
      '\temail = test@example.invalid',
      '[init]',
      '\tdefaultBranch = main',
      '[core]',
      '\tautocrlf = false',
      '[commit]',
      '\tgpgsign = false',
      '[advice]',
      '\tdetachedHead = false',
      '',
    ].join('\n'),
  );
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_AUTHOR_NAME = 'GitThing Test';
  process.env.GIT_AUTHOR_EMAIL = 'test@example.invalid';
  process.env.GIT_COMMITTER_NAME = 'GitThing Test';
  process.env.GIT_COMMITTER_EMAIL = 'test@example.invalid';
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
  delete process.env.GIT_INDEX_FILE;
  process.on('exit', () => {
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
}

/** A fresh empty directory under the test base directory. */
export function tempDir(name = 'repo') {
  isolateGit();
  return fs.mkdtempSync(path.join(baseDir, `${name}-`));
}

/** Run git synchronously (for test setup) and return stdout. */
export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Write a file (creating folders) inside a repository. */
export function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Create a repository with one commit. */
export function makeRepo({ files = { 'README.md': '# Test\n' } } = {}) {
  const root = tempDir('repo');
  git(root, 'init', '-q', '-b', 'main', '.');
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'Initial commit');
  return fs.realpathSync(root);
}

/** Path comparison that tolerates Windows case and 8.3 short names. */
export function samePath(a, b) {
  const norm = (p) => {
    let r = p;
    try {
      r = fs.realpathSync.native(p);
    } catch {
      /* keep as is */
    }
    r = path.resolve(r);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}
