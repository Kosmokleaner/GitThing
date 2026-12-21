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
 * @returns {string}
 */
export function renderCode(text, { showSpaces = false, noEol = false, eolMarkers = true } = {}) {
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

  for (const ch of body) {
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

  if (eolMarkers) {
    if (trailingCr) out += '<span class="eol eol-cr" title="Carriage return (\\r)">CR</span>';
    if (!noEol) out += '<span class="eol eol-lf" title="Line feed (\\n)">LF</span>';
  }
  if (noEol) out += '<span class="noeol" title="No newline at end of file">no newline at end</span>';
  return out;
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
