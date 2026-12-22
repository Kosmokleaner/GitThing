// Repository queries (read-only) and action execution (writes).

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ACTIONS, ActionError, buildAction } from '../shared/actions.js';
import { parseDiff } from '../shared/diff.js';
import { QUERIES } from '../shared/queries.js';
import {
  comparePaths,
  groupStatus,
  parseBranchCreation,
  parseBranches,
  parseCommitInfo,
  parseDefaultBranch,
  parseLog,
  parseRemotes,
  parseStashList,
  parseStatus,
} from '../shared/parse.js';
import { GitError } from './git.js';

/** An error caused by bad input; reported to the UI as HTTP 400. */
export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'UserError';
    this.status = status;
  }
}

const NETWORK_TIMEOUT = 10 * 60_000;
const WRITE_TIMEOUT = 2 * 60_000;
const MAX_CONFLICT_FILE = 5 * 1024 * 1024;

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function requireRelPath(p) {
  if (typeof p !== 'string' || p === '' || p.includes('\0')) throw new UserError('Invalid file path.');
  return p;
}

/** Resolve a repo-relative path and make sure it stays inside the repo. */
function insideRepo(root, rel) {
  const abs = path.resolve(root, rel);
  const relBack = path.relative(root, abs);
  if (relBack.startsWith('..') || path.isAbsolute(relBack)) throw new UserError('Path is outside the repository.');
  return abs;
}

/**
 * @param {{ runGit: Function, openPath?: Function }} deps
 *   openPath(cwd, absPath): opens a file in the system's default app (see launch.js).
 */
export function createRepoService({ runGit, openPath }) {
  const known = new Map(); // normalized path -> { root, gitDir }
  const locks = new Map(); // root -> Promise

  async function git(cwd, args, opts = {}) {
    const r = await runGit(args, { cwd, ...opts });
    if (!r.ok) throw new GitError(r, 'git ' + args.join(' '));
    return r;
  }

  async function ensureDir(p) {
    let st;
    try {
      st = await fs.stat(p);
    } catch {
      throw new UserError(`Folder does not exist: ${p}`, 404);
    }
    if (!st.isDirectory()) throw new UserError(`Not a folder: ${p}`);
  }

  /** Find the repository containing `p`. */
  async function resolveRepo(p) {
    if (typeof p !== 'string' || p.trim() === '') throw new UserError('No repository path given.');
    const abs = path.resolve(p.trim());
    await ensureDir(abs);
    const r = await runGit(QUERIES.resolve(), { cwd: abs });
    if (!r.ok) return { isRepo: false, path: abs, message: r.stderr.trim() };
    const [top, gitDir] = r.stdout.split('\n').map((s) => s.trim());
    const info = { isRepo: true, root: path.resolve(top), gitDir: path.resolve(gitDir) };
    known.set(info.root, info);
    return info;
  }

  /** Like resolveRepo but cached and throwing when it is not a repository. */
  async function repoRoot(p) {
    if (typeof p !== 'string' || p.trim() === '') throw new UserError('No repository path given.');
    const abs = path.resolve(p.trim());
    const hit = known.get(abs);
    if (hit) return hit;
    const info = await resolveRepo(abs);
    if (!info.isRepo) throw new UserError(`Not a git repository: ${abs}`);
    return info;
  }

  async function readOperation(gitDir) {
    const exists = async (name) => {
      try {
        await fs.access(path.join(gitDir, name));
        return true;
      } catch {
        return false;
      }
    };
    if ((await exists('rebase-merge')) || (await exists('rebase-apply'))) return 'rebase';
    if (await exists('MERGE_HEAD')) return 'merge';
    if (await exists('CHERRY_PICK_HEAD')) return 'cherry-pick';
    if (await exists('REVERT_HEAD')) return 'revert';
    return null;
  }

  async function getState(p) {
    const resolved = await resolveRepo(p);
    if (!resolved.isRepo) return resolved;
    const { root, gitDir } = resolved;
    const [status, remotes, operation] = await Promise.all([
      git(root, QUERIES.status()),
      git(root, QUERIES.remotes()),
      readOperation(gitDir),
    ]);
    const { branch, entries } = parseStatus(status.stdout);
    return {
      isRepo: true,
      root,
      gitDir,
      branch,
      files: groupStatus(entries),
      remotes: parseRemotes(remotes.stdout),
      operation,
    };
  }

  /** Fresh context for building actions (see shared/actions.js). */
  async function getContext(root) {
    const [status, remotes] = await Promise.all([
      git(root, QUERIES.statusLight()),
      git(root, QUERIES.remoteNames()),
    ]);
    const { branch } = parseStatus(status.stdout);
    return {
      unborn: branch.unborn,
      detached: branch.detached,
      branch: branch.head,
      upstream: branch.upstream,
      remotes: remotes.stdout.split('\n').map((s) => s.trim()).filter(Boolean),
    };
  }

  async function getBranches(p, scope) {
    const { root } = await repoRoot(p);
    const r = await git(root, QUERIES.branches(['local', 'remote'].includes(scope) ? scope : 'all'));
    return parseBranches(r.stdout);
  }

  async function getLog(p, { limit, skip, all } = {}) {
    const { root } = await repoRoot(p);
    const n = clampInt(limit, 1, 1000, 200);
    const s = clampInt(skip, 0, 10_000_000, 0);
    const r = await runGit(QUERIES.log({ limit: n, skip: s, all: !!all }), { cwd: root });
    if (!r.ok) {
      // No commits yet is not an error for a history view.
      const head = await runGit(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root });
      if (!head.ok && !all) return { commits: [], hasMore: false };
      throw new GitError(r, 'git log');
    }
    const commits = parseLog(r.stdout);
    return { commits, hasMore: commits.length === n };
  }

  /**
   * The History tab's graph. On a feature branch: its own (first-parent)
   * commits down to where it began, which is where it was created (from its
   * reflog), or a commit the user chose, or where it splits from the default
   * branch. On the default branch: the commits to push and to pull, down to
   * where they split. Everything else shows the plain list (mode "plain").
   */
  async function getGraph(p, { root: chosen, all } = {}) {
    const { root } = await repoRoot(p);
    const LIMIT = 300;
    const ctx = await getContext(root);
    const base = { branch: ctx.branch, upstream: ctx.upstream || null };
    if (ctx.unborn || ctx.detached || !ctx.branch) return { mode: 'plain', ...base };
    const read = (args, allowExit = [0]) => runGit(args, { cwd: root, allowExit });
    const lane = async (tip, stop) => {
      const commits = parseLog((await git(root, QUERIES.laneLog(tip, stop, LIMIT + 1))).stdout);
      return { commits: commits.slice(0, LIMIT), truncated: commits.length > LIMIT };
    };
    const commitAt = async (hash) => parseLog((await git(root, QUERIES.oneCommit(hash))).stdout)[0] || null;
    const def = parseDefaultBranch((await git(root, QUERIES.defaultBranchRefs())).stdout);

    if (def && ctx.branch === def.name) {
      // The default branch: what's to push and to pull.
      if (!ctx.upstream) return { mode: 'plain', ...base, defaultBranch: def.display };
      const mb = await read(QUERIES.mergeBase('HEAD', ctx.upstream), [0, 1]);
      if (!mb.ok || !mb.stdout.trim()) return { mode: 'plain', ...base, defaultBranch: def.display };
      const split = mb.stdout.trim();
      const [push, pull] = await Promise.all([lane('HEAD', split), lane(ctx.upstream, split)]);
      if (!push.commits.length && !pull.commits.length) return { mode: 'plain', ...base, defaultBranch: def.display };
      return { mode: 'upstream', ...base, defaultBranch: def.display, root: await commitAt(split), push: push.commits, pull: pull.commits, truncated: push.truncated || pull.truncated };
    }

    // A feature branch: find where it began.
    const reflog = await read(QUERIES.branchReflog(ctx.branch), [0, 128]);
    const created = reflog.ok ? parseBranchCreation(reflog.stdout) : null;
    if (created) {
      const anc = await read(QUERIES.isAncestor(created.hash, 'HEAD'), [0, 1, 128]);
      created.inHistory = anc.code === 0;
    }
    let mergeBase = null;
    if (def) {
      const mb = await read(QUERIES.mergeBase('HEAD', def.ref), [0, 1]);
      if (mb.ok && mb.stdout.trim()) mergeBase = { hash: mb.stdout.trim(), base: def.display };
    }
    const info = { ...base, defaultBranch: def ? def.display : null, created, mergeBase };

    let start = null;
    let source = null;
    let note = null;
    if (all) {
      source = 'all';
    } else if (chosen) {
      if (typeof chosen !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(chosen)) throw new UserError('Invalid commit.');
      const r = await read(QUERIES.resolveCommit(chosen), [0, 1, 128]);
      const hash = r.ok ? r.stdout.trim() : '';
      if (!hash) note = 'The commit chosen as the start no longer exists, so the graph starts automatically.';
      else if ((await read(QUERIES.isAncestor(hash, 'HEAD'), [0, 1])).code !== 0) note = `${hash.slice(0, 7)}, chosen as the start, isn't in this branch's history, so the graph starts automatically.`;
      else {
        start = hash;
        source = 'chosen';
      }
    }
    if (!start && source !== 'all') {
      if (created && created.inHistory) {
        start = created.hash;
        source = 'created';
      } else if (mergeBase) {
        start = mergeBase.hash;
        source = 'mergeBase';
        if (created && !note) note = `The commit this branch was made at is no longer in its history (rebased?), so the graph starts where it splits from ${mergeBase.base}.`;
      } else {
        source = 'all';
      }
    }
    if (source === 'all') return { mode: 'plain', ...info, source, note };

    const [own, unpushed, rootCommit] = await Promise.all([
      lane('HEAD', start),
      git(root, QUERIES.notPushed('HEAD', start, LIMIT + 1)),
      commitAt(start),
    ]);
    return {
      mode: 'branch',
      ...info,
      source,
      note,
      root: rootCommit,
      commits: own.commits,
      truncated: own.truncated,
      unpushed: unpushed.stdout.split('\n').map((s) => s.trim()).filter(Boolean),
    };
  }

  async function getCommit(p, hash, { context } = {}) {
    const { root } = await repoRoot(p);
    if (typeof hash !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(hash)) throw new UserError('Invalid commit hash.');
    const u = clampInt(context, 0, 1000, 3);
    const [info, patch] = await Promise.all([
      git(root, QUERIES.commitInfo(hash)),
      git(root, QUERIES.commitPatch(hash, u)),
    ]);
    const files = parseDiff(patch.stdout);
    await addBinarySizes(root, files);
    const sortPath = (f) => f.newPath || f.oldPath || '';
    files.sort((a, b) => comparePaths(sortPath(a), sortPath(b)));
    return { commit: parseCommitInfo(info.stdout), files, truncated: patch.truncated };
  }

  async function getStashes(p) {
    const { root } = await repoRoot(p);
    const r = await git(root, QUERIES.stashList());
    return { stashes: parseStashList(r.stdout) };
  }

  /**
   * One stash: its changes against the commit it was made on, plus its
   * untracked files (kept in the stash's third parent) as added files.
   */
  async function getStash(p, oid, { context } = {}) {
    const { root } = await repoRoot(p);
    if (typeof oid !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(oid)) throw new UserError('Invalid stash.');
    const u = clampInt(context, 0, 1000, 3);
    const [info, patch] = await Promise.all([git(root, QUERIES.commitInfo(oid)), git(root, QUERIES.commitPatch(oid, u))]);
    const commit = parseCommitInfo(info.stdout);
    let files = parseDiff(patch.stdout);
    let truncated = patch.truncated;
    if (commit.parents.length >= 3) {
      const extra = await git(root, QUERIES.commitPatch(commit.parents[2], u));
      const added = parseDiff(extra.stdout);
      for (const f of added) f.untracked = true;
      files = files.concat(added);
      truncated ||= extra.truncated;
    }
    await addBinarySizes(root, files);
    const sortPath = (f) => f.newPath || f.oldPath || '';
    files.sort((a, b) => comparePaths(sortPath(a), sortPath(b)));
    return { commit, files, truncated };
  }

  async function getDiff(p, { path: file, origPath, mode, context, ignoreWhitespace } = {}) {
    const { root } = await repoRoot(p);
    requireRelPath(file);
    insideRepo(root, file);
    if (mode === 'conflict') return readConflictFile(root, file);
    if (mode !== undefined && !['unstaged', 'staged', 'untracked'].includes(mode)) {
      throw new UserError(`Unknown diff mode: ${mode}`);
    }
    const { args, allowExit } = QUERIES.diff({
      mode: mode || 'unstaged',
      path: file,
      origPath: mode === 'staged' && origPath ? requireRelPath(origPath) : undefined,
      context: clampInt(context, 0, 1000, 3),
      ignoreWhitespace: !!ignoreWhitespace,
    });
    const r = await git(root, args, { allowExit });
    const files = parseDiff(r.stdout);
    await addBinarySizes(root, files, { worktree: mode !== 'staged' });
    return { files, truncated: r.truncated };
  }

  /**
   * Binary files get oldSize and newSize (bytes, or null where that side does
   * not exist), since git's diff only says that they differ. Object sizes come
   * from one git cat-file call; with `worktree`, the new side is the file on disk.
   */
  async function addBinarySizes(root, files, { worktree = false } = {}) {
    const binaries = files.filter((f) => f.binary);
    if (!binaries.length) return;
    const real = (oid) => !!oid && !/^0+$/.test(oid);
    const ids = [];
    for (const f of binaries) {
      if (real(f.oldOid)) ids.push(f.oldOid);
      if (!worktree && real(f.newOid)) ids.push(f.newOid);
    }
    const sizes = new Map();
    if (ids.length) {
      const r = await runGit(QUERIES.objectSizes(), { cwd: root, stdin: ids.join('\n') + '\n' });
      if (r.ok) {
        r.stdout.split('\n').forEach((line, i) => {
          const m = /^blob (\d+)$/.exec(line);
          if (m && i < ids.length) sizes.set(ids[i], Number(m[1]));
        });
      }
    }
    for (const f of binaries) {
      f.oldSize = real(f.oldOid) ? sizes.get(f.oldOid) ?? null : null;
      f.newSize = null;
      if (worktree && f.newPath && f.status !== 'deleted') {
        try {
          f.newSize = (await fs.stat(insideRepo(root, f.newPath))).size;
        } catch {}
      } else if (real(f.newOid)) {
        f.newSize = sizes.get(f.newOid) ?? null;
      }
    }
  }

  /** Conflicted files are shown as-is so the conflict markers are visible. */
  async function readConflictFile(root, file) {
    const abs = insideRepo(root, file);
    let buf;
    try {
      const st = await fs.stat(abs);
      if (st.size > MAX_CONFLICT_FILE) throw new UserError('File is too large to display.');
      buf = await fs.readFile(abs);
    } catch (err) {
      if (err instanceof UserError) throw err;
      return { files: [{ oldPath: file, newPath: null, status: 'deleted', binary: false, headers: [], hunks: [] }] };
    }
    const binary = buf.subarray(0, 8000).includes(0);
    const text = buf.toString('utf8');
    const parts = text.split('\n');
    const endsWithLf = text.endsWith('\n');
    if (endsWithLf) parts.pop();
    const lines = parts.map((t, i) => ({ type: 'ctx', oldNo: null, newNo: i + 1, text: t, noEol: false }));
    if (lines.length && !endsWithLf) lines[lines.length - 1].noEol = true;
    return {
      files: [
        {
          oldPath: file,
          newPath: file,
          status: 'conflict',
          binary,
          headers: [],
          hunks: binary ? [] : [{ header: '', section: 'Working tree file with conflict markers', lines }],
        },
      ],
    };
  }

  async function getLastMessage(p) {
    const { root } = await repoRoot(p);
    const r = await runGit(QUERIES.lastMessage(), { cwd: root });
    return { message: r.ok ? r.stdout.replace(/\n+$/, '') : '' };
  }

  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((r) => (release = r));
    const chained = prev.then(() => current);
    locks.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chained) locks.delete(key);
    }
  }

  /**
   * Run an action from shared/actions.js.
   * @returns {Promise<{ ok: boolean, results: object[], root?: string, error?: string }>}
   */
  async function runAction(p, name, params = {}) {
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) throw new UserError(`Unknown action: ${name}`);
    const action = ACTIONS[name];
    const safeParams = { ...(params || {}) };

    let cwd;
    let root = null;
    if (action.needsRepo === false) {
      // Only "init" today: resolve the target folder to an absolute path.
      if (typeof safeParams.path !== 'string' || !safeParams.path.trim()) throw new UserError('Folder is required.');
      safeParams.path = path.resolve(safeParams.path.trim());
      cwd = os.homedir();
    } else {
      root = (await repoRoot(p)).root;
      cwd = root;
    }

    return withLock(root || 'global', async () => {
      const ctx = action.needsContext ? await getContext(root) : {};
      if (name === 'stashPush' && Array.isArray(safeParams.paths)) {
        // git saves the stash and only then fails on a path that is neither in
        // the index nor in the working tree (a staged deletion, the old name of
        // a rename), leaving the changes in place as well. Refuse those first.
        for (const f of safeParams.paths) {
          requireRelPath(f);
          insideRepo(root, f);
        }
        const r = await runGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...safeParams.paths], { cwd });
        const known = new Set(r.stdout.split('\0').filter(Boolean));
        const missing = safeParams.paths.filter((f) => !known.has(f));
        if (missing.length) {
          throw new UserError(`These files can't be stashed one by one (staged deletions or renames): ${missing.join(', ')}. Stash all changes instead.`);
        }
      }
      if (action.stashRef && safeParams.oid !== undefined) {
        // The list may have changed since the page showed it (e.g. a stash made elsewhere).
        const r = await runGit(['rev-parse', '--verify', '--quiet', `${safeParams.ref}^{commit}`], { cwd, allowExit: [0, 1] });
        if (r.stdout.trim() !== String(safeParams.oid)) {
          throw new UserError('The list of stashes changed since it was shown. Refresh and try again.', 409);
        }
      }
      let commands;
      try {
        commands = buildAction(name, safeParams, ctx);
      } catch (err) {
        if (err instanceof ActionError) throw new UserError(err.message);
        throw err;
      }
      const results = [];
      for (const c of commands) {
        const r = await runGit(c.args, {
          cwd,
          kind: 'write',
          allowExit: c.allowExit || [0],
          timeoutMs: action.network ? NETWORK_TIMEOUT : WRITE_TIMEOUT,
          literalPathspecs: c.literalPathspecs !== false,
        });
        results.push({ args: c.args, code: r.code, stdout: r.stdout, stderr: r.stderr, ok: r.ok });
        if (!r.ok) {
          const e = new GitError(r, 'git ' + c.args.join(' '));
          return { ok: false, error: e.message, results };
        }
      }
      if (name === 'init') {
        const info = await resolveRepo(safeParams.path);
        return { ok: true, results, root: info.root };
      }
      return { ok: true, results, root };
    });
  }

  /** Open a file of the working tree in the app the system uses for its type. */
  async function openFile(p, rel) {
    const { root } = await repoRoot(p);
    const abs = insideRepo(root, requireRelPath(rel));
    try {
      await fs.stat(abs);
    } catch {
      throw new UserError(`File not found: ${rel}`, 404);
    }
    const r = await openPath(root, abs);
    if (!r.ok) throw new UserError(r.stderr || `Could not open ${rel} (exit code ${r.code}).`, 422);
    return { ok: true };
  }

  return {
    resolveRepo,
    getState,
    openFile,
    getContext,
    getBranches,
    getLog,
    getCommit,
    getGraph,
    getStashes,
    getStash,
    getDiff,
    getLastMessage,
    runAction,
  };
}
