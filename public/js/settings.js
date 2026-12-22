// User settings, stored in localStorage and applied through CSS variables
// and body classes.

import { renderCode } from './render.js';
import { h, openDialog, setTip } from './ui.js';

// v2 stores only the settings that differ from DEFAULTS, so a changed
// default reaches everyone who never picked that setting.
const KEY = 'gitthing.settings.v2';
const OLD_KEY = 'gitthing.settings.v1';

// Each theme is a look (its own stylesheet, css/<look>.css) in light or dark.
// theme-boot.js picks the stylesheet before the page is drawn: keep it in step.
export const THEMES = [
  { id: 'modern-light', label: 'Modern Light' },
  { id: 'modern-dark', label: 'Modern Dark' },
  { id: 'win2k-light', label: 'Win2k Light' },
  { id: 'win2k-dark', label: 'Win2k Dark' },
];

export const DEFAULTS = {
  theme: 'win2k-light', // one of THEMES
  uiFontSize: 13,
  codeFontSize: 13,
  codeFont: '',
  tabSize: 4,
  showTabs: false,
  showSpaces: false,
  showEol: false,
  wrapLines: false,
  inlineChanges: true,
  showHashes: false, // commit hashes in the History list (the commit's details always show it)
  stashTab: true, // the Stash tab (and the Stash… menu items); can be turned off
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
  return sanitize({ ...DEFAULTS, ...readStored() });
}

function readStored() {
  try {
    const v2 = localStorage.getItem(KEY);
    if (v2 !== null) return JSON.parse(v2) || {};
    // Version 1 saved every setting, so its theme was usually just the old
    // default; sanitize() maps it to a current theme.
    return JSON.parse(localStorage.getItem(OLD_KEY) || '{}') || {};
  } catch {
    return {};
  }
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
  if (!THEMES.some((t) => t.id === out.theme)) out.theme = out.theme === 'dark' ? 'win2k-dark' : DEFAULTS.theme;
  return out;
}

export function saveSettings(s) {
  try {
    const changed = {};
    for (const k of Object.keys(DEFAULTS)) if (s[k] !== DEFAULTS[k]) changed[k] = s[k];
    localStorage.setItem(KEY, JSON.stringify(changed));
    localStorage.removeItem(OLD_KEY);
  } catch {
    // storage may be unavailable (private mode); settings stay in memory
  }
}

export function applySettings(s) {
  const root = document.documentElement;
  const [look, mode] = s.theme.split('-');
  root.dataset.look = look;
  root.dataset.theme = mode;
  const link = document.getElementById('theme-css');
  const href = `/css/${look}.css`;
  if (link && link.getAttribute('href') !== href) link.setAttribute('href', href);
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
  b.toggle('show-hashes', s.showHashes);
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
        const [min, max] = LIMITS[key];
        const input = h('input', { type: 'number', id: `s-${key}`, min, max, value: draft[key] });
        input.addEventListener('input', () => {
          const v = Number(input.value);
          if (Number.isFinite(v)) {
            draft[key] = v;
            preview();
          }
        });
        // Up/down buttons after the number; holding one keeps counting.
        const step = (d) => {
          const v = Number(input.value);
          input.value = String(Math.min(max, Math.max(min, (Number.isFinite(v) ? Math.round(v) : draft[key]) + d)));
          input.dispatchEvent(new Event('input'));
        };
        const spinBtn = (d, name) => {
          const b = h('button', { type: 'button', class: `spin-btn spin-${d > 0 ? 'up' : 'down'}`, tabindex: '-1', 'aria-label': `${name} ${label.toLowerCase()}` });
          let timer = null;
          const stop = () => clearTimeout(timer);
          b.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.preventDefault(); // keep the focus in the field
            step(d);
            const repeat = (delay) => (timer = setTimeout(() => (step(d), repeat(60)), delay));
            repeat(400);
          });
          for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
          b.addEventListener('click', (e) => e.detail === 0 && step(d)); // Enter or Space
          setTip(b, () => ({ title: name, desc: `${label}: ${input.value}${help === 'px' ? ' px' : ''}. Hold to keep counting; the arrow keys in the field work too.`, noCmd: true }));
          return b;
        };
        const spin = h('span', { class: 'spin' }, input, h('span', { class: 'spin-btns' }, spinBtn(1, 'Increase'), spinBtn(-1, 'Decrease')));
        return [h('label', { for: `s-${key}` }, label), h('div', { class: 'row' }, spin, help ? h('span', { class: 'muted' }, help) : null)];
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
        ...THEMES.map((t) => h('option', { value: t.id, selected: draft.theme === t.id }, t.label)),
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
        h('div', { class: 'row' }, check('inlineChanges', 'Highlight the changed words in changed lines')),
        h('div', { class: 'row' }, check('showHashes', 'Show commit hashes in History')),
        h('div', { class: 'row' }, check('stashTab', 'Show the Stash tab')),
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
