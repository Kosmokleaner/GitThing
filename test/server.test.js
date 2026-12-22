// End-to-end tests: real git, real HTTP server, temporary repositories.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startServer } from '../src/server/server.js';
import { git, isolateGit, makeRepo, samePath, tempDir, write } from './helpers.js';

isolateGit();

let srv;
let base;

// Stands in for the system's default-app launcher, so tests never open real apps.
const opened = [];
async function fakeOpen(cwd, absPath) {
  opened.push(absPath);
  return absPath.endsWith('fail.txt') ? { ok: false, code: 1, stderr: 'No app is associated with this file.' } : { ok: true, code: 0, stderr: '' };
}

before(async () => {
  srv = await startServer({ port: 0, host: '127.0.0.1', version: 'test', openPath: fakeOpen });
  base = srv.url.replace(/\/$/, '');
});

after(async () => {
  await srv.close();
});

async function call(method, route, { query, body, headers = {} } = {}) {
  const url = new URL(base + route);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { 'X-GitThing': '1', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

const get = (route, query) => call('GET', route, { query });
const action = (repo, name, params) => call('POST', '/api/action', { body: { repo, action: name, params } });

async function state(repo) {
  const r = await get('/api/state', { repo });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

describe('security', () => {
  test('API calls without the X-GitThing header are rejected', async () => {
    const res = await fetch(`${base}/api/info`);
    assert.equal(res.status, 403);
  });

  test('foreign Host headers are rejected (DNS rebinding)', async () => {
    const http = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        `${base}/api/info`,
        { headers: { Host: 'evil.example:80', 'X-GitThing': '1' } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  });

  test('foreign Origin headers are rejected (CSRF)', async () => {
    const r = await call('POST', '/api/action', {
      body: { action: 'stageAll' },
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(r.status, 403);
  });

  test('static files cannot escape the public folder', async () => {
    const res = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(res.status));
  });

  test('unknown actions are rejected', async () => {
    const repo = makeRepo();
    const r = await action(repo, 'definitelyNot', {});
    assert.equal(r.status, 400);
  });
});

describe('static files', () => {
  test('serves the UI and the shared modules', async () => {
    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /GitThing/);
    const shared = await fetch(`${base}/shared/actions.js`);
    assert.equal(shared.status, 200);
    assert.match(shared.headers.get('content-type'), /javascript/);
  });

  test('info reports the git version', async () => {
    const r = await get('/api/info');
    assert.equal(r.status, 200);
    assert.match(r.data.gitVersion, /git version/);
  });

  test('info says when the server code changed after it started', async () => {
    assert.equal((await get('/api/info')).data.stale, false);
    const file = new URL('../src/shared/format.js', import.meta.url);
    const st = fs.statSync(file);
    try {
      fs.utimesSync(file, st.atime, new Date(Date.now() + 60_000));
      assert.equal((await get('/api/info')).data.stale, true);
    } finally {
      fs.utimesSync(file, st.atime, st.mtime);
    }
  });

  test('unknown endpoints answer 404 "Unknown endpoint"', async () => {
    const r = await call('POST', '/api/does-not-exist', { body: {} });
    assert.equal(r.status, 404);
    assert.match(r.data.error, /^Unknown endpoint/);
  });
});

describe('repository workflow', () => {
  test('a folder that is not a repository is reported as such', async () => {
    const dir = tempDir('plain');
    const s = await state(dir);
    assert.equal(s.isRepo, false);
  });

  test('init, stage, unstage before the first commit, commit', async () => {
    const parent = tempDir('init');
    const target = path.join(parent, 'neues Pröjekt');
    const init = await action(null, 'init', { path: target, initialBranch: 'main' });
    assert.equal(init.status, 200, JSON.stringify(init.data));
    assert.ok(samePath(init.data.root, target));
    const repo = init.data.root;

    let s = await state(repo);
    assert.equal(s.branch.unborn, true);
    assert.equal(s.branch.head, 'main');

    write(repo, 'größe.txt', 'Grüße 👋\n');
    write(repo, 'dir/a b.txt', 'x\n');
    s = await state(repo);
    assert.deepEqual(s.files.unstaged.map((f) => f.path).sort(), ['dir/a b.txt', 'größe.txt']);
    assert.ok(s.files.unstaged.every((f) => f.untracked));

    assert.equal((await action(repo, 'stageAll')).status, 200);
    s = await state(repo);
    assert.equal(s.files.staged.length, 2);

    // Unstage on an unborn branch must work (no HEAD yet).
    const un = await action(repo, 'unstage', { paths: ['größe.txt'] });
    assert.equal(un.status, 200, JSON.stringify(un.data));
    s = await state(repo);
    assert.deepEqual(s.files.staged.map((f) => f.path), ['dir/a b.txt']);

    await action(repo, 'stage', { paths: ['größe.txt'] });
    const commit = await action(repo, 'commit', { message: 'Ünïcödé 🚀\n\nBody' });
    assert.equal(commit.status, 200, JSON.stringify(commit.data));
    s = await state(repo);
    assert.equal(s.branch.unborn, false);
    assert.equal(s.files.staged.length + s.files.unstaged.length, 0);

    const log = await get('/api/log', { repo });
    assert.equal(log.data.commits.length, 1);
    assert.equal(log.data.commits[0].subject, 'Ünïcödé 🚀');

    const c = await get('/api/commit', { repo, hash: log.data.commits[0].hash });
    assert.equal(c.data.commit.message, 'Ünïcödé 🚀\n\nBody');
    assert.deepEqual(c.data.files.map((f) => f.newPath).sort(), ['dir/a b.txt', 'größe.txt']);
  });

  test('file lists and commit files show folders before files', async () => {
    // Plain byte order would put "Z.txt" first (uppercase sorts before lowercase).
    const repo = makeRepo({ files: { 'Z.txt': '1\n', 'a/b.txt': '1\n', 'a/C/d.txt': '1\n' } });
    write(repo, 'Z.txt', '2\n');
    write(repo, 'a/b.txt', '2\n');
    write(repo, 'a/C/d.txt', '2\n');
    write(repo, 'Y.txt', 'new\n');
    const s = await state(repo);
    assert.deepEqual(s.files.unstaged.map((f) => f.path), ['a/C/d.txt', 'a/b.txt', 'Y.txt', 'Z.txt']);

    const log = await get('/api/log', { repo });
    const c = await get('/api/commit', { repo, hash: log.data.commits[0].hash });
    assert.deepEqual(c.data.files.map((f) => f.newPath), ['a/C/d.txt', 'a/b.txt', 'Z.txt']);
  });

  test('a subfolder resolves to the repository root', async () => {
    const repo = makeRepo({ files: { 'sub/x.txt': 'x\n' } });
    const s = await state(path.join(repo, 'sub'));
    assert.ok(samePath(s.root, repo));
  });

  test('diffs keep CRLF, tabs and Unicode', async () => {
    const repo = makeRepo({ files: { 'w.txt': 'a\r\n\tb\r\n' } });
    write(repo, 'w.txt', 'a\r\n\tb changed 日本\r\n');
    const d = await get('/api/diff', { repo, path: 'w.txt', mode: 'unstaged' });
    assert.equal(d.status, 200);
    const lines = d.data.files[0].hunks[0].lines;
    assert.ok(lines.some((l) => l.type === 'add' && l.text === '\tb changed 日本\r'));
    assert.ok(lines.some((l) => l.type === 'ctx' && l.text === 'a\r'));
  });

  test('untracked file diff, staged diff and ignore-whitespace', async () => {
    const repo = makeRepo({ files: { 'a.txt': 'one\ntwo\n' } });
    write(repo, 'new file.txt', 'hello\n');
    const u = await get('/api/diff', { repo, path: 'new file.txt', mode: 'untracked' });
    assert.equal(u.status, 200, JSON.stringify(u.data));
    assert.equal(u.data.files[0].status, 'added');
    assert.equal(u.data.files[0].hunks[0].lines[0].text, 'hello');

    write(repo, 'a.txt', 'one\n  two\n');
    const ws = await get('/api/diff', { repo, path: 'a.txt', mode: 'unstaged', ignoreWhitespace: '1' });
    assert.deepEqual(ws.data.files, []);

    await action(repo, 'stage', { paths: ['a.txt'] });
    const st = await get('/api/diff', { repo, path: 'a.txt', mode: 'staged' });
    assert.equal(st.data.files[0].hunks[0].lines.filter((l) => l.type === 'add').length, 1);
  });

  test('binary files report their size before and after', async () => {
    const repo = makeRepo();
    const sizes = (r) => [r.data.files[0].oldSize, r.data.files[0].newSize];
    write(repo, 'img.bin', Buffer.from([0, 1, 2, 3, 0, 5]));
    const u = await get('/api/diff', { repo, path: 'img.bin', mode: 'untracked' });
    assert.equal(u.data.files[0].binary, true);
    assert.deepEqual(sizes(u), [null, 6]);

    git(repo, 'add', 'img.bin');
    git(repo, 'commit', '-q', '-m', 'Add binary');
    write(repo, 'img.bin', Buffer.from([0, 9, 9, 9, 9, 9, 9, 9, 9, 0]));
    assert.deepEqual(sizes(await get('/api/diff', { repo, path: 'img.bin', mode: 'unstaged' })), [6, 10]);

    await action(repo, 'stage', { paths: ['img.bin'] });
    assert.deepEqual(sizes(await get('/api/diff', { repo, path: 'img.bin', mode: 'staged' })), [6, 10]);

    git(repo, 'commit', '-q', '-m', 'Change binary');
    const hash = git(repo, 'rev-parse', 'HEAD').trim();
    assert.deepEqual(sizes(await get('/api/commit', { repo, hash })), [6, 10]);

    git(repo, 'rm', '-q', 'img.bin');
    assert.deepEqual(sizes(await get('/api/diff', { repo, path: 'img.bin', mode: 'staged' })), [10, null]);
  });

  test('paths with glob characters are treated literally', async () => {
    const repo = makeRepo({ files: { 'a1.txt': '1\n', 'a[1].txt': '2\n' } });
    write(repo, 'a1.txt', 'changed\n');
    write(repo, 'a[1].txt', 'changed\n');
    await action(repo, 'stage', { paths: ['a[1].txt'] });
    const s = await state(repo);
    assert.deepEqual(s.files.staged.map((f) => f.path), ['a[1].txt']);
    assert.deepEqual(s.files.unstaged.map((f) => f.path), ['a1.txt']);
  });

  test('discard restores tracked files and deletes untracked ones', async () => {
    const repo = makeRepo({ files: { 'keep.txt': 'original\n' } });
    write(repo, 'keep.txt', 'modified\n');
    write(repo, 'junk.txt', 'junk\n');
    const r = await action(repo, 'discard', { paths: ['keep.txt'], untracked: ['junk.txt'] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(fs.readFileSync(path.join(repo, 'keep.txt'), 'utf8'), 'original\n');
    assert.equal(fs.existsSync(path.join(repo, 'junk.txt')), false);
  });

  test('renames are listed with their original path and can be unstaged', async () => {
    const repo = makeRepo({ files: { 'old.txt': 'same content\nline 2\nline 3\n' } });
    git(repo, 'mv', 'old.txt', 'new.txt');
    let s = await state(repo);
    assert.deepEqual(
      s.files.staged.map((f) => [f.status, f.path, f.origPath]),
      [['R', 'new.txt', 'old.txt']],
    );
    const d = await get('/api/diff', { repo, path: 'new.txt', origPath: 'old.txt', mode: 'staged' });
    assert.equal(d.data.files[0].status, 'renamed');
    await action(repo, 'unstage', { paths: ['new.txt', 'old.txt'] });
    s = await state(repo);
    assert.equal(s.files.staged.length, 0);
  });

  test('amend replaces the last commit message', async () => {
    const repo = makeRepo();
    const r = await action(repo, 'commit', { message: 'Better message', amend: true });
    assert.equal(r.status, 200);
    const last = await get('/api/last-message', { repo });
    assert.equal(last.data.message, 'Better message');
  });

  test('branches: create, switch, list, delete', async () => {
    const repo = makeRepo();
    assert.equal((await action(repo, 'createBranch', { name: 'feature/ä' })).status, 200);
    let s = await state(repo);
    assert.equal(s.branch.head, 'feature/ä');
    const b = await get('/api/branches', { repo });
    assert.deepEqual(b.data.local.map((x) => x.name).sort(), ['feature/ä', 'main']);
    // Remote-tracking refs are listed only when asked for.
    git(repo, 'update-ref', 'refs/remotes/origin/feature/ü', 'HEAD');
    const local = await get('/api/branches', { repo, scope: 'local' });
    assert.deepEqual(local.data.local.map((x) => x.name).sort(), ['feature/ä', 'main']);
    assert.deepEqual(local.data.remote, []);
    const remote = await get('/api/branches', { repo, scope: 'remote' });
    assert.deepEqual(remote.data.local, []);
    assert.deepEqual(remote.data.remote.map((x) => x.name), ['origin/feature/ü']);
    await action(repo, 'switchBranch', { name: 'main' });
    assert.equal((await action(repo, 'deleteBranch', { name: 'feature/ä' })).status, 200);
    s = await state(repo);
    assert.equal(s.branch.head, 'main');
  });

  test('open: files inside the repository, in the default app', async () => {
    const repo = makeRepo();
    write(repo, 'docs/ä b.txt', 'x\n');
    write(repo, 'fail.txt', 'x\n');
    const open = (p) => call('POST', '/api/open', { body: { repo, path: p } });
    const ok = await open('docs/ä b.txt');
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.ok(samePath(opened.at(-1), path.join(repo, 'docs', 'ä b.txt')));
    const n = opened.length;
    assert.equal((await open('missing.txt')).status, 404);
    assert.equal((await open('../outside.txt')).status, 400);
    assert.equal(opened.length, n, 'nothing is opened for a missing or outside path');
    const failed = await open('fail.txt');
    assert.equal(failed.status, 422);
    assert.match(failed.data.error, /No app is associated/);
  });

  test('stash: push with untracked files, list, show, apply, pop, drop', async () => {
    const repo = makeRepo({ files: { 'a.txt': 'one\n' } });
    write(repo, 'a.txt', 'two\n');
    write(repo, 'new ü.txt', 'brand new\n');
    let r = await action(repo, 'stashPush', { message: 'half done', includeUntracked: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    let s = await state(repo);
    assert.deepEqual(s.files.unstaged, [], 'the working tree is clean after stashing');

    write(repo, 'a.txt', 'three\n');
    assert.equal((await action(repo, 'stashPush', {})).status, 200);
    let list = (await get('/api/stashes', { repo })).data.stashes;
    assert.deepEqual(list.map((x) => [x.ref, x.message, x.untracked, x.branch]), [
      ['stash@{0}', list[0].message, false, 'main'],
      ['stash@{1}', 'half done', true, 'main'],
    ]);
    assert.equal(list[0].wip, true);

    // The stash shows its tracked change and its untracked file.
    const shown = (await get('/api/stash', { repo, oid: list[1].oid })).data;
    assert.deepEqual(shown.files.map((f) => [f.newPath, f.status, !!f.untracked]), [
      ['a.txt', 'modified', false],
      ['new ü.txt', 'added', true],
    ]);

    // A stale ref/oid pair is refused instead of hitting another stash.
    r = await action(repo, 'stashDrop', { ref: 'stash@{0}', oid: list[1].oid });
    assert.equal(r.status, 409);
    assert.equal((await get('/api/stashes', { repo })).data.stashes.length, 2);

    assert.equal((await action(repo, 'stashDrop', { ref: 'stash@{0}', oid: list[0].oid })).status, 200);
    list = (await get('/api/stashes', { repo })).data.stashes;
    assert.deepEqual(list.map((x) => x.message), ['half done']);

    assert.equal((await action(repo, 'stashApply', { ref: 'stash@{0}', oid: list[0].oid })).status, 200);
    assert.equal(fs.readFileSync(path.join(repo, 'new ü.txt'), 'utf8'), 'brand new\n');
    assert.equal((await get('/api/stashes', { repo })).data.stashes.length, 1, 'apply keeps the stash');

    git(repo, 'checkout', '--', 'a.txt');
    fs.rmSync(path.join(repo, 'new ü.txt'));
    assert.equal((await action(repo, 'stashPop', { ref: 'stash@{0}', oid: list[0].oid })).status, 200);
    assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'two\n');
    assert.deepEqual((await get('/api/stashes', { repo })).data.stashes, [], 'pop removes the stash');
  });

  test('stash: single files, and staged deletions are refused before git runs', async () => {
    const repo = makeRepo({ files: { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' } });
    write(repo, 'a.txt', 'a2\n');
    write(repo, 'b.txt', 'b2\n');
    write(repo, 'neu ü.txt', 'new\n');
    let r = await action(repo, 'stashPush', { paths: ['a.txt', 'neu ü.txt'], includeUntracked: true, message: 'two files' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'a\n', 'a.txt is stashed');
    assert.equal(fs.existsSync(path.join(repo, 'neu ü.txt')), false, 'the untracked file is stashed');
    assert.equal(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8'), 'b2\n', 'b.txt keeps its change');

    git(repo, 'rm', '-q', 'c.txt');
    write(repo, 'other.txt', 'x\n');
    r = await action(repo, 'stashPush', { paths: ['c.txt', 'other.txt'], includeUntracked: true });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /c\.txt/);
    assert.doesNotMatch(r.data.error, /other\.txt/);
    const list = (await get('/api/stashes', { repo })).data.stashes;
    assert.deepEqual(list.map((x) => x.message), ['two files'], 'no half-made stash');
    assert.equal(fs.existsSync(path.join(repo, 'other.txt')), true);
  });

  test('stash: a file name with pattern characters means just that file', async () => {
    const repo = makeRepo({ files: { 'a[1].txt': 'x\n', 'a1.txt': 'y\n' } });
    write(repo, 'a[1].txt', 'x2\n');
    write(repo, 'a1.txt', 'y2\n');
    write(repo, 'n[2].txt', 'new\n');
    write(repo, 'n2.txt', 'new\n');
    const r = await action(repo, 'stashPush', { paths: ['a[1].txt', 'n[2].txt'], includeUntracked: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.results[0].args.includes(':(literal)a[1].txt'), JSON.stringify(r.data.results[0].args));
    assert.equal(fs.readFileSync(path.join(repo, 'a[1].txt'), 'utf8'), 'x\n', 'a[1].txt is stashed');
    assert.equal(fs.readFileSync(path.join(repo, 'a1.txt'), 'utf8'), 'y2\n', 'a1.txt is not, though "a[1].txt" as a pattern matches it');
    assert.equal(fs.existsSync(path.join(repo, 'n[2].txt')), false, 'the untracked n[2].txt is stashed');
    assert.equal(fs.existsSync(path.join(repo, 'n2.txt')), true, 'n2.txt stays');
  });

  test('graph: a feature branch shows its own commits down to where it was made', async () => {
    const repo = makeRepo({ files: { 'a.txt': 'a\n' } });
    const commit = (file, msg) => {
      write(repo, file, msg + '\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', msg);
      return git(repo, 'rev-parse', 'HEAD').trim();
    };
    const m2 = commit('m.txt', 'main 2');
    git(repo, 'switch', '-q', '-c', 'feature/ä');
    commit('f.txt', 'feature 1');
    git(repo, 'switch', '-q', 'main');
    commit('m.txt', 'main 3'); // on main after branching: not part of the branch
    git(repo, 'switch', '-q', 'feature/ä');
    git(repo, 'merge', '-q', '--no-edit', 'main'); // merged in: one row, first parent only
    commit('f.txt', 'feature 2');

    let g = (await get('/api/graph', { repo })).data;
    assert.equal(g.mode, 'branch');
    assert.equal(g.source, 'created');
    assert.equal(g.created.from, 'HEAD');
    assert.equal(g.root.hash, m2, 'it starts where the branch was made');
    assert.deepEqual(g.commits.map((c) => c.subject), ['feature 2', "Merge branch 'main' into feature/ä", 'feature 1']);
    assert.equal(g.unpushed.length, 3, 'no remote: nothing is pushed');
    assert.equal(g.mergeBase.base, 'main');

    // A chosen start, then one that isn't in the branch's history.
    const f1 = g.commits[2].hash;
    g = (await get('/api/graph', { repo, root: f1 })).data;
    assert.equal(g.source, 'chosen');
    assert.deepEqual(g.commits.map((c) => c.subject), ['feature 2', "Merge branch 'main' into feature/ä"]);
    git(repo, 'switch', '-q', '-c', 'side', m2);
    const side = commit('s.txt', 'side');
    git(repo, 'switch', '-q', 'feature/ä');
    g = (await get('/api/graph', { repo, root: side })).data;
    assert.equal(g.source, 'created');
    assert.match(g.note, /isn't in this branch's history/);

    // The whole history is the plain list.
    g = (await get('/api/graph', { repo, all: '1' })).data;
    assert.equal(g.mode, 'plain');
    assert.equal((await get('/api/graph', { repo, root: '--all' })).status, 400);
  });

  test('graph: the default branch shows what is to push and to pull', async () => {
    const repo = makeRepo({ files: { 'a.txt': 'a\n' } });
    const remote = tempDir('remote');
    git(remote, 'init', '-q', '--bare', '-b', 'main', '.');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    git(repo, 'remote', 'set-head', 'origin', 'main');
    assert.equal((await get('/api/graph', { repo })).data.mode, 'plain', 'nothing to push or pull');

    const other = tempDir('clone');
    git(other, 'clone', '-q', remote, '.');
    write(other, 'b.txt', 'b\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', 'main');
    git(repo, 'fetch', '-q');
    write(repo, 'c.txt', 'c\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'mine');

    const g = (await get('/api/graph', { repo })).data;
    assert.equal(g.mode, 'upstream');
    assert.equal(g.upstream, 'origin/main');
    assert.deepEqual(g.push.map((c) => c.subject), ['mine']);
    assert.deepEqual(g.pull.map((c) => c.subject), ['theirs']);
    assert.equal(g.root.subject, 'Initial commit');
  });

  test('failed commands return the git error message', async () => {
    const repo = makeRepo();
    const r = await action(repo, 'switchBranch', { name: 'does-not-exist' });
    assert.equal(r.status, 422);
    assert.equal(r.data.ok, false);
    assert.match(r.data.error, /does-not-exist/);
  });

  test('push with upstream setup, then pull changes from another clone', async () => {
    const remote = tempDir('remote');
    git(remote, 'init', '-q', '--bare', '-b', 'main', '.');
    const repo = makeRepo();
    assert.equal((await action(repo, 'addRemote', { name: 'origin', url: remote })).status, 200);
    let s = await state(repo);
    assert.deepEqual(s.remotes.map((r) => r.name), ['origin']);
    assert.equal(s.branch.upstream, null);

    const push = await action(repo, 'push', {});
    assert.equal(push.status, 200, JSON.stringify(push.data));
    assert.deepEqual(push.data.results[0].args, ['push', '-u', 'origin', 'main']);
    s = await state(repo);
    assert.equal(s.branch.upstream, 'origin/main');

    const other = tempDir('other');
    git(other, 'clone', '-q', '-b', 'main', remote, '.');
    write(other, 'from-other.txt', 'hi\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'From other');
    git(other, 'push', '-q', 'origin', 'main');

    assert.equal((await action(repo, 'fetch', {})).status, 200);
    s = await state(repo);
    assert.equal(s.branch.behind, 1);
    const pull = await action(repo, 'pull', {});
    assert.equal(pull.status, 200, JSON.stringify(pull.data));
    assert.ok(fs.existsSync(path.join(repo, 'from-other.txt')));
    s = await state(repo);
    assert.equal(s.branch.behind, 0);
  });

  test('pull without an upstream is refused before running git', async () => {
    const repo = makeRepo();
    const r = await action(repo, 'pull', {});
    assert.equal(r.status, 400);
    assert.match(r.data.error, /upstream/);
  });

  test('merge conflicts are listed and shown with markers', async () => {
    const repo = makeRepo({ files: { 'c.txt': 'base\n' } });
    git(repo, 'switch', '-q', '-c', 'other');
    write(repo, 'c.txt', 'other\n');
    git(repo, 'commit', '-qam', 'other');
    git(repo, 'switch', '-q', 'main');
    write(repo, 'c.txt', 'main\n');
    git(repo, 'commit', '-qam', 'main');
    try {
      git(repo, 'merge', 'other');
    } catch {
      /* conflict expected */
    }
    const s = await state(repo);
    assert.equal(s.operation, 'merge');
    assert.deepEqual(s.files.conflicts.map((f) => f.path), ['c.txt']);
    const d = await get('/api/diff', { repo, path: 'c.txt', mode: 'conflict' });
    assert.ok(d.data.files[0].hunks[0].lines.some((l) => l.text.startsWith('<<<<<<<')));
  });

  test('paths outside the repository are refused', async () => {
    const repo = makeRepo();
    const r = await get('/api/diff', { repo, path: '../outside.txt', mode: 'untracked' });
    assert.equal(r.status, 400);
  });

  test('the command log records commands', async () => {
    const repo = makeRepo();
    await action(repo, 'stageAll');
    const r = await get('/api/commands');
    const last = r.data.entries.filter((e) => e.kind === 'write').pop();
    assert.equal(last.display, 'git add -A');
    assert.equal(last.status, 'ok');
  });
});

describe('folder browser', () => {
  test('lists sub-folders and marks repositories', async () => {
    const dir = tempDir('browse');
    fs.mkdirSync(path.join(dir, 'plain'));
    git(dir, 'init', '-q', 'a-repo');
    const r = await get('/api/fs', { path: dir });
    assert.equal(r.status, 200);
    const names = Object.fromEntries(r.data.folders.map((f) => [f.name, f.isRepo]));
    assert.deepEqual(names, { 'a-repo': true, plain: false });
  });
});
