// Unified diff parser for `git diff` / `git show` output. Shared and
// dependency free.
//
// Line text is kept byte-for-byte as git printed it (minus the leading
// +/-/space and the trailing LF), so a trailing "\r" means the file really
// has CRLF line endings at that line.

/**
 * Undo git's C-style path quoting: "a/\303\244 b.txt" -> a/ä b.txt
 * Paths are only quoted when they contain special characters.
 * @param {string} s
 */
export function unquoteGitPath(s) {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const body = s.slice(1, -1);
  const bytes = [];
  const simple = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  const enc = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') {
      bytes.push(...enc.encode(c));
      continue;
    }
    const next = body[i + 1];
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else if (next in simple) {
      bytes.push(simple[next]);
      i += 1;
    } else {
      bytes.push(92);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Strip the a/ or b/ prefix git adds (and handle /dev/null). */
function stripPrefix(p) {
  if (p === '/dev/null') return null;
  const unq = unquoteGitPath(p);
  return unq.replace(/^[abciow12]\//, '');
}

/** Path from a "--- a/x" / "+++ b/x" line. Git appends a TAB when the name has spaces. */
function pathFromMarker(rest) {
  let p = rest;
  if (!p.startsWith('"')) p = p.replace(/\t$/, '');
  return stripPrefix(p);
}

/** Best effort for "diff --git a/x b/x" (ambiguous when names contain " b/"). */
function pathsFromDiffGit(rest) {
  if (rest.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*") (.*)$/.exec(rest);
    if (m) return [stripPrefix(m[1]), stripPrefix(m[2])];
  }
  // Same name on both sides (the common case): "a/NAME b/NAME".
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half)) {
    const a = rest.slice(0, half);
    const b = rest.slice(half + 1);
    if (a.slice(2) === b.slice(2)) return [stripPrefix(a), stripPrefix(b)];
  }
  const idx = rest.indexOf(' b/');
  if (idx > 0) return [stripPrefix(rest.slice(0, idx)), stripPrefix(rest.slice(idx + 1))];
  return [rest, rest];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/**
 * @typedef {object} DiffLine
 * @property {'add'|'del'|'ctx'} type
 * @property {number|null} oldNo
 * @property {number|null} newNo
 * @property {string} text   Line content without the +/-/space prefix.
 * @property {boolean} noEol True when the line has no trailing newline.
 */

/**
 * Parse unified diff text into files and hunks.
 * @param {string} text
 */
export function parseDiff(text) {
  const files = [];
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  let remOld = 0;
  let remNew = 0;
  let lastLine = null;

  const startFile = (oldPath, newPath) => {
    file = {
      oldPath,
      newPath,
      status: 'modified',
      binary: false,
      oldOid: null, // object ids from the "index" line, possibly abbreviated
      newOid: null,
      oldMode: null,
      newMode: null,
      similarity: null,
      headers: [],
      hunks: [],
    };
    files.push(file);
    hunk = null;
    lastLine = null;
  };

  for (const raw of lines) {
    if (raw.startsWith('diff --git ')) {
      const [a, b] = pathsFromDiffGit(raw.slice(11));
      startFile(a, b);
      continue;
    }
    if (raw.startsWith('diff --cc ') || raw.startsWith('diff --combined ')) {
      const p = unquoteGitPath(raw.replace(/^diff --(cc|combined) /, ''));
      startFile(p, p);
      file.combined = true;
      continue;
    }
    if (!file) continue; // preamble (e.g. commit header) is ignored

    if (hunk && (remOld > 0 || remNew > 0)) {
      const c = raw[0];
      if (c === '+' || c === '-' || c === ' ' || raw === '') {
        // An empty line inside a hunk can only be an empty context line whose
        // leading space was stripped by an editor; treat it as context.
        const textPart = raw.slice(1);
        let line;
        if (c === '+') {
          line = { type: 'add', oldNo: null, newNo: newNo++, text: textPart, noEol: false };
          remNew--;
        } else if (c === '-') {
          line = { type: 'del', oldNo: oldNo++, newNo: null, text: textPart, noEol: false };
          remOld--;
        } else {
          line = { type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: textPart, noEol: false };
          remOld--;
          remNew--;
        }
        hunk.lines.push(line);
        lastLine = line;
        continue;
      }
    }
    if (hunk && raw.startsWith('\\')) {
      // "\ No newline at end of file" refers to the previous line.
      if (lastLine) lastLine.noEol = true;
      continue;
    }

    const m = HUNK_RE.exec(raw);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[3]);
      hunk = {
        header: raw,
        oldStart: oldNo,
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: newNo,
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        section: m[5].trim(),
        lines: [],
      };
      remOld = hunk.oldLines;
      remNew = hunk.newLines;
      file.hunks.push(hunk);
      lastLine = null;
      continue;
    }

    // Extended header lines.
    hunk = null;
    file.headers.push(raw);
    if (raw.startsWith('new file mode ')) {
      file.status = 'added';
      file.newMode = raw.slice(14);
    } else if (raw.startsWith('deleted file mode ')) {
      file.status = 'deleted';
      file.oldMode = raw.slice(18);
    } else if (raw.startsWith('old mode ')) {
      file.oldMode = raw.slice(9);
    } else if (raw.startsWith('new mode ')) {
      file.newMode = raw.slice(9);
    } else if (raw.startsWith('rename from ')) {
      file.status = 'renamed';
      file.oldPath = unquoteGitPath(raw.slice(12));
    } else if (raw.startsWith('rename to ')) {
      file.status = 'renamed';
      file.newPath = unquoteGitPath(raw.slice(10));
    } else if (raw.startsWith('copy from ')) {
      file.status = 'copied';
      file.oldPath = unquoteGitPath(raw.slice(10));
    } else if (raw.startsWith('copy to ')) {
      file.status = 'copied';
      file.newPath = unquoteGitPath(raw.slice(8));
    } else if (raw.startsWith('similarity index ')) {
      file.similarity = raw.slice(17);
    } else if (raw.startsWith('index ')) {
      const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(raw);
      if (m) {
        file.oldOid = m[1];
        file.newOid = m[2];
      }
    } else if (raw.startsWith('--- ')) {
      const p = pathFromMarker(raw.slice(4));
      if (p === null) file.status = 'added';
      else file.oldPath = p;
    } else if (raw.startsWith('+++ ')) {
      const p = pathFromMarker(raw.slice(4));
      if (p === null) file.status = 'deleted';
      else file.newPath = p;
    } else if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') {
      file.binary = true;
    }
  }

  for (const f of files) {
    if (f.status === 'added') f.oldPath = null;
    if (f.status === 'deleted') f.newPath = null;
  }
  return files;
}

/** Count added/removed lines of a parsed file. */
export function diffStats(file) {
  let added = 0;
  let removed = 0;
  for (const h of file.hunks) {
    for (const l of h.lines) {
      if (l.type === 'add') added++;
      else if (l.type === 'del') removed++;
    }
  }
  return { added, removed };
}
