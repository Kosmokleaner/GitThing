import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedRanges, escapeHtml, formatSize, relativeTime, renderCode, splitPath } from '../public/js/render.js';

test('escapeHtml escapes markup', () => {
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

test('tabs stay real tab characters inside a marker span', () => {
  const html = renderCode('\tx\ty', { eolMarkers: false });
  assert.equal(html, '<span class="ws-tab">\t</span>x<span class="ws-tab">\t</span>y');
});

test('spaces are wrapped only when requested', () => {
  assert.equal(renderCode('a b', { eolMarkers: false }), 'a b');
  assert.equal(renderCode('a b', { eolMarkers: false, showSpaces: true }), 'a<span class="ws-space"> </span>b');
});

test('CRLF and LF line endings become badges', () => {
  assert.match(renderCode('x\r'), /x<span class="eol eol-cr"[^>]*>CR<\/span><span class="eol eol-lf"[^>]*>LF<\/span>$/);
  assert.match(renderCode('x'), /x<span class="eol eol-lf"[^>]*>LF<\/span>$/);
  const noEol = renderCode('x', { noEol: true });
  assert.doesNotMatch(noEol, /eol-lf/);
  assert.match(noEol, /class="noeol"/);
});

test('a CR in the middle of a line is shown as a control character', () => {
  assert.match(renderCode('a\rb', { eolMarkers: false }), /a<span class="ctrl" title="U\+000D CR">␍<\/span>b/);
});

test('control, invisible and bidi characters are always visible', () => {
  assert.match(renderCode('\u0000', { eolMarkers: false }), /U\+0000 NUL/);
  assert.match(renderCode('\u001b[0m', { eolMarkers: false }), /␛/);
  assert.match(renderCode('a\u200bb', { eolMarkers: false }), /U\+200B ZERO WIDTH SPACE/);
  assert.match(renderCode('\u202e', { eolMarkers: false }), /RIGHT-TO-LEFT OVERRIDE/);
  assert.match(renderCode('\ufeffx', { eolMarkers: false }), /BYTE ORDER MARK/);
  assert.match(renderCode('\ufffd', { eolMarkers: false }), /class="bad-char"/);
  assert.match(renderCode('a\u00a0b', { eolMarkers: false }), /ws-nbsp/);
});

test('Unicode text, emoji and HTML pass through safely', () => {
  assert.equal(renderCode('Grüße 👋 日本語 <b>', { eolMarkers: false }), 'Grüße 👋 日本語 &lt;b&gt;');
});

test('splitPath separates directory and name', () => {
  assert.deepEqual(splitPath('a/b/c.txt'), { dir: 'a/b', name: 'c.txt' });
  assert.deepEqual(splitPath('c.txt'), { dir: '', name: 'c.txt' });
});

test('relativeTime describes past dates', () => {
  const now = Date.parse('2026-01-10T00:00:00Z');
  assert.match(relativeTime('2026-01-09T00:00:00Z', now), /day|yesterday/i);
  assert.equal(relativeTime('not a date', now), '');
});

test('changedRanges marks the changed words of a line pair', () => {
  assert.deepEqual(changedRanges('const a = 1;', 'const b = 1;'), { del: [[6, 7]], add: [[6, 7]] });
  // Two separate changes stay two ranges; shared words in between are not marked.
  assert.deepEqual(changedRanges('foo(bar, baz)', 'foo(qux, baz2)'), { del: [[4, 7], [9, 12]], add: [[4, 7], [9, 13]] });
  // An insertion marks nothing on the removed side.
  assert.deepEqual(changedRanges('call(a)', 'call(a, b)'), { del: [], add: [[6, 9]] });
});

test('changedRanges returns null for rewritten, identical or empty lines', () => {
  assert.equal(changedRanges('    return total;', '    if (ready) {'), null); // only indentation in common
  assert.equal(changedRanges('same', 'same'), null);
  assert.equal(changedRanges('', 'x'), null);
});

test('changedRanges counts UTF-16 offsets and sees whitespace and CR changes', () => {
  assert.deepEqual(changedRanges('größe 👋 a', 'größe 👋 b'), { del: [[9, 10]], add: [[9, 10]] });
  assert.deepEqual(changedRanges('a b', 'a  b'), { del: [[1, 2]], add: [[1, 3]] });
  assert.deepEqual(changedRanges('x = 1\r', 'x = 1'), { del: [[5, 6]], add: [] });
});

test('renderCode wraps changed and unchanged parts', () => {
  const html = renderCode('const a = 1;', { eolMarkers: false, changes: [[6, 7]] });
  assert.equal(html, '<span class="same">const </span><span class="ch">a</span><span class="same"> = 1;</span>');
  // Markers stay whole inside a part, and a changed CR marks its badge.
  assert.equal(
    renderCode('\tb', { eolMarkers: false, changes: [[1, 2]] }),
    '<span class="same"><span class="ws-tab">\t</span></span><span class="ch">b</span>',
  );
  assert.match(renderCode('x\r', { changes: [[1, 2]] }), /class="eol eol-cr ch"/);
});

test('formatSize uses bytes, then KB, MB with up to one decimal', () => {
  assert.equal(formatSize(0), '0 bytes');
  assert.equal(formatSize(1), '1 byte');
  assert.equal(formatSize(1023), '1023 bytes');
  assert.equal(formatSize(1024), '1 KB');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(20 * 1024 + 300), '20 KB');
  assert.equal(formatSize(3 * 1024 * 1024), '3 MB');
});
