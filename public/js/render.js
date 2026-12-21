// Pure HTML rendering helpers (no DOM access) so they can be unit tested
// in Node.js.

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

// Invisible or direction-changing characters that should never hide in a
// diff (see "Trojan Source", CVE-2021-42574).
const INVISIBLE = new Map([
  [0x00ad, 'SOFT HYPHEN'],
  [0x061c, 'ARABIC LETTER MARK'],
  [0x180e, 'MONGOLIAN VOWEL SEPARATOR'],
  [0x200b, 'ZERO WIDTH SPACE'],
  [0x200c, 'ZERO WIDTH NON-JOINER'],
  [0x200d, 'ZERO WIDTH JOINER'],
  [0x200e, 'LEFT-TO-RIGHT MARK'],
  [0x200f, 'RIGHT-TO-LEFT MARK'],
  [0x2028, 'LINE SEPARATOR'],
  [0x2029, 'PARAGRAPH SEPARATOR'],
  [0x202a, 'LEFT-TO-RIGHT EMBEDDING'],
  [0x202b, 'RIGHT-TO-LEFT EMBEDDING'],
  [0x202c, 'POP DIRECTIONAL FORMATTING'],
  [0x202d, 'LEFT-TO-RIGHT OVERRIDE'],
  [0x202e, 'RIGHT-TO-LEFT OVERRIDE'],
  [0x2060, 'WORD JOINER'],
  [0x2066, 'LEFT-TO-RIGHT ISOLATE'],
  [0x2067, 'RIGHT-TO-LEFT ISOLATE'],
  [0x2068, 'FIRST STRONG ISOLATE'],
  [0x2069, 'POP DIRECTIONAL ISOLATE'],
  [0xfeff, 'BYTE ORDER MARK / ZERO WIDTH NO-BREAK SPACE'],
]);

const C0_NAMES = [
  'NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'TAB', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI',
  'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US',
];

export function codePointLabel(cp) {
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

// Words for the in-line diff: runs of letters, digits and _, runs of
// whitespace, or any other single character.
const WORD = /[\p{L}\p{N}_]+|\s+|[^]/gu;
const MAX_CELLS = 250000; // skip very long lines (about 500 × 500 words)
const MIN_SIMILARITY = 0.35; // share less than this and the lines count as rewritten

/**
 * Which parts of a removed line and its added replacement differ, word by
 * word (a longest-common-subsequence over words).
 *
 * @param {string} a The removed line.
 * @param {string} b The added line.
 * @returns {{ del: number[][], add: number[][] } | null} [start, end) offsets
 *   of the changed parts in each line, or null when the lines share too little
 *   for a highlight to help, or are too long.
 */
export function changedRanges(a, b) {
  const wa = a.match(WORD) || [];
  const wb = b.match(WORD) || [];
  const n = wa.length;
  const m = wb.length;
  if (!n || !m || n * m > MAX_CELLS) return null;
  // lcs[i * (m + 1) + j]: common words of wa[i..] and wb[j..]
  const lcs = new Uint16Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * (m + 1) + j] =
        wa[i] === wb[j] ? lcs[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(lcs[(i + 1) * (m + 1) + j], lcs[i * (m + 1) + j + 1]);
    }
  }
  const sameA = new Uint8Array(n);
  const sameB = new Uint8Array(m);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (wa[i] === wb[j]) {
      sameA[i++] = 1;
      sameB[j++] = 1;
    } else if (lcs[(i + 1) * (m + 1) + j] >= lcs[i * (m + 1) + j + 1]) i++;
    else j++;
  }
  // Similarity counts only non-space characters, so shared indentation alone
  // does not pair two unrelated lines.
  const solid = (words, same, want) => words.reduce((t, w, k) => (same[k] === want && /\S/.test(w) ? t + w.length : t), 0);
  const common = solid(wa, sameA, 1);
  const total = common * 2 + solid(wa, sameA, 0) + solid(wb, sameB, 0);
  if (!common || (common * 2) / total < MIN_SIMILARITY) return null;
  const ranges = (words, same) => {
    const out = [];
    let pos = 0;
    words.forEach((w, k) => {
      if (!same[k]) {
        const last = out[out.length - 1];
        if (last && last[1] === pos) last[1] += w.length;
        else out.push([pos, pos + w.length]);
      }
      pos += w.length;
    });
    return out;
  };
  const del = ranges(wa, sameA);
  const add = ranges(wb, sameB);
  return del.length || add.length ? { del, add } : null;
}

/**
 * Render one line of file content as HTML.
 *
 * - Tabs are kept as real tab characters (so CSS tab-size works) inside a
 *   span that can draw an arrow on top.
 * - A trailing CR becomes a "CR" badge; the line feed becomes an "LF" badge.
 *   Both are hidden by CSS unless "show line endings" is on.
 * - Control characters, invisible/bidi Unicode characters and U+FFFD
 *   (invalid UTF-8) are always made visible.
 *
 * @param {string} text   Line content, possibly ending with "\r".
 * @param {object} [opts]
 * @param {boolean} [opts.showSpaces] Wrap spaces so CSS can draw dots.
 * @param {boolean} [opts.noEol] The line has no trailing newline.
 * @param {boolean} [opts.eolMarkers=true] Append CR/LF badges.
 * @param {number[][]} [opts.changes] [start, end) offsets of changed parts
 *   (see changedRanges): wrapped in class "ch", the rest in class "same".
 * @returns {string}
 */
export function renderCode(text, { showSpaces = false, noEol = false, eolMarkers = true, changes = null } = {}) {
  let body = text;
  let trailingCr = false;
  if (body.endsWith('\r')) {
    trailingCr = true;
    body = body.slice(0, -1);
  }

  let out = '';
  let plain = '';
  const flush = () => {
    if (plain) {
      out += escapeHtml(plain);
      plain = '';
    }
  };
  const inChange = (i) => changes.some(([start, end]) => start <= i && i < end);
  let part = null; // 'ch' or 'same' while changes are marked
  const setPart = (next) => {
    if (next === part) return;
    flush();
    if (part) out += '</span>';
    if (next) out += `<span class="${next}">`;
    part = next;
  };

  let i = 0;
  for (const ch of body) {
    if (changes) setPart(inChange(i) ? 'ch' : 'same');
    i += ch.length;
    const cp = ch.codePointAt(0);
    if (ch === '\t') {
      flush();
      out += '<span class="ws-tab">\t</span>';
    } else if (ch === ' ') {
      if (showSpaces) {
        flush();
        out += '<span class="ws-space"> </span>';
      } else {
        plain += ch;
      }
    } else if (cp === 0xa0) {
      flush();
      out += '<span class="ws-nbsp" title="U+00A0 NO-BREAK SPACE">\u00a0</span>';
    } else if (cp < 0x20 || cp === 0x7f) {
      flush();
      const name = cp === 0x7f ? 'DEL' : C0_NAMES[cp];
      const picture = String.fromCodePoint(cp === 0x7f ? 0x2421 : 0x2400 + cp);
      out += `<span class="ctrl" title="${codePointLabel(cp)} ${name}">${picture}</span>`;
    } else if (INVISIBLE.has(cp)) {
      flush();
      out += `<span class="ctrl" title="${codePointLabel(cp)} ${INVISIBLE.get(cp)}">${codePointLabel(cp)}</span>`;
    } else if (cp === 0xfffd) {
      flush();
      out += '<span class="bad-char" title="U+FFFD: bytes that are not valid UTF-8">\ufffd</span>';
    } else {
      plain += ch;
    }
  }
  flush();
  setPart(null);

  if (eolMarkers) {
    const crClass = changes && trailingCr && inChange(body.length) ? 'eol eol-cr ch' : 'eol eol-cr';
    if (trailingCr) out += `<span class="${crClass}" title="Carriage return (\\r)">CR</span>`;
    if (!noEol) out += '<span class="eol eol-lf" title="Line feed (\\n)">LF</span>';
  }
  if (noEol) out += '<span class="noeol" title="No newline at end of file">no newline at end</span>';
  return out;
}

/** "512 bytes", "1.5 KB", "12 MB" (1 KB = 1024 bytes). */
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} ${units[u]}`;
}

/** "2 days ago" style text. */
export function relativeTime(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const diff = (t - now) / 1000;
  const abs = Math.abs(diff);
  const units = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, sec] of units) {
    if (abs >= sec) return rtf.format(Math.round(diff / sec), unit);
  }
  return rtf.format(Math.round(diff), 'second');
}

/** Split a repo-relative path into directory and file name. */
export function splitPath(p) {
  const clean = p.endsWith('/') ? p.slice(0, -1) : p;
  const idx = clean.lastIndexOf('/');
  if (idx < 0) return { dir: '', name: p };
  return { dir: clean.slice(0, idx), name: p.slice(idx + 1) };
}
