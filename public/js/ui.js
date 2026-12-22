// Generic UI building blocks: command tooltips, context menus, toasts and
// dialogs. No git knowledge lives here.

import { escapeHtml } from './render.js';

/** Tiny DOM helper: h('div', { class: 'x', onclick }, child1, 'text'). */
const SVG_NS = 'http://www.w3.org/2000/svg';
// Small button icons on a 12 x 12 grid, drawn with 2px strokes so they stay crisp.
const ICONS = {
  plus: ['M6 2v8M2 6h8'],
  minus: ['M2 6h8'],
  check: ['M2 6.5l2.75 2.75L10 3.5'],
  undo: ['M5 1.75 1.75 5 5 8.25', 'M2.25 5H7a3 3 0 0 1 3 3v2.5'],
};

/** An inline SVG icon (decorative: the button carries the accessible name). */
export function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/* ------------------------------------------------------------------ */
/* Command tooltips                                                    */
/* ------------------------------------------------------------------ */

// A tip source returns { title?, lines?: string[], error?: string, note?: string }.
const tipSources = new WeakMap();
let tipEl = null;
let tipTimer = null;
let tipTarget = null;

/**
 * Attach a "which git command runs" tooltip to an element.
 * @param {Element} el
 * @param {() => ({ title?: string, lines?: string[], error?: string, note?: string })} source
 */
export function setTip(el, source) {
  tipSources.set(el, source);
  el.classList.add('has-tip');
}

function tipHtml(tip) {
  let html = '';
  // What the control is and does comes first; the git command, the detail,
  // comes last in a smaller, fainter style.
  if (tip.title) html += `<div class="tip-title">${escapeHtml(tip.title)}</div>`;
  if (tip.desc) html += `<div class="tip-desc">${escapeHtml(tip.desc)}</div>`;
  if (tip.error) html += `<div class="tip-error">${escapeHtml(tip.error)}</div>`;
  if (tip.note) html += `<div class="tip-note">${escapeHtml(tip.note)}</div>`;
  if (tip.lines && tip.lines.length) {
    html += '<div class="tip-cmd">';
    if (tip.cmdLabel) html += `<div class="tip-label">${escapeHtml(tip.cmdLabel)}</div>`;
    html += `<pre>${tip.lines.map((l) => '$ ' + escapeHtml(l)).join('\n')}</pre></div>`;
  } else if (tip.noCmd) {
    html += '<div class="tip-cmd"><div class="tip-label">No git command</div></div>';
  }
  return html;
}

function showTip(target) {
  const source = tipSources.get(target);
  if (!source || !target.isConnected) return;
  const tip = source();
  if (!tip) return;
  if (!tipEl) {
    tipEl = h('div', { class: 'cmdtip', role: 'tooltip' });
    document.body.append(tipEl);
  }
  tipEl.innerHTML = tipHtml(tip);
  tipEl.hidden = false;
  const r = target.getBoundingClientRect();
  const t = tipEl.getBoundingClientRect();
  const inMenu = target.closest('.menu');
  let x;
  let y;
  if (inMenu) {
    const m = inMenu.getBoundingClientRect();
    x = m.right + 6;
    if (x + t.width > innerWidth - 4) x = m.left - t.width - 6;
    y = r.top;
  } else {
    x = r.left;
    y = r.bottom + 6;
    if (y + t.height > innerHeight - 4) y = r.top - t.height - 6;
  }
  x = Math.max(4, Math.min(x, innerWidth - t.width - 4));
  y = Math.max(4, Math.min(y, innerHeight - t.height - 4));
  tipEl.style.left = `${x}px`;
  tipEl.style.top = `${y}px`;
}

export function hideTip() {
  clearTimeout(tipTimer);
  tipTimer = null;
  tipTarget = null;
  if (tipEl) tipEl.hidden = true;
}

function scheduleTip(target, delay) {
  if (target === tipTarget) return;
  hideTip();
  tipTarget = target;
  tipTimer = setTimeout(() => showTip(target), delay);
}

export function refreshTip() {
  if (tipTarget && tipEl && !tipEl.hidden) showTip(tipTarget);
}

document.addEventListener('mouseover', (e) => {
  const target = e.target.closest && e.target.closest('.has-tip');
  if (!target) {
    if (tipTarget) hideTip();
    return;
  }
  scheduleTip(target, target.closest('.menu') ? 150 : 450);
});
document.addEventListener('focusin', (e) => {
  const target = e.target.closest && e.target.closest('.has-tip');
  if (target && target.matches(':focus-visible')) scheduleTip(target, 300);
});
document.addEventListener('focusout', () => hideTip());
document.addEventListener('mousedown', () => hideTip(), true);
document.addEventListener('scroll', () => hideTip(), true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideTip();
});

/* ------------------------------------------------------------------ */
/* Context menus                                                       */
/* ------------------------------------------------------------------ */

let openMenu = null;

export function closeMenu() {
  if (!openMenu) return;
  const m = openMenu;
  openMenu = null;
  if (m.cleanup) m.cleanup();
  m.el.remove();
  hideTip();
  document.removeEventListener('mousedown', m.onDown, true);
  document.removeEventListener('keydown', m.onKey, true);
  window.removeEventListener('blur', closeMenu);
  window.removeEventListener('resize', closeMenu);
  if (m.restoreFocus && document.contains(m.restoreFocus)) m.restoreFocus.focus({ preventScroll: true });
  if (m.onClose) m.onClose();
}

/**
 * Show a menu at a position.
 * Items: { label, run, tip, disabled, checked, toggle, radio, hint, submenu } | '-' | { header }.
 * No item is drawn in red, like in Windows 2000: actions that can't be undone ask first instead.
 * `toggle`: an on/off setting, drawn as a checkbox (checked or empty), not a command.
 * `radio`: one choice of several, drawn with a dot when `checked`.
 * `submenu`: items of a menu that opens to the side (on hover, click or →), or a function
 *   returning them (or a promise of them), called when the submenu first opens.
 *   `emptyText` is shown when it has no items.
 * `filterMore(query)`: more items (or a promise of them) to show below the matches while
 *   a filter is typed, e.g. matches from a list too long to show in full.
 * `keepOpenOn`: an element whose clicks don't close the menu (the menu bar handles those itself).
 * `onClose`: called after the menu closes, however it closes.
 * `focusFirst`: select the first enabled item, as when a menu is opened from the keyboard.
 * @param {{ x: number, y: number, items: Array, filter?: boolean, filterPlaceholder?: string, minWidth?: number,
 *   filterMore?: Function, keepOpenOn?: Element, onClose?: Function, focusFirst?: boolean }} opts
 */
export function showMenu({ x, y, items, filter = false, filterPlaceholder = 'Filter…', filterMore, minWidth, keepOpenOn, onClose, focusFirst = false }) {
  closeMenu();
  const enabled = (b) => b.getAttribute('aria-disabled') !== 'true';

  // A panel is one list of items: the menu itself or its open submenu.
  const panel = () => {
    const p = { el: h('div', { class: 'menu', role: 'menu' }), list: h('div', { class: 'menu-items' }), buttons: [], items: [], active: -1 };
    p.el.append(p.list);
    p.setActive = (i, focus = true) => {
      p.buttons.forEach((b, k) => b.classList.toggle('active', k === i));
      p.active = i;
      if (focus && p.buttons[i]) p.buttons[i].focus({ preventScroll: false });
    };
    p.move = (step) => {
      if (!p.buttons.length) return;
      let i = p.active;
      for (let n = 0; n < p.buttons.length; n++) {
        i = (i + step + p.buttons.length) % p.buttons.length;
        if (enabled(p.buttons[i])) break;
      }
      p.setActive(i);
    };
    p.firstEnabled = () => p.buttons.findIndex(enabled);
    return p;
  };

  const main = panel();
  if (minWidth) main.el.style.minWidth = `${minWidth}px`;
  let filterInput = null;
  if (filter) {
    filterInput = h('input', { type: 'text', placeholder: filterPlaceholder, 'aria-label': filterPlaceholder });
    main.el.prepend(h('div', { class: 'menu-filter' }, filterInput));
  }

  let sub = null; // the open submenu panel; sub.owner is its item in the main panel
  let subTimer = null;
  const closeSub = () => {
    clearTimeout(subTimer);
    if (!sub) return;
    sub.el.remove();
    sub = null;
    hideTip();
  };
  const placeSub = (btn) => {
    const r = btn.getBoundingClientRect();
    const m = main.el.getBoundingClientRect();
    const sr = sub.el.getBoundingClientRect();
    let left = m.right - 3;
    if (left + sr.width > innerWidth - 4) left = Math.max(4, m.left - sr.width + 3);
    sub.el.style.left = `${left}px`;
    sub.el.style.top = `${Math.max(4, Math.min(r.top - 3, innerHeight - sr.height - 4))}px`;
  };
  const openSub = (btn, item, focus) => {
    clearTimeout(subTimer);
    if (!sub || sub.owner !== btn) {
      closeSub();
      const p = (sub = panel());
      p.owner = btn;
      p.el.addEventListener('mouseenter', () => {
        clearTimeout(subTimer);
        main.setActive(main.buttons.indexOf(btn), false);
      });
      document.body.append(p.el);
      const empty = item.emptyText || 'Nothing found';
      if (Array.isArray(item.submenu)) {
        fill(p, item.submenu, '', { empty });
      } else {
        // Loaded on first open; kept while this menu stays open.
        item.loaded ||= Promise.resolve().then(item.submenu);
        fill(p, [], '', { note: 'Loading…' });
        item.loaded.then(
          (list) => {
            if (sub !== p) return;
            fill(p, list, '', { empty });
            placeSub(btn);
            if (focus) p.setActive(p.firstEnabled());
          },
          (err) => sub === p && fill(p, [], '', { note: `Could not load: ${err.message}` }),
        );
      }
      placeSub(btn);
    }
    if (focus) sub.setActive(sub.firstEnabled());
  };

  // note: a line shown after the items (e.g. "Loading…"); empty: shown when nothing matches.
  const fill = (p, list, query = '', { note = null, empty = 'Nothing found' } = {}) => {
    p.list.textContent = '';
    p.buttons.length = 0;
    p.items.length = 0;
    const q = query.trim().toLowerCase();
    let pendingHeader = null;
    let pendingSep = false;
    for (const item of list) {
      if (item === '-') {
        pendingSep = p.list.childElementCount > 0;
        continue;
      }
      if (item.header) {
        pendingHeader = item.header;
        continue;
      }
      if (q && !item.label.toLowerCase().includes(q) && !item.sticky) continue;
      if (pendingSep) p.list.append(h('div', { class: 'menu-sep', role: 'separator' }));
      pendingSep = false;
      if (pendingHeader) p.list.append(h('div', { class: 'menu-header' }, pendingHeader));
      pendingHeader = null;
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'menu-item',
          role: item.toggle ? 'menuitemcheckbox' : item.radio ? 'menuitemradio' : 'menuitem',
          'aria-checked': item.toggle || item.radio ? String(!!item.checked) : null,
          'aria-disabled': item.disabled ? 'true' : null,
          'aria-haspopup': item.submenu ? 'menu' : null,
        },
        h(
          'span',
          { class: 'check-mark' },
          item.toggle ? h('span', { class: 'menu-box' + (item.checked ? ' on' : '') }) : item.checked ? (item.radio ? '•' : '✓') : '',
        ),
        h('span', { class: 'label' }, item.label),
        item.submenu ? h('span', { class: 'sub-arrow' }, '►') : item.hint ? h('span', { class: 'hint' }, item.hint) : null,
      );
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        if (item.disabled) return;
        if (item.submenu) {
          openSub(btn, item, e.detail === 0); // from the keyboard: into the submenu
          return;
        }
        closeMenu();
        item.run && item.run();
      });
      btn.addEventListener('mousemove', () => p.setActive(p.buttons.indexOf(btn), false));
      if (p === main) {
        // Hovering opens a submenu after a moment, and closes it when moving on.
        btn.addEventListener('mouseenter', () => {
          clearTimeout(subTimer);
          if (item.submenu && !item.disabled) {
            if (!sub || sub.owner !== btn) subTimer = setTimeout(() => openSub(btn, item, false), 200);
          } else if (sub) {
            subTimer = setTimeout(closeSub, 300);
          }
        });
      }
      if (item.tip) {
        // A title that only repeats the item's own label says nothing new: leave it out.
        const source = item.tip;
        setTip(btn, () => {
          const tip = source();
          return tip && tip.title === item.label ? { ...tip, title: null } : tip;
        });
      }
      if (item.sticky) btn.dataset.sticky = '1';
      p.buttons.push(btn);
      p.items.push(item);
      p.list.append(btn);
    }
    if (note) p.list.append(h('div', { class: 'menu-header' }, note));
    else if (!p.buttons.length) p.list.append(h('div', { class: 'menu-header' }, empty));
  };

  fill(main, items);
  let filterRun = 0;
  if (filterInput) filterInput.addEventListener('input', () => {
    closeSub();
    const query = filterInput.value;
    const run = ++filterRun;
    const more = filterMore && query.trim() ? filterMore(query.trim()) : null;
    const show = (extra, note) => {
      if (run !== filterRun || !main.el.isConnected) return;
      fill(main, extra && extra.length ? [...items, '-', ...extra] : items, query, { note });
      main.setActive(-1, false);
    };
    if (more && typeof more.then === 'function') {
      show(null, 'Searching…');
      more.then((extra) => show(extra), (err) => show(null, `Could not search: ${err.message}`));
    } else {
      show(more);
    }
  });

  const el = main.el;
  document.body.append(el);
  const r = el.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, innerWidth - r.width - 4));
  const top = y + r.height > innerHeight - 4 ? Math.max(4, innerHeight - r.height - 4) : y;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;

  const onDown = (e) => {
    const t = e.target;
    if (!el.contains(t) && !(sub && sub.el.contains(t)) && !(keepOpenOn && keepOpenOn.contains(t))) closeMenu();
  };
  const onKey = (e) => {
    const inSub = !!sub && sub.active >= 0;
    if (e.key === 'Escape' || (e.key === 'ArrowLeft' && inSub)) {
      e.preventDefault();
      e.stopPropagation();
      if (sub) {
        // Close only the submenu and go back to its item.
        const owner = sub.owner;
        closeSub();
        main.setActive(main.buttons.indexOf(owner));
      } else {
        closeMenu();
      }
    } else if (e.key === 'ArrowRight' && !inSub && document.activeElement !== filterInput) {
      const item = main.items[main.active];
      if (item && item.submenu && !item.disabled) {
        e.preventDefault();
        e.stopPropagation(); // not on to the menu bar
        openSub(main.buttons[main.active], item, true);
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      (inSub ? sub : main).move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' && document.activeElement === filterInput) {
      e.preventDefault();
      // With a filter typed, Enter picks the first match, not a pinned item.
      const ok = main.buttons.filter(enabled);
      const first = (filterInput.value.trim() && ok.find((b) => !b.dataset.sticky)) || ok[0];
      if (first) first.click();
    }
  };
  openMenu = { el, onDown, onKey, onClose, cleanup: closeSub, restoreFocus: document.activeElement };
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  if (filterInput) filterInput.focus();
  else if (focusFirst) main.setActive(main.firstEnabled());
  else el.focus?.();
  return el;
}

/** Show a menu below an element (for toolbar drop-downs). */
export function showMenuBelow(anchor, opts) {
  const r = anchor.getBoundingClientRect();
  return showMenu({ ...opts, x: r.left, y: r.bottom + 4, minWidth: Math.max(r.width, opts.minWidth || 0) });
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

/**
 * @param {string} message
 * @param {{ type?: 'ok'|'error', timeout?: number, actionLabel?: string, action?: Function }} [opts]
 */
export function toast(message, { type = 'ok', timeout, actionLabel, action } = {}) {
  const box = document.getElementById('toasts');
  const close = () => (el.remove(), hideTip());
  const closeBtn = h('button', { class: 'close', type: 'button', 'aria-label': 'Dismiss', onclick: close }, '✕');
  setTip(closeBtn, () => ({ title: 'Dismiss', desc: 'Closes this message.', noCmd: true }));
  const el = h(
    'div',
    { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' },
    h(
      'div',
      { class: 'msg' },
      message,
      actionLabel
        ? h('div', {}, h('button', { class: 'link', type: 'button', onclick: () => (close(), action()) }, actionLabel))
        : null,
    ),
    closeBtn,
  );
  box.append(el);
  const ms = timeout ?? (type === 'error' ? 0 : 3500);
  if (ms) setTimeout(close, ms);
  while (box.childElementCount > 5) box.firstElementChild.remove();
  return close;
}

/* ------------------------------------------------------------------ */
/* Dialogs                                                             */
/* ------------------------------------------------------------------ */

/**
 * Open a modal dialog. `build(parts)` fills it; resolve with `done(value)`.
 * @returns {Promise<any>} value passed to done(), or null when cancelled.
 */
export function openDialog({ title, build, okLabel = 'OK', danger = false, cancelLabel = 'Cancel', wide = false }) {
  return new Promise((resolve) => {
    closeMenu();
    hideTip();
    const dlg = h('dialog');
    if (wide) dlg.style.width = 'min(56em, 94vw)';
    const body = h('div', { class: 'dlg-body' });
    const ok = h('button', { type: 'submit', class: `btn ${danger ? 'danger' : 'primary'}` }, okLabel);
    const cancel = h('button', { type: 'button', class: 'btn' }, cancelLabel);
    const footLeft = h('div', { class: 'left' });
    const form = h(
      'form',
      { class: 'dlg', method: 'dialog' },
      h('div', { class: 'dlg-head' }, title),
      body,
      h('div', { class: 'dlg-foot' }, footLeft, cancel, okLabel ? ok : null),
    );
    dlg.append(form);
    document.body.append(dlg);

    let submitHandler = null;
    let finished = false;
    // Resolve right away instead of waiting for the dialog's "close" event:
    // browsers queue that event and may deliver it late (e.g. in a
    // background tab), which would delay the action the user confirmed.
    const finish = (value) => {
      if (finished) return;
      finished = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      hideTip();
      resolve(value);
    };
    const done = (value) => finish(value);
    cancel.addEventListener('click', () => finish(null));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitHandler) {
        const v = await submitHandler();
        if (v !== undefined) done(v);
      } else {
        done(true);
      }
    });
    // Escape key or other ways of closing count as cancel.
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(null);
    });
    dlg.addEventListener('close', () => finish(null));

    build({
      body,
      ok,
      footLeft,
      done,
      onSubmit: (fn) => (submitHandler = fn),
    });
    dlg.showModal();
    const first = body.querySelector('input:not([type=checkbox]), textarea, select');
    if (first) {
      first.focus();
      if (first.select) first.select();
    }
  });
}

/** Ask for confirmation, optionally listing the commands that will run. */
export function confirmDialog({ title, message, commands, okLabel = 'OK', danger = false }) {
  return openDialog({
    title,
    okLabel,
    danger,
    build({ body }) {
      if (message) body.append(h('div', { class: 'dlg-message' }, message));
      if (commands && commands.length) {
        body.append(h('div', { class: 'muted' }, 'This runs:'));
        body.append(h('pre', { class: 'cmd-preview' }, commands.map((c) => '$ ' + c).join('\n')));
      }
    },
  }).then((v) => v === true);
}

/**
 * Prompt for one or more text fields.
 * @param {{ title: string, fields: Array<{ name: string, label: string, value?: string, placeholder?: string, help?: string, type?: string }>, okLabel?: string, preview?: (values: object) => { lines?: string[], error?: string } }} opts
 * @returns {Promise<object|null>}
 */
export function promptDialog({ title, fields, okLabel = 'OK', preview }) {
  return openDialog({
    title,
    okLabel,
    build({ body, onSubmit, ok }) {
      const inputs = {};
      for (const f of fields) {
        const id = `f-${f.name}-${Math.random().toString(36).slice(2, 8)}`;
        let input;
        if (f.type === 'checkbox') {
          input = h('input', { type: 'checkbox', id, checked: !!f.value });
          body.append(h('label', { class: 'check', for: id }, input, f.label));
        } else {
          input = h('input', {
            type: 'text',
            id,
            value: f.value || '',
            placeholder: f.placeholder || '',
            spellcheck: 'false',
            autocomplete: 'off',
          });
          body.append(
            h('div', { class: 'field' }, h('label', { for: id }, f.label), input, f.help ? h('div', { class: 'help' }, f.help) : null),
          );
        }
        inputs[f.name] = input;
      }
      const values = () =>
        Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value]));
      if (preview) {
        const pre = h('pre', { class: 'cmd-preview' });
        const err = h('div', { class: 'error-text' });
        body.append(h('div', { class: 'muted' }, 'This runs:'), pre, err);
        const update = () => {
          const p = preview(values());
          pre.textContent = (p.lines || []).map((l) => '$ ' + l).join('\n') || '—';
          err.textContent = p.error || '';
          ok.toggleAttribute('disabled', !!p.error);
        };
        for (const el of Object.values(inputs)) {
          el.addEventListener('input', update);
          el.addEventListener('change', update);
        }
        update();
      }
      onSubmit(() => values());
    },
  });
}

/** Copy text to the clipboard (with a fallback for non-secure contexts). */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;left:-9999px;top:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** Make a splitter element resize something; calls onResize(px) while dragging. */
export function makeSplitter(splitter, { axis, get, set, min, max, onEnd }) {
  splitter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const start = axis === 'x' ? e.clientX : e.clientY;
    const startSize = get();
    splitter.classList.add('dragging');
    const move = (ev) => {
      const pos = axis === 'x' ? ev.clientX : ev.clientY;
      const delta = axis === 'x' ? pos - start : start - pos;
      set(Math.max(min, Math.min(max(), startSize + delta)));
    };
    const up = () => {
      splitter.classList.remove('dragging');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      onEnd && onEnd();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}
