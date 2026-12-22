import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  comparePaths,
  groupStatus,
  parseBranchCreation,
  parseBranches,
  parseDefaultBranch,
  parseStashList,
  parseCommitInfo,
  parseLog,
  parseRemotes,
  parseStatus,
} from '../src/shared/parse.js';

const Z = (...parts) => parts.join('\0') + '\0';

test('parseStatus reads branch headers', () => {
  const { branch } = parseStatus(
    Z('# branch.oid 1234abcd', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -3'),
  );
  assert.deepEqual(branch, {
    oid: '1234abcd',
    head: 'main',
    upstream: 'origin/main',
    ahead: 2,
    behind: 3,
    detached: false,
    unborn: false,
  });
});

test('parseStatus handles unborn and detached HEAD', () => {
  assert.equal(parseStatus(Z('# branch.oid (initial)', '# branch.head main')).branch.unborn, true);
  const d = parseStatus(Z('# branch.oid abc', '# branch.head (detached)')).branch;
  assert.equal(d.detached, true);
  assert.equal(d.head, null);
});

test('parseStatus reads ordinary, renamed, unmerged and untracked entries with spaces and Unicode', () => {
  const text = Z(
    '# branch.oid abc',
    '# branch.head main',
    '1 .M N... 100644 100644 100644 aaa aaa src/my file.js',
    '1 A. N... 000000 100644 100644 000 bbb größe.txt',
    '2 R. N... 100644 100644 100644 ccc ccc R100 new name.txt',
    'old name.txt',
    'u UU N... 100644 100644 100644 100644 d1 d2 d3 conflict ✓.txt',
    '? neu – datei.md',
    '! ignored.log',
  );
  const { entries } = parseStatus(text);
  assert.equal(entries.length, 6);
  assert.deepEqual(entries[0], { kind: 'ordinary', x: '.', y: 'M', sub: 'N...', path: 'src/my file.js' });
  assert.equal(entries[1].path, 'größe.txt');
  assert.equal(entries[2].kind, 'rename');
  assert.equal(entries[2].path, 'new name.txt');
  assert.equal(entries[2].origPath, 'old name.txt');
  assert.equal(entries[2].score, 'R100');
  assert.equal(entries[3].kind, 'unmerged');
  assert.equal(entries[3].path, 'conflict ✓.txt');
  assert.equal(entries[4].path, 'neu – datei.md');

  const g = groupStatus(entries);
  assert.deepEqual(
    g.staged.map((f) => [f.status, f.path, f.origPath]),
    [
      ['A', 'größe.txt', null],
      ['R', 'new name.txt', 'old name.txt'],
    ],
  );
  assert.deepEqual(
    g.unstaged.map((f) => [f.status, f.path, f.untracked]),
    [
      ['M', 'src/my file.js', false],
      ['?', 'neu – datei.md', true],
    ],
  );
  assert.deepEqual(g.conflicts.map((f) => f.path), ['conflict ✓.txt']);
});

test('comparePaths lists folders before files at every level', () => {
  const paths = [
    'README.md',
    'zeta.txt',
    'src/z.js',
    'src/a.js',
    'src/lib/util.js',
    'Assets/logo.png',
    'b/c/d.txt',
    'b/a.txt',
    'a.txt',
  ];
  assert.deepEqual([...paths].sort(comparePaths), [
    'Assets/logo.png',
    'b/c/d.txt',
    'b/a.txt',
    'src/lib/util.js',
    'src/a.js',
    'src/z.js',
    'a.txt',
    'README.md',
    'zeta.txt',
  ]);
});

test('comparePaths ignores case, orders numbers numerically and stays deterministic', () => {
  assert.deepEqual(['file10.txt', 'File2.txt', 'file1.txt'].sort(comparePaths), ['file1.txt', 'File2.txt', 'file10.txt']);
  assert.deepEqual(['v10/a', 'v9/a', 'V1/a'].sort(comparePaths), ['V1/a', 'v9/a', 'v10/a']);
  // Names equal apart from case still get a fixed order.
  assert.deepEqual(['a.txt', 'A.txt'].sort(comparePaths), ['A.txt', 'a.txt']);
  assert.equal(comparePaths('same/path.txt', 'same/path.txt'), 0);
  // Unicode names sort in with the rest.
  assert.deepEqual(['zz.txt', 'ünïcödé/größe.txt', 'ärger.txt'].sort(comparePaths), ['ünïcödé/größe.txt', 'ärger.txt', 'zz.txt']);
});

test('a partially staged file shows up in both lists', () => {
  const { entries } = parseStatus(Z('1 MM N... 100644 100644 100644 a b both.txt'));
  const g = groupStatus(entries);
  assert.equal(g.staged.length, 1);
  assert.equal(g.unstaged.length, 1);
});

test('parseBranches separates local and remote branches and skips origin/HEAD', () => {
  const line = (...f) => f.join('\0');
  const text = [
    line('refs/heads/main', 'main', 'abc1234', 'origin/main', '[ahead 1]', '*', '2026-01-01T00:00:00+00:00', 'Subject'),
    line('refs/heads/feature/ä', 'feature/ä', 'def5678', '', '', ' ', '2026-01-02T00:00:00+00:00', 'Other'),
    line('refs/remotes/origin/HEAD', 'origin/HEAD', 'abc1234', '', '', ' ', '2026-01-01T00:00:00+00:00', 'Subject'),
    line('refs/remotes/origin/main', 'origin/main', 'abc1234', '', '', ' ', '2026-01-01T00:00:00+00:00', 'Subject'),
  ].join('\n') + '\n';
  const { local, remote } = parseBranches(text);
  assert.deepEqual(
    local.map((b) => [b.name, b.current, b.upstream, b.track]),
    [
      ['main', true, 'origin/main', '[ahead 1]'],
      ['feature/ä', false, null, ''],
    ],
  );
  assert.deepEqual(remote.map((b) => b.name), ['origin/main']);
});

test('parseLog reads NUL separated records', () => {
  const rec = (...f) => f.join('\0');
  const text =
    rec('a'.repeat(40), 'aaaaaaa', 'b'.repeat(40), 'Ann', 'ann@x', '2026-01-02T03:04:05+01:00', 'HEAD -> main, origin/main', 'Ünïcödé 🚀') +
    '\0' +
    rec('b'.repeat(40), 'bbbbbbb', '', 'Bob', 'bob@x', '2026-01-01T00:00:00+00:00', '', 'Root') +
    '\0';
  const commits = parseLog(text);
  assert.equal(commits.length, 2);
  assert.equal(commits[0].subject, 'Ünïcödé 🚀');
  assert.deepEqual(commits[0].refs, ['HEAD -> main', 'origin/main']);
  assert.deepEqual(commits[0].parents, ['b'.repeat(40)]);
  assert.deepEqual(commits[1].parents, []);
  assert.deepEqual(commits[1].refs, []);
});

test('parseCommitInfo keeps the full message', () => {
  const text = ['h', 'p1 p2', 'Ann', 'a@x', 'd1', 'Cy', 'c@x', 'd2', 'tag: v1', 'Title\n\nBody\twith tab\n'].join('\0');
  const c = parseCommitInfo(text);
  assert.deepEqual(c.parents, ['p1', 'p2']);
  assert.equal(c.message, 'Title\n\nBody\twith tab');
  assert.deepEqual(c.refs, ['tag: v1']);
});

test('parseRemotes groups fetch and push URLs', () => {
  const text = [
    'origin\thttps://example.com/r.git (fetch)',
    'origin\thttps://example.com/r.git (push)',
    'backup\tC:\\backups\\r.git (fetch)',
    'backup\tssh://other/r.git (push)',
    '',
  ].join('\n');
  assert.deepEqual(parseRemotes(text), [
    { name: 'origin', fetchUrl: 'https://example.com/r.git', pushUrl: 'https://example.com/r.git' },
    { name: 'backup', fetchUrl: 'C:\\backups\\r.git', pushUrl: 'ssh://other/r.git' },
  ]);
});

test('parseStashList reads refs, branches, messages and untracked parts', () => {
  const line = (...f) => f.join('\0');
  const text = [
    line('a1', 'p1 i1 u1', 'stash@{0}', '2026-12-21T10:00:00+01:00', 'On feature/ä: half done: really'),
    line('b2', 'p2 i2', 'stash@{1}', '2026-12-20T10:00:00+01:00', 'WIP on main: abc1234 Fix the thing'),
  ].join('\n') + '\n';
  assert.deepEqual(parseStashList(text), [
    { oid: 'a1', ref: 'stash@{0}', index: 0, date: '2026-12-21T10:00:00+01:00', branch: 'feature/ä', message: 'half done: really', wip: false, untracked: true },
    { oid: 'b2', ref: 'stash@{1}', index: 1, date: '2026-12-20T10:00:00+01:00', branch: 'main', message: 'abc1234 Fix the thing', wip: true, untracked: false },
  ]);
  assert.deepEqual(parseStashList(''), []);
});

test('parseBranchCreation reads the oldest reflog entry', () => {
  const h1 = 'a'.repeat(40);
  const h2 = 'b'.repeat(40);
  const text = [
    `${h2}\0refs/heads/feature/ä@{2026-12-21T10:00:00+01:00}\0commit: Add login`,
    `${h1}\0refs/heads/feature/ä@{2026-12-20T09:00:00+01:00}\0branch: Created from main`,
  ].join('\n') + '\n';
  assert.deepEqual(parseBranchCreation(text), { hash: h1, from: 'main', date: '2026-12-20T09:00:00+01:00' });
  // An expired reflog no longer starts with the creation.
  assert.equal(parseBranchCreation(`${h2}\0refs/heads/x@{2026-12-21T10:00:00+01:00}\0commit: Add login\n`), null);
  assert.equal(parseBranchCreation(''), null);
});

test('parseDefaultBranch prefers origin/HEAD, then origin/main|master, then local main|master', () => {
  assert.deepEqual(parseDefaultBranch('refs/remotes/origin/HEAD\0refs/remotes/origin/trunk\nrefs/heads/main\0\n'), {
    name: 'trunk',
    ref: 'refs/remotes/origin/trunk',
    display: 'origin/trunk',
  });
  assert.equal(parseDefaultBranch('refs/remotes/origin/master\0\nrefs/heads/main\0\n').display, 'origin/master');
  assert.deepEqual(parseDefaultBranch('refs/heads/master\0\n'), { name: 'master', ref: 'refs/heads/master', display: 'master' });
  assert.equal(parseDefaultBranch(''), null);
});
