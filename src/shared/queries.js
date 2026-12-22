// Arguments of the read-only git commands GitThing runs. Shared so that the
// server runs exactly what the UI's tooltips show.
//
// This module must stay free of Node.js and DOM APIs.

import { BRANCH_FORMAT, COMMIT_FORMAT, LOG_FORMAT, STASH_FORMAT } from './parse.js';

export const QUERIES = {
  resolve: () => ['rev-parse', '--show-toplevel', '--absolute-git-dir'],
  status: () => ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
  statusLight: () => ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no'],
  remotes: () => ['remote', '-v'],
  remoteNames: () => ['remote'],
  /** scope: 'local', 'remote' or 'all'. */
  branches: (scope = 'all') => [
    'for-each-ref',
    `--format=${BRANCH_FORMAT}`,
    ...(scope === 'remote' ? [] : ['refs/heads']),
    ...(scope === 'local' ? [] : ['refs/remotes']),
  ],
  log({ limit = 200, skip = 0, all = false } = {}) {
    const args = ['log', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit}`];
    if (skip) args.push(`--skip=${skip}`);
    if (all) args.push('--all');
    return args;
  },
  lastMessage: () => ['log', '-1', '--format=%B'],
  stashList: () => ['stash', 'list', `--format=${STASH_FORMAT}`],
  /** Reads object ids from stdin; prints "blob <size>" (or "<id> missing") per line, in order. */
  objectSizes: () => ['cat-file', '--batch-check=%(objecttype) %(objectsize)'],
  commitInfo: (hash) => ['show', '-s', `--format=${COMMIT_FORMAT}`, hash],
  commitPatch: (hash, context = 3) => [
    'show',
    '--format=',
    '-m',
    '--first-parent',
    '--patch',
    '--no-color',
    '--no-ext-diff',
    `-U${context}`,
    hash,
  ],

  /**
   * @param {{ mode: 'unstaged'|'staged'|'untracked', path: string, origPath?: string, context?: number, ignoreWhitespace?: boolean }} o
   * @returns {{ args: string[], allowExit: number[] }}
   */
  diff({ mode, path, origPath, context = 3, ignoreWhitespace = false }) {
    const common = ['--no-color', '--no-ext-diff', `-U${context}`];
    if (ignoreWhitespace) common.push('-w');
    if (mode === 'staged') {
      const args = ['diff', '--cached', ...common, '--'];
      if (origPath) args.push(origPath);
      args.push(path);
      return { args, allowExit: [0] };
    }
    if (mode === 'untracked') {
      // --no-index exits with 1 when the files differ, which they always do.
      return { args: ['diff', '--no-index', ...common, '--', '/dev/null', path], allowExit: [0, 1] };
    }
    return { args: ['diff', ...common, '--', path], allowExit: [0] };
  },
};
