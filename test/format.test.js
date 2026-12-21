import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCommand, quoteArg } from '../src/shared/format.js';

test('safe arguments are not quoted', () => {
  assert.equal(quoteArg('status'), 'status');
  assert.equal(quoteArg('--porcelain=v2'), '--porcelain=v2');
  assert.equal(quoteArg('src/a.js'), 'src/a.js');
  assert.equal(quoteArg('origin/main'), 'origin/main');
});

test('empty arguments become empty quotes', () => {
  assert.equal(quoteArg(''), "''");
});

test('spaces, Unicode and Windows paths use single quotes and keep backslashes', () => {
  assert.equal(quoteArg('my file.txt'), "'my file.txt'");
  assert.equal(quoteArg('größe.txt'), "'größe.txt'");
  assert.equal(quoteArg('C:\\Users\\me\\repo'), "'C:\\Users\\me\\repo'");
  assert.equal(quoteArg('emoji 🚀'), "'emoji 🚀'");
});

test('text with a single quote falls back to escaped double quotes', () => {
  assert.equal(quoteArg("don't"), '"don\'t"');
  assert.equal(quoteArg('it\'s "$HOME" `x`'), '"it\'s \\"\\$HOME\\" \\`x\\`"');
  // A backslash is only escaped where it would otherwise be special.
  assert.equal(quoteArg("C:\\it's\\"), '"C:\\it\'s\\\\"');
});

test('formatCommand joins quoted arguments', () => {
  assert.equal(formatCommand(['git', 'add', '--', 'a b.txt', 'c.txt']), "git add -- 'a b.txt' c.txt");
  assert.equal(formatCommand(['git', 'commit', '-m', 'Line 1\nLine 2']), "git commit -m 'Line 1\nLine 2'");
});
