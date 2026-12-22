import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS, ActionError, buildAction, previewAction } from '../src/shared/actions.js';

const args = (name, params, ctx) => buildAction(name, params, ctx).map((c) => c.args);

test('every action has a label and a build function', () => {
  for (const [name, a] of Object.entries(ACTIONS)) {
    assert.equal(typeof a.label, 'string', name);
    assert.equal(typeof a.build, 'function', name);
  }
});

test('stage and stage all', () => {
  assert.deepEqual(args('stage', { paths: ['a.txt', 'dir/b c.txt'] }), [['add', '--', 'a.txt', 'dir/b c.txt']]);
  assert.deepEqual(args('stageAll'), [['add', '-A']]);
});

test('unstage uses restore, or rm --cached before the first commit', () => {
  assert.deepEqual(args('unstage', { paths: ['a.txt'] }, { unborn: false }), [['restore', '--staged', '--', 'a.txt']]);
  assert.deepEqual(args('unstage', { paths: ['a.txt'] }, { unborn: true }), [['rm', '--cached', '-r', '-q', '--', 'a.txt']]);
  assert.deepEqual(args('unstageAll'), [['reset', '-q']]);
});

test('discard restores tracked files and cleans untracked ones', () => {
  assert.deepEqual(args('discard', { paths: ['a.txt'], untracked: ['new.txt'] }), [
    ['restore', '--', 'a.txt'],
    ['clean', '-f', '-q', '--', 'new.txt'],
  ]);
  assert.deepEqual(args('discard', { untracked: ['new.txt'] }), [['clean', '-f', '-q', '--', 'new.txt']]);
  assert.equal(ACTIONS.discard.destructive, true);
  assert.throws(() => buildAction('discard', {}), ActionError);
});

test('commit requires a message unless amending', () => {
  assert.deepEqual(args('commit', { message: 'Hello\n\nBody' }), [['commit', '-m', 'Hello\n\nBody']]);
  assert.deepEqual(args('commit', { message: 'Fix', amend: true }), [['commit', '--amend', '-m', 'Fix']]);
  assert.deepEqual(args('commit', { message: '  ', amend: true }), [['commit', '--amend', '--no-edit']]);
  assert.throws(() => buildAction('commit', { message: '   ' }), /message is required/);
});

test('a commit message starting with a dash is fine (it is the value of -m)', () => {
  assert.deepEqual(args('commit', { message: '-x' }), [['commit', '-m', '-x']]);
});

test('names that look like options are rejected', () => {
  assert.throws(() => buildAction('switchBranch', { name: '-f' }), /must not start with "-"/);
  assert.throws(() => buildAction('createBranch', { name: '--orphan' }), ActionError);
  assert.throws(() => buildAction('addRemote', { name: 'x', url: '--upload-pack=evil' }), ActionError);
  assert.throws(() => buildAction('checkoutDetached', { rev: '-p' }), ActionError);
});

test('branch actions', () => {
  assert.deepEqual(args('switchBranch', { name: 'feature/ä' }), [['switch', 'feature/ä']]);
  assert.deepEqual(args('createBranch', { name: 'x' }), [['switch', '-c', 'x']]);
  assert.deepEqual(args('createBranch', { name: 'x', startPoint: 'abc123', checkout: false }), [['branch', 'x', 'abc123']]);
  assert.deepEqual(args('trackRemoteBranch', { remoteBranch: 'origin/feat/y' }), [['switch', '-c', 'feat/y', '--track', 'origin/feat/y']]);
  assert.deepEqual(args('deleteBranch', { name: 'x' }), [['branch', '-d', 'x']]);
  assert.deepEqual(args('deleteBranch', { name: 'x', force: true }), [['branch', '-D', 'x']]);
});

test('push sets the upstream when there is none', () => {
  const ctx = { branch: 'main', upstream: null, remotes: ['upstream', 'origin'] };
  assert.deepEqual(args('push', {}, ctx), [['push', '-u', 'origin', 'main']]);
  assert.deepEqual(args('push', {}, { ...ctx, remotes: ['backup'] }), [['push', '-u', 'backup', 'main']]);
  assert.deepEqual(args('push', {}, { ...ctx, upstream: 'origin/main' }), [['push']]);
  assert.throws(() => buildAction('push', {}, { ...ctx, remotes: [] }), /No remote/);
  assert.throws(() => buildAction('push', {}, { ...ctx, detached: true }), /detached/);
  assert.throws(() => buildAction('push', {}, { ...ctx, unborn: true }), /first commit/);
});

test('pull needs an upstream; fetch needs a remote', () => {
  assert.deepEqual(args('pull', {}, { upstream: 'origin/main' }), [['pull']]);
  assert.throws(() => buildAction('pull', {}, { upstream: null }), /no upstream/);
  assert.deepEqual(args('fetch', {}, { remotes: ['origin'] }), [['fetch', '--all']]);
  assert.throws(() => buildAction('fetch', {}, { remotes: [] }), /No remote/);
});

test('init puts the folder after --', () => {
  assert.deepEqual(args('init', { path: '/tmp/x' }), [['init', '--', '/tmp/x']]);
  assert.deepEqual(args('init', { path: '-weird', initialBranch: 'main' }), [['init', '-b', 'main', '--', '-weird']]);
});

test('unknown actions are rejected', () => {
  assert.throws(() => buildAction('rm -rf', {}), /Unknown action/);
  assert.throws(() => buildAction('__proto__', {}), /Unknown action/);
});

test('previewAction formats commands or returns the error', () => {
  assert.deepEqual(previewAction('stage', { paths: ['a b.txt'] }), { ok: true, lines: ["git add -- 'a b.txt'"] });
  const p = previewAction('pull', {}, {});
  assert.equal(p.ok, false);
  assert.match(p.error, /upstream/);
});

test('stash push, apply, pop and drop', () => {
  assert.deepEqual(args('stashPush', {}), [['stash', 'push']]);
  assert.deepEqual(args('stashPush', { message: ' half done ', includeUntracked: true }), [
    ['stash', 'push', '--include-untracked', '-m', 'half done'],
  ]);
  assert.throws(() => buildAction('stashPush', { message: 'two\nlines' }), ActionError);
  assert.deepEqual(args('stashApply', { ref: 'stash@{0}' }), [['stash', 'apply', 'stash@{0}']]);
  assert.deepEqual(args('stashPop', { ref: 'stash@{2}' }), [['stash', 'pop', 'stash@{2}']]);
  assert.deepEqual(args('stashDrop', { ref: 'stash@{1}' }), [['stash', 'drop', 'stash@{1}']]);
  assert.equal(ACTIONS.stashDrop.destructive, true);
  for (const ref of ['stash', 'stash@{x}', '--all', 'main', 'stash@{0}; rm']) {
    assert.throws(() => buildAction('stashDrop', { ref }), ActionError, ref);
  }
  // The displayed command quotes the braces, which PowerShell would otherwise read.
  assert.deepEqual(previewAction('stashApply', { ref: 'stash@{0}' }).lines, ["git stash apply 'stash@{0}'"]);
});

test('stash push can be limited to files', () => {
  assert.deepEqual(args('stashPush', { paths: ['a.txt', 'dir/b c.txt'] }), [['stash', 'push', '--', 'a.txt', 'dir/b c.txt']]);
  assert.deepEqual(args('stashPush', { paths: ['new.txt'], includeUntracked: true, message: 'm' }), [
    ['stash', 'push', '--include-untracked', '-m', 'm', '--', 'new.txt'],
  ]);
  assert.throws(() => buildAction('stashPush', { paths: [] }), ActionError);
});
