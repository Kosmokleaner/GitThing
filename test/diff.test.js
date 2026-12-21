import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffStats, parseDiff, unquoteGitPath } from '../src/shared/diff.js';

test('unquoteGitPath decodes C-style quoted UTF-8 paths', () => {
  assert.equal(unquoteGitPath('"a/\\303\\244 b.txt"'), 'a/ä b.txt');
  assert.equal(unquoteGitPath('"tab\\there"'), 'tab\there');
  assert.equal(unquoteGitPath('"quote\\"d"'), 'quote"d');
  assert.equal(unquoteGitPath('plain.txt'), 'plain.txt');
});

test('parses a modified file with line numbers', () => {
  const text = [
    'diff --git a/hello.js b/hello.js',
    'index 1111111..2222222 100644',
    '--- a/hello.js',
    '+++ b/hello.js',
    '@@ -1,3 +1,4 @@ function greet() {',
    ' line one',
    '-old two',
    '+new two',
    '+added three',
    ' line four',
    '',
  ].join('\n');
  const [f] = parseDiff(text);
  assert.equal(f.status, 'modified');
  assert.equal(f.oldPath, 'hello.js');
  assert.equal(f.newPath, 'hello.js');
  assert.equal(f.hunks.length, 1);
  const h = f.hunks[0];
  assert.equal(h.section, 'function greet() {');
  assert.deepEqual(
    h.lines.map((l) => [l.type, l.oldNo, l.newNo, l.text]),
    [
      ['ctx', 1, 1, 'line one'],
      ['del', 2, null, 'old two'],
      ['add', null, 2, 'new two'],
      ['add', null, 3, 'added three'],
      ['ctx', 3, 4, 'line four'],
    ],
  );
  assert.deepEqual(diffStats(f), { added: 2, removed: 1 });
});

test('keeps CR characters and tabs, and marks "No newline at end of file"', () => {
  const text = [
    'diff --git a/w.txt b/w.txt',
    '--- a/w.txt',
    '+++ b/w.txt',
    '@@ -1,2 +1,2 @@',
    ' \tindented\r',
    '-last',
    '\\ No newline at end of file',
    '+last\r',
    '',
  ].join('\n');
  const [f] = parseDiff(text);
  const [a, b, c] = f.hunks[0].lines;
  assert.equal(a.text, '\tindented\r');
  assert.equal(b.noEol, true);
  assert.equal(c.noEol, false);
  assert.equal(c.text, 'last\r');
});

test('new, deleted and renamed files, including names with spaces and Unicode', () => {
  const text = [
    'diff --git a/neu – datei.md b/neu – datei.md',
    'new file mode 100644',
    'index 0000000..e69de29',
    '--- /dev/null',
    '+++ b/neu – datei.md\t',
    '@@ -0,0 +1 @@',
    '+hi',
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    'index e69de29..0000000',
    'diff --git a/old name.txt b/new name.txt',
    'similarity index 90%',
    'rename from old name.txt',
    'rename to new name.txt',
    'diff --git "a/\\303\\244.txt" "b/\\303\\244.txt"',
    'index 1..2 100644',
    '--- "a/\\303\\244.txt"',
    '+++ "b/\\303\\244.txt"',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    '',
  ].join('\n');
  const files = parseDiff(text);
  assert.equal(files.length, 4);
  assert.equal(files[0].status, 'added');
  assert.equal(files[0].newPath, 'neu – datei.md');
  assert.equal(files[0].oldPath, null);
  assert.equal(files[1].status, 'deleted');
  assert.equal(files[1].oldPath, 'gone.txt');
  assert.equal(files[1].newPath, null);
  assert.equal(files[2].status, 'renamed');
  assert.equal(files[2].oldPath, 'old name.txt');
  assert.equal(files[2].newPath, 'new name.txt');
  assert.equal(files[2].similarity, '90%');
  assert.equal(files[3].newPath, 'ä.txt');
  assert.equal(files[3].hunks[0].lines.length, 2);
});

test('binary files and mode changes', () => {
  const text = [
    'diff --git a/img.png b/img.png',
    'index 1..2 100644',
    'Binary files a/img.png and b/img.png differ',
    'diff --git a/run.sh b/run.sh',
    'old mode 100644',
    'new mode 100755',
    '',
  ].join('\n');
  const [bin, mode] = parseDiff(text);
  assert.equal(bin.binary, true);
  assert.equal(bin.oldOid, '1');
  assert.equal(bin.newOid, '2');
  assert.equal(mode.oldMode, '100644');
  assert.equal(mode.newMode, '100755');
  assert.equal(mode.hunks.length, 0);
});

test('lines that look like headers inside a hunk are content', () => {
  const text = [
    'diff --git a/a.md b/a.md',
    '--- a/a.md',
    '+++ b/a.md',
    '@@ -1,2 +1,2 @@',
    '---- not a header',
    '+++++ also content',
    '-x',
    '+y',
    '',
  ].join('\n');
  const [f] = parseDiff(text);
  assert.deepEqual(
    f.hunks[0].lines.map((l) => [l.type, l.text]),
    [
      ['del', '--- not a header'],
      ['add', '++++ also content'],
      ['del', 'x'],
      ['add', 'y'],
    ],
  );
});

test('empty input gives no files', () => {
  assert.deepEqual(parseDiff(''), []);
});
