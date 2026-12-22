// Parsers for git's machine-readable output. Shared and dependency free.

/**
 * Parse `git status --porcelain=v2 --branch -z` output.
 * @param {string} text
 */
export function parseStatus(text) {
  const branch = {
    oid: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    detached: false,
    unborn: false,
  };
  const entries = [];
  const tokens = text.split('\0');

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '') continue;

    if (t.startsWith('# ')) {
      const [key, ...rest] = t.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') {
        branch.unborn = value === '(initial)';
        branch.oid = branch.unborn ? null : value;
      } else if (key === 'branch.head') {
        branch.detached = value === '(detached)';
        branch.head = branch.detached ? null : value;
      } else if (key === 'branch.upstream') {
        branch.upstream = value;
      } else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          branch.ahead = Number(m[1]);
          branch.behind = Number(m[2]);
        }
      }
      continue;
    }

    const type = t[0];
    if (type === '1') {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const f = splitFields(t, 9);
      entries.push({ kind: 'ordinary', x: f[1][0], y: f[1][1], sub: f[2], path: f[8] });
    } else if (type === '2') {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
      const f = splitFields(t, 10);
      const origPath = tokens[++i] ?? '';
      entries.push({
        kind: 'rename',
        x: f[1][0],
        y: f[1][1],
        sub: f[2],
        score: f[8],
        path: f[9],
        origPath,
      });
    } else if (type === 'u') {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const f = splitFields(t, 11);
      entries.push({ kind: 'unmerged', x: f[1][0], y: f[1][1], sub: f[2], path: f[10] });
    } else if (type === '?') {
      entries.push({ kind: 'untracked', x: '?', y: '?', path: t.slice(2) });
    } else if (type === '!') {
      entries.push({ kind: 'ignored', x: '!', y: '!', path: t.slice(2) });
    }
  }
  return { branch, entries };
}

/** Split on the first n-1 spaces; the last field keeps any spaces (paths). */
function splitFields(line, n) {
  const out = [];
  let rest = line;
  for (let k = 0; k < n - 1; k++) {
    const idx = rest.indexOf(' ');
    if (idx < 0) break;
    out.push(rest.slice(0, idx));
    rest = rest.slice(idx + 1);
  }
  out.push(rest);
  return out;
}

/**
 * Group status entries into the three lists the UI shows.
 * A file can be both staged and unstaged (partially staged).
 */
export function groupStatus(entries) {
  const staged = [];
  const unstaged = [];
  const conflicts = [];
  for (const e of entries) {
    if (e.kind === 'ignored') continue;
    if (e.kind === 'unmerged') {
      conflicts.push({ path: e.path, status: 'U', code: e.x + e.y });
      continue;
    }
    if (e.kind === 'untracked') {
      unstaged.push({ path: e.path, status: '?', untracked: true });
      continue;
    }
    if (e.x !== '.') {
      staged.push({ path: e.path, origPath: e.origPath || null, status: e.x });
    }
    if (e.y !== '.') {
      unstaged.push({ path: e.path, status: e.y, untracked: false });
    }
  }
  const byPath = (a, b) => comparePaths(a.path, b.path);
  return { staged: staged.sort(byPath), unstaged: unstaged.sort(byPath), conflicts: conflicts.sort(byPath) };
}

const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * Compare two repository paths ("/"-separated) the way a file explorer
 * lists them: at every folder level, sub-folders come before files.
 * Names compare case-insensitively, with numbers in numeric order
 * ("v2" before "v10"); exact ties fall back to code-unit order so the
 * result is always deterministic.
 */
export function comparePaths(a, b) {
  const pa = a.split('/');
  const pb = b.split('/');
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const aIsDir = i < pa.length - 1;
    const bIsDir = i < pb.length - 1;
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
    if (pa[i] !== pb[i]) return nameCollator.compare(pa[i], pb[i]) || (pa[i] < pb[i] ? -1 : 1);
  }
  return pa.length - pb.length;
}

/**
 * Format string for `git for-each-ref` matching parseBranches().
 * Names use `lstrip=2` (drop "refs/heads/" or "refs/remotes/"), not `:short`:
 * `:short` checks every name for clashes with other refs, which took 12 s
 * for 3,000 remote branches on Windows; `lstrip=2` takes 0.2 s.
 */
export const BRANCH_FORMAT = [
  '%(refname)',
  '%(refname:lstrip=2)',
  '%(objectname:short)',
  '%(upstream:lstrip=2)',
  '%(upstream:track)',
  '%(HEAD)',
  '%(committerdate:iso-strict)',
  '%(subject)',
].join('%00');

/**
 * Parse `git for-each-ref --format=BRANCH_FORMAT refs/heads refs/remotes`.
 */
export function parseBranches(text) {
  const local = [];
  const remote = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [ref, short, oid, upstream, track, head, date, subject] = line.split('\0');
    if (ref.startsWith('refs/heads/')) {
      local.push({
        name: short,
        oid,
        upstream: upstream || null,
        track: track || '',
        current: head === '*',
        date,
        subject: subject || '',
      });
    } else if (ref.startsWith('refs/remotes/')) {
      if (ref.endsWith('/HEAD')) continue; // symbolic ref like origin/HEAD
      remote.push({ name: short, oid, date, subject: subject || '' });
    }
  }
  return { local, remote };
}

/** Format for `git stash list` matching parseStashList(): one stash per line. */
export const STASH_FORMAT = ['%H', '%P', '%gd', '%cI', '%gs'].join('%x00');

/**
 * Parse `git stash list --format=STASH_FORMAT`.
 * The subject is "WIP on <branch>: <commit> <subject>" without a message,
 * or "On <branch>: <message>" with one.
 */
export function parseStashList(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [oid, parents, ref, date, subject = ''] = line.replace(/\r$/, '').split('\0');
    const m = /^(WIP on|On) (.*?): (.*)$/.exec(subject);
    out.push({
      oid,
      ref,
      index: Number((/\{(\d+)\}/.exec(ref) || [])[1] ?? out.length),
      date,
      branch: m ? m[2] : null,
      message: m ? m[3] : subject,
      wip: !!m && m[1] === 'WIP on',
      // A third parent holds the untracked files (stash push --include-untracked).
      untracked: (parents || '').split(' ').filter(Boolean).length >= 3,
    });
  }
  return out;
}

/** Fields for `git log -z --format=LOG_FORMAT` matching parseLog(). */
export const LOG_FIELDS = ['%H', '%h', '%P', '%an', '%ae', '%aI', '%D', '%s'];
export const LOG_FORMAT = LOG_FIELDS.join('%x00');

/** Parse `git log -z --format=LOG_FORMAT`. */
export function parseLog(text) {
  const tokens = text.split('\0');
  const n = LOG_FIELDS.length;
  const commits = [];
  // With -z, records are NUL-terminated; fields are NUL-separated too.
  for (let i = 0; i + n <= tokens.length; i += n) {
    const [hash, short, parents, author, email, date, refs, subject] = tokens.slice(i, i + n);
    if (!hash) continue;
    commits.push({
      hash: hash.replace(/^\n/, ''),
      short,
      parents: parents ? parents.split(' ') : [],
      author,
      email,
      date,
      refs: refs ? refs.split(', ').filter(Boolean) : [],
      subject,
    });
  }
  return commits;
}

/**
 * Where a branch was created, from `git log -g --date=iso-strict
 * --format=%H%x00%gd%x00%gs refs/heads/<branch>` (newest entry first).
 * git writes "branch: Created from <start>" when it creates a branch; the
 * entry is gone once the reflog expires (90 days by default).
 * @returns {{ hash: string, from: string, date: string|null } | null}
 */
export function parseBranchCreation(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  if (!lines.length) return null;
  const [hash, selector = '', subject = ''] = lines[lines.length - 1].replace(/\r$/, '').split('\0');
  const m = /^branch: Created from (.*)$/.exec(subject);
  if (!m || !/^[0-9a-f]{40,64}$/i.test(hash)) return null;
  const date = (/@\{(.+)\}$/.exec(selector) || [])[1] || null;
  return { hash, from: m[1], date };
}

/**
 * The default branch from `git for-each-ref --format=%(refname)%00%(symref)`
 * over origin/HEAD, origin/main|master and main|master.
 * @returns {{ name: string, ref: string, display: string } | null}  ref is what
 *   to compare with: the remote-tracking branch when there is one.
 */
export function parseDefaultBranch(text) {
  const refs = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [ref, symref = ''] = line.replace(/\r$/, '').split('\0');
    refs.set(ref, symref);
  }
  const head = refs.get('refs/remotes/origin/HEAD');
  const remote = (head && head.startsWith('refs/remotes/origin/') ? head : null) ||
    ['refs/remotes/origin/main', 'refs/remotes/origin/master'].find((r) => refs.has(r));
  if (remote) {
    const name = remote.slice('refs/remotes/origin/'.length);
    return { name, ref: remote, display: `origin/${name}` };
  }
  const local = ['refs/heads/main', 'refs/heads/master'].find((r) => refs.has(r));
  if (local) {
    const name = local.slice('refs/heads/'.length);
    return { name, ref: local, display: name };
  }
  return null;
}

/** Fields for `git show -s --format=COMMIT_FORMAT` matching parseCommitInfo(). */
export const COMMIT_FORMAT = ['%H', '%P', '%an', '%ae', '%aI', '%cn', '%ce', '%cI', '%D', '%B'].join('%x00');

export function parseCommitInfo(text) {
  const [hash, parents, author, email, date, committer, committerEmail, committerDate, refs, ...body] =
    text.split('\0');
  return {
    hash: hash.trim(),
    parents: parents ? parents.split(' ') : [],
    author,
    email,
    date,
    committer,
    committerEmail,
    committerDate,
    refs: refs ? refs.split(', ').filter(Boolean) : [],
    message: body.join('\0').replace(/\n+$/, ''),
  };
}

/** Parse `git remote -v`. */
export function parseRemotes(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    const m = /^(\S+)\t(.*) \((fetch|push)\)$/.exec(line.replace(/\r$/, ''));
    if (!m) continue;
    const [, name, url, kind] = m;
    if (!map.has(name)) map.set(name, { name, fetchUrl: '', pushUrl: '' });
    map.get(name)[kind === 'fetch' ? 'fetchUrl' : 'pushUrl'] = url;
  }
  return [...map.values()];
}
