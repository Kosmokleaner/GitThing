// Renders parsed diffs (see src/shared/diff.js) as HTML.

import { diffStats } from '/shared/diff.js';
import { changedRanges, escapeHtml, formatSize, renderCode } from './render.js';

const LINE_BUDGET = 20000; // lines rendered before "Show everything"

const STATUS_LETTER = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  conflict: 'U',
};

const CONFLICT_MARKER = /^(<{7}|={7}|>{7}|\|{7})(\s|$)/;

export function fileDisplayPath(f) {
  if ((f.status === 'renamed' || f.status === 'copied') && f.oldPath && f.newPath && f.oldPath !== f.newPath) {
    return `${f.oldPath} → ${f.newPath}`;
  }
  return f.newPath || f.oldPath || '';
}

/** " Size: 1.2 KB → 3.4 KB (+2.2 KB)." for a binary file, from the sizes the server adds. */
function binarySizes(f) {
  const before = f.oldSize ?? null;
  const after = f.newSize ?? null;
  if (before !== null && after !== null) {
    const d = after - before;
    const change = d === 0 ? 'same size' : `${d > 0 ? '+' : '−'}${formatSize(Math.abs(d))}`;
    return ` Size: ${formatSize(before)} → ${formatSize(after)} (${change}).`;
  }
  if (after !== null) return ` Size: ${formatSize(after)}${f.status === 'added' ? ' (new file)' : ''}.`;
  if (before !== null) return ` Size: ${formatSize(before)}${f.status === 'deleted' ? ' (deleted)' : ''}.`;
  return '';
}

function maxLineNo(files) {
  let max = 0;
  for (const f of files) {
    for (const hk of f.hunks) {
      max = Math.max(max, hk.oldStart + hk.oldLines, hk.newStart + hk.newLines);
      for (const l of hk.lines) max = Math.max(max, l.oldNo || 0, l.newNo || 0);
    }
  }
  return max;
}

/**
 * Changed parts of each removed or added line, for the in-line highlight.
 * A run of removed lines followed by a run of added lines is paired line by
 * line (first with first, and so on); pairs that share too little get none.
 * @returns {Map<object, number[][]>} line → [start, end) ranges
 */
export function inlineChanges(lines) {
  const out = new Map();
  for (let i = 0; i < lines.length; ) {
    if (lines[i].type !== 'del') {
      i++;
      continue;
    }
    let d = i;
    while (d < lines.length && lines[d].type === 'del') d++;
    let a = d;
    while (a < lines.length && lines[a].type === 'add') a++;
    for (let k = 0; k < Math.min(d - i, a - d); k++) {
      const r = changedRanges(lines[i + k].text, lines[d + k].text);
      if (r) {
        out.set(lines[i + k], r.del);
        out.set(lines[d + k], r.add);
      }
    }
    i = a;
  }
  return out;
}

/**
 * @param {object[]} files parsed diff files
 * @param {{ showSpaces?: boolean, unlimited?: boolean, showFileHeaders?: boolean, inline?: boolean }} opts
 *   `inline`: highlight the changed words within changed lines.
 * @returns {{ html: string, truncated: boolean }}
 */
export function renderDiffHtml(files, { showSpaces = false, unlimited = false, showFileHeaders = true, inline = true, allWhitespace = false } = {}) {
  const lnWidth = Math.max(3, String(maxLineNo(files)).length) + 1;
  let budget = unlimited ? Infinity : LINE_BUDGET;
  let truncated = false;
  // allWhitespace: mark spaces, tabs and line ends in this diff whatever the View settings say.
  const parts = [`<div class="diff${allWhitespace ? ' ws-all' : ''}" style="--ln-w:${lnWidth}ch">`];

  files.forEach((f, idx) => {
    parts.push(`<div class="dfile" id="dfile-${idx}">`);
    if (showFileHeaders) {
      const letter = STATUS_LETTER[f.status] || 'M';
      const { added, removed } = diffStats(f);
      parts.push(
        `<div class="dfile-head"><span class="st st-${letter}">${letter}</span>` +
          `<span class="path">${escapeHtml(fileDisplayPath(f))}</span>` +
          (f.binary ? '' : `<span class="stat-add">+${added}</span><span class="stat-del">−${removed}</span>`) +
          (f.similarity ? `<span class="muted">${escapeHtml(f.similarity)} similar</span>` : '') +
          '</div>',
      );
    }
    const notes = [];
    if (f.oldMode && f.newMode && f.oldMode !== f.newMode) notes.push(`File mode changed: ${f.oldMode} → ${f.newMode}`);
    if (f.binary) notes.push(`Binary file: no text diff to show.${binarySizes(f)}`);
    else if (!f.hunks.length) {
      if (f.status === 'added') notes.push('Empty file.');
      else if (f.status === 'renamed' || f.status === 'copied') notes.push('Content unchanged.');
      else if (!notes.length) notes.push('No content changes.');
    }
    for (const n of notes) parts.push(`<div class="dfile-note">${escapeHtml(n)}</div>`);

    for (const hk of f.hunks) {
      if (budget <= 0) {
        truncated = true;
        break;
      }
      const changes = inline && f.status !== 'conflict' ? inlineChanges(hk.lines) : null;
      if (hk.header) parts.push(`<div class="dhunk">${escapeHtml(hk.header)}</div>`);
      else if (hk.section) parts.push(`<div class="dhunk">${escapeHtml(hk.section)}</div>`);
      for (const l of hk.lines) {
        if (budget-- <= 0) {
          truncated = true;
          break;
        }
        const marker = f.status === 'conflict' && CONFLICT_MARKER.test(l.text);
        const cls = marker ? 'marker' : l.type;
        const sign = l.type === 'add' ? '+' : l.type === 'del' ? '−' : '';
        parts.push(
          `<div class="dl ${cls}"><span class="ln">${l.oldNo ?? ''}</span><span class="ln">${l.newNo ?? ''}</span>` +
            `<span class="sg">${sign}</span><span class="code">${renderCode(l.text, {
              showSpaces,
              noEol: l.noEol,
              changes: changes && changes.get(l),
            })}</span></div>`,
        );
      }
    }
    parts.push('</div>');
  });
  parts.push('</div>');
  if (truncated) {
    parts.push(
      `<div class="diff-more"><span class="muted">Large diff: only the first ${LINE_BUDGET.toLocaleString()} lines are shown.</span> ` +
        '<button type="button" class="btn small" data-show-all>Show everything</button></div>',
    );
  }
  return { html: parts.join(''), truncated };
}
