// The single source of truth for every git command GitThing can run that
// changes something. The server imports this module to execute actions and
// the browser imports the very same file to show "this runs: git ..."
// tooltips, so what you see is exactly what runs.
//
// This module must stay free of Node.js and DOM APIs.

import { formatCommand } from './format.js';

export class ActionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ActionError';
  }
}

/**
 * @typedef {object} Command
 * @property {string[]} args      Arguments passed to git (without "git").
 * @property {number[]} [allowExit] Exit codes treated as success (default [0]).
 *
 * @typedef {object} RepoContext  What the builders need to know about the repo.
 * @property {boolean} [unborn]    No commit yet on the current branch.
 * @property {boolean} [detached]  HEAD is detached.
 * @property {string|null} [branch]   Current branch name.
 * @property {string|null} [upstream] Upstream of the current branch, e.g. "origin/main".
 * @property {string[]} [remotes]  Names of configured remotes.
 */

const cmd = (...args) => ({ args });

/**
 * A git stash command. These run without GIT_LITERAL_PATHSPECS, which breaks
 * how newer git cleans up untracked files on "stash push -u" (see gitEnv).
 */
const stashCmd = (...args) => ({ args, literalPathspecs: false });

/**
 * A file name as a pathspec that means exactly that file, for commands run
 * without GIT_LITERAL_PATHSPECS: names with pattern characters (or a leading
 * ":", git's pathspec magic) get git's ":(literal)" prefix; others stay as
 * they are, so the shown command reads like what you would type.
 */
export function literalPathspec(p) {
  return /[*?[\\]|^:/.test(p) ? `:(literal)${p}` : p;
}

function requireText(value, what) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ActionError(`${what} is required.`);
  }
  return value;
}

/** Names and refs must not look like options (e.g. "-D" or "--upload-pack=..."). */
function requireName(value, what) {
  requireText(value, what);
  if (value.startsWith('-')) throw new ActionError(`${what} must not start with "-".`);
  if (/[\0\r\n]/.test(value)) throw new ActionError(`${what} contains invalid characters.`);
  return value;
}

function requirePaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new ActionError('At least one file is required.');
  }
  for (const p of paths) {
    if (typeof p !== 'string' || p === '' || p.includes('\0')) {
      throw new ActionError('Invalid file path.');
    }
  }
  return paths;
}

/** A stash entry as `git stash list` names it: stash@{0}, stash@{1}, … */
function requireStashRef(value) {
  if (typeof value !== 'string' || !/^stash@\{\d+\}$/.test(value)) throw new ActionError('Invalid stash.');
  return value;
}

function defaultRemote(ctx, explicit) {
  if (explicit) return requireName(explicit, 'Remote name');
  const remotes = ctx.remotes || [];
  if (remotes.length === 0) {
    throw new ActionError('No remote configured. Add one under "Remotes" first.');
  }
  return remotes.includes('origin') ? 'origin' : remotes[0];
}

/**
 * Action registry.
 * - needsRepo: false for actions that do not run inside a repository.
 * - needsContext: the server fetches fresh RepoContext before building.
 * - destructive: the UI asks for confirmation first.
 * - network: talks to a remote (longer timeout).
 */
export const ACTIONS = {
  init: {
    label: 'Initialize repository',
    needsRepo: false,
    build({ path, initialBranch }) {
      requireText(path, 'Folder');
      const args = ['init'];
      if (initialBranch) args.push('-b', requireName(initialBranch, 'Initial branch'));
      args.push('--', path);
      return [{ args }];
    },
  },

  stage: {
    label: 'Stage',
    build({ paths }) {
      return [cmd('add', '--', ...requirePaths(paths))];
    },
  },

  stageAll: {
    label: 'Stage all changes',
    build() {
      return [cmd('add', '-A')];
    },
  },

  unstage: {
    label: 'Unstage',
    needsContext: true,
    build({ paths }, ctx) {
      requirePaths(paths);
      // "git restore --staged" needs HEAD; before the first commit we have to
      // remove the entries from the index instead.
      if (ctx.unborn) return [cmd('rm', '--cached', '-r', '-q', '--', ...paths)];
      return [cmd('restore', '--staged', '--', ...paths)];
    },
  },

  unstageAll: {
    label: 'Unstage all',
    build() {
      return [cmd('reset', '-q')];
    },
  },

  discard: {
    label: 'Discard changes',
    destructive: true,
    build({ paths = [], untracked = [] }) {
      if (paths.length === 0 && untracked.length === 0) {
        throw new ActionError('At least one file is required.');
      }
      const out = [];
      if (paths.length) out.push(cmd('restore', '--', ...requirePaths(paths)));
      if (untracked.length) out.push(cmd('clean', '-f', '-q', '--', ...requirePaths(untracked)));
      return out;
    },
  },

  commit: {
    label: 'Commit',
    build({ message, amend }) {
      const args = ['commit'];
      if (amend) args.push('--amend');
      if (typeof message === 'string' && message.trim() !== '') {
        args.push('-m', message);
      } else if (amend) {
        args.push('--no-edit');
      } else {
        throw new ActionError('Commit message is required.');
      }
      return [{ args }];
    },
  },

  switchBranch: {
    label: 'Switch branch',
    build({ name }) {
      return [cmd('switch', requireName(name, 'Branch name'))];
    },
  },

  createBranch: {
    label: 'Create branch',
    build({ name, startPoint, checkout = true }) {
      requireName(name, 'Branch name');
      const tail = startPoint ? [requireName(startPoint, 'Start point')] : [];
      if (checkout) return [cmd('switch', '-c', name, ...tail)];
      return [cmd('branch', name, ...tail)];
    },
  },

  trackRemoteBranch: {
    label: 'Check out remote branch',
    build({ remoteBranch, localName }) {
      requireName(remoteBranch, 'Remote branch');
      const local = localName || remoteBranch.replace(/^[^/]+\//, '');
      return [cmd('switch', '-c', requireName(local, 'Local branch name'), '--track', remoteBranch)];
    },
  },

  deleteBranch: {
    label: 'Delete branch',
    destructive: true,
    build({ name, force }) {
      return [cmd('branch', force ? '-D' : '-d', requireName(name, 'Branch name'))];
    },
  },

  checkoutDetached: {
    label: 'Check out commit (detached HEAD)',
    build({ rev }) {
      return [cmd('switch', '--detach', requireName(rev, 'Commit'))];
    },
  },

  fetch: {
    label: 'Fetch',
    network: true,
    needsContext: true,
    build(_params, ctx) {
      if (!(ctx.remotes || []).length) {
        throw new ActionError('No remote configured. Add one under "Remotes" first.');
      }
      return [cmd('fetch', '--all')];
    },
  },

  pull: {
    label: 'Pull',
    network: true,
    needsContext: true,
    build(_params, ctx) {
      if (ctx.detached) throw new ActionError('Cannot pull with a detached HEAD.');
      if (!ctx.upstream) {
        throw new ActionError('The current branch has no upstream. Push it first to set one.');
      }
      return [cmd('pull')];
    },
  },

  push: {
    label: 'Push',
    network: true,
    needsContext: true,
    build({ remote } = {}, ctx) {
      if (ctx.detached) throw new ActionError('Cannot push a detached HEAD.');
      if (ctx.unborn) throw new ActionError('Nothing to push yet: make a first commit.');
      if (ctx.upstream && !remote) return [cmd('push')];
      const name = defaultRemote(ctx, remote);
      return [cmd('push', '-u', name, requireName(ctx.branch, 'Branch'))];
    },
  },

  addRemote: {
    label: 'Add remote',
    build({ name, url }) {
      return [cmd('remote', 'add', requireName(name, 'Remote name'), requireName(url, 'Remote URL'))];
    },
  },

  removeRemote: {
    label: 'Remove remote',
    destructive: true,
    build({ name }) {
      return [cmd('remote', 'remove', requireName(name, 'Remote name'))];
    },
  },

  // Stash. The server checks that `ref` still names the stash with commit
  // `oid` (when given), so a list that changed meanwhile can't hit the wrong one.
  // With `paths`, only those files are stashed (all their changes, staged and
  // unstaged); untracked ones need includeUntracked.
  stashPush: {
    label: 'Stash changes',
    build({ message, includeUntracked, paths }) {
      const args = ['stash', 'push'];
      if (includeUntracked) args.push('--include-untracked');
      if (typeof message === 'string' && message.trim() !== '') {
        if (/[\0\r\n]/.test(message)) throw new ActionError('The stash message must be one line.');
        args.push('-m', message.trim());
      }
      if (paths !== undefined) args.push('--', ...requirePaths(paths).map(literalPathspec));
      return [{ args, literalPathspecs: false }];
    },
  },

  stashApply: {
    label: 'Apply stash',
    stashRef: true,
    build({ ref }) {
      return [stashCmd('stash', 'apply', requireStashRef(ref))];
    },
  },

  stashPop: {
    label: 'Pop stash',
    stashRef: true,
    build({ ref }) {
      return [stashCmd('stash', 'pop', requireStashRef(ref))];
    },
  },

  stashDrop: {
    label: 'Drop stash',
    destructive: true,
    stashRef: true,
    build({ ref }) {
      return [stashCmd('stash', 'drop', requireStashRef(ref))];
    },
  },
};

/**
 * Build the commands of an action.
 * @param {string} name
 * @param {object} params
 * @param {RepoContext} ctx
 * @returns {Command[]}
 */
export function buildAction(name, params = {}, ctx = {}) {
  const action = Object.prototype.hasOwnProperty.call(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) throw new ActionError(`Unknown action: ${name}`);
  return action.build(params || {}, ctx || {});
}

/**
 * Human-readable preview of an action, for tooltips.
 * @returns {{ ok: true, lines: string[] } | { ok: false, error: string }}
 */
export function previewAction(name, params, ctx) {
  try {
    const lines = buildAction(name, params, ctx).map((c) => formatCommand(['git', ...c.args]));
    return { ok: true, lines };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
