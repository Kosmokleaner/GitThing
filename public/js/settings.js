// User settings, stored in localStorage and applied through CSS variables
// and body classes.

import { renderCode } from './render.js';
import { h, openDialog } from './ui.js';

const KEY = 'gitthing.settings.v1';

export const DEFAULTS = {
  theme: 'auto', // auto | light | dark
  uiFontSize: 13,
  codeFontSize: 13,
  codeFont: '',
  tabSize: 4,
  showTabs: false,
  showSpaces: false,
  showEol: false,
  wrapLines: false,
  contextLines: 3,
  ignoreWhitespace: false,
  sidebarWidth: 340,
  logHeight: 220,
  logVisible: false,
  logShowReads: true,
};

const LIMITS = {
  uiFontSize: [9, 28],
  codeFontSize: [8, 36],
  tabSize: [1, 16],
  contextLines: [0, 100],
  sidebarWidth: [200, 2000],
  logHeight: [80, 2000],
};

export function loadSettings() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {
    stored = {};
  }
  return sanitize({ ...DEFAULTS, ...stored });
}

function sanitize(s) {
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    const def = DEFAULTS[k];
    let v = s[k];
    if (typeof def === 'number') {
      v = Number(v);
      if (!Number.isFinite(v)) v = def;
      if (LIMITS[k]) v = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Math.round(v)));
    } else if (typeof def === 'boolean') {
      v = !!v;
    } else if (typeof v !== 'string') {
      v = def;
    }
    out[k] = v;
  }
  if (!['auto', 'light', 'dark'].includes(out.theme)) out.theme = 'auto';
  return out;
}

export function saveSettings(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // storage may be unavailable (private mode); settings stay in memory
  }
}

const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function applySettings(s) {
  const root = document.documentElement;
  const dark = s.theme === 'dark' || (s.theme === 'auto' && darkQuery && darkQuery.matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.setProperty('--ui-font-size', `${s.uiFontSize}px`);
  root.style.setProperty('--code-font-size', `${s.codeFontSize}px`);
  root.style.setProperty('--tab-size', String(s.tabSize));
  root.style.setProperty('--sidebar-width', `${s.sidebarWidth}px`);
  root.style.setProperty('--log-height', `${s.logHeight}px`);
  if (s.codeFont.trim()) {
    root.style.setProperty('--code-font', `${cssFontList(s.codeFont)}, ui-monospace, Menlo, Consolas, monospace`);
  } else {
    root.style.removeProperty('--code-font');
  }
  const b = document.body.classList;
  b.toggle('ws-tabs', s.showTabs);
  b.toggle('ws-spaces', s.showSpaces);
  b.toggle('ws-eol', s.showEol);
  b.toggle('wrap', s.wrapLines);
}

/** Quote font family names that need it; drop characters that could break CSS. */
function cssFontList(input) {
  return input
    .split(',')
    .map((f) => f.trim().replace(/["'\\;{}<>]/g, ''))
    .filter(Boolean)
    .map((f) => (/^[a-zA-Z-]+$/.test(f) ? f : `"${f}"`))
    .join(', ');
}

export function onSystemThemeChange(fn) {
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', fn);
}

const SAMPLE_LINES = [
  { text: 'function greet(name) {\r', noEol: false },
  { text: '\tconst msg = `Grüß dich, ${name}! 👋`;\r', noEol: false },
  { text: '\t\treturn msg;  // tabs, CRLF, trailing spaces  \r', noEol: false },
  { text: '    // 4 spaces, LF only, 日本語, Ελληνικά', noEol: false },
  { text: '\tlet x = "a\u00a0b";  // no-break space, zero\u200bwidth', noEol: false },
  { text: '}', noEol: true },
];

/**
 * Show the settings dialog. Changes preview live and are applied on save.
 * @returns {Promise<object|null>} new settings or null when cancelled
 */
export function settingsDialog(current) {
  const draft = { ...current };
  return openDialog({
    title: 'Settings',
    okLabel: 'Save',
    wide: true,
    build({ body, onSubmit, footLeft, done }) {
      const num = (key, label, help) => {
        const input = h('input', { type: 'number', id: `s-${key}`, min: LIMITS[key][0], max: LIMITS[key][1], value: draft[key] });
        input.addEventListener('input', () => {
          const v = Number(input.value);
          if (Number.isFinite(v)) {
            draft[key] = v;
            preview();
          }
        });
        return [h('label', { for: `s-${key}` }, label), h('div', { class: 'row' }, input, help ? h('span', { class: 'muted' }, help) : null)];
      };
      const check = (key, label) => {
        const input = h('input', { type: 'checkbox', checked: draft[key] });
        input.addEventListener('change', () => {
          draft[key] = input.checked;
          preview();
        });
        return h('label', { class: 'check' }, input, label);
      };

      const theme = h(
        'select',
        { id: 's-theme' },
        ...['auto', 'light', 'dark'].map((t) => h('option', { value: t, selected: draft.theme === t }, t[0].toUpperCase() + t.slice(1))),
      );
      theme.addEventListener('change', () => {
        draft.theme = theme.value;
        preview();
      });
      const font = h('input', {
        type: 'text',
        id: 's-font',
        value: draft.codeFont,
        placeholder: 'e.g. JetBrains Mono, Consolas (empty = system monospace)',
        spellcheck: 'false',
      });
      font.addEventListener('input', () => {
        draft.codeFont = font.value;
        preview();
      });

      body.append(
        h(
          'div',
          { class: 'grid2' },
          h('label', { for: 's-theme' }, 'Theme'),
          theme,
          ...num('uiFontSize', 'UI font size', 'px'),
          ...num('codeFontSize', 'Code font size', 'px'),
          h('label', { for: 's-font' }, 'Code font'),
          font,
          ...num('tabSize', 'Tab size', 'columns'),
          ...num('contextLines', 'Diff context', 'lines around each change'),
        ),
        h(
          'div',
          { class: 'row' },
          check('showTabs', 'Show tabs (→)'),
          check('showSpaces', 'Show spaces (·)'),
          check('showEol', 'Show line endings (CR / LF)'),
        ),
        h('div', { class: 'row' }, check('wrapLines', 'Wrap long lines'), check('ignoreWhitespace', 'Ignore whitespace changes in diffs (git diff -w)')),
        h('div', { class: 'muted' }, 'Preview'),
      );

      const sample = h('div', { class: 'ws-sample diff' });
      body.append(sample);
      footLeft.append(
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => {
              const keep = { sidebarWidth: draft.sidebarWidth, logHeight: draft.logHeight, logVisible: draft.logVisible };
              done(sanitize({ ...DEFAULTS, ...keep }));
            },
          },
          'Reset to defaults',
        ),
      );
      function preview() {
        applySettings(sanitize(draft));
        sample.innerHTML = SAMPLE_LINES.map(
          (l, i) =>
            `<div class="dl ctx"><span class="ln"></span><span class="ln">${i + 1}</span><span class="sg"></span><span class="code">${renderCode(
              l.text,
              { showSpaces: draft.showSpaces, noEol: l.noEol },
            )}</span></div>`,
        ).join('');
      }
      preview();
      onSubmit(() => sanitize(draft));
    },
  }).then((result) => {
    if (!result) applySettings(current); // cancelled: undo the live preview
    return result;
  });
}
