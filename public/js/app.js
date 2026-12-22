// GitThing web UI: wires the server API to the page.

import { ACTIONS, previewAction } from '/shared/actions.js';
import { formatCommand } from '/shared/format.js';
import { openCommand, runsAsProgram } from '/shared/open.js';
import { QUERIES } from '/shared/queries.js';
import { remoteWebUrl } from '/shared/remoteweb.js';
import { RESTART_MESSAGE, api, onBusyChange } from './api.js';
import { fileDisplayPath, renderDiffHtml } from './diffview.js';
import { createLogPanel } from './logpanel.js';
import { relativeTime, splitPath } from './render.js';
import { applySettings, loadSettings, saveSettings, settingsDialog } from './settings.js';
import {
  closeMenu,
  confirmDialog,
  copyText,
  h,
  hideTip,
  icon,
  makeSplitter,
  openDialog,
  promptDialog,
  refreshTip,
  setTip,
  showMenu,
  showMenuBelow,
  toast,
} from './ui.js';

const $ = (id) => document.getElementById(id);

let settings = loadSettings();
applySettings(settings);

const state = {
  info: null,
  repo: null, // repository root
  data: null, // result of /api/state
  tab: 'changes',
  selection: { section: null, paths: new Set(), anchor: null },
  view: null, // { kind: 'file', section, file } | { kind: 'commit', hash } | { kind: 'stash', oid, ref }
  viewResult: null, // last loaded diff/commit
  viewToken: 0,
  showAllLines: false,
  history: { commits: [], hasMore: false, loading: false, all: false, key: null },
  stash: { list: [], loaded: false },
  graph: null, // last /api/graph answer while the History tab shows the graph
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const git = (args) => formatCommand(['git', ...args]);

function ctx() {
  const d = state.data;
  if (!d || !d.isRepo) return {};
  return {
    unborn: d.branch.unborn,
    detached: d.branch.detached,
    branch: d.branch.head,
    upstream: d.branch.upstream,
    remotes: d.remotes.map((r) => r.name),
  };
}

/** Placeholders like <name> read better without quotes in tooltips. */
const unquotePlaceholders = (line) => line.replace(/(["'])(<[^"'<>]+>)\1/g, '$2');

/**
 * Tooltip source for an action from shared/actions.js.
 * `params` may be a function so the preview follows live input.
 */
function actionTip(name, params, { title, desc, note } = {}) {
  return () => {
    const p = previewAction(name, typeof params === 'function' ? params() : params || {}, ctx());
    if (!p.ok) return { title: title || ACTIONS[name].label, desc, error: p.error };
    return {
      // Menu items already show their name, so only toolbar/row buttons pass desc.
      title: title || (desc ? ACTIONS[name].label : undefined),
      desc,
      note: note || (ACTIONS[name].destructive ? 'Asks for confirmation first. This cannot be undone.' : undefined),
      cmdLabel: 'Runs:',
      lines: p.lines.map(unquotePlaceholders),
    };
  };
}

/**
 * Tooltip source for read-only commands. The second argument is either a
 * note string or { title, desc, note } to name and describe the control.
 */
function readTip(argsList, opts) {
  const { title, desc, note } = typeof opts === 'string' ? { note: opts } : opts || {};
  return () => {
    return { title, desc, note, cmdLabel: 'Runs (read-only):', lines: argsList.map(git) };
  };
}

/** Tooltip for a menu item that runs no git command. */
const noGitTip = (desc) => () => ({ desc, noCmd: true });

/** Tooltip for a control that runs no git command: its name and what it does. */
const infoTip = (title, desc, note) => () => ({ title, desc, note, noCmd: true });

function showError(err) {
  const message = err && err.message ? err.message : String(err);
  toast(message, { type: 'error', actionLabel: 'Show command log', action: () => setLogVisible(true) });
}

function basename(p) {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

/* ------------------------------------------------------------------ */
/* recent repositories & drafts                                        */
/* ------------------------------------------------------------------ */

const RECENT_KEY = 'gitthing.recent.v1';

function getRecent() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function addRecent(path) {
  const list = [path, ...getRecent().filter((p) => p !== path)].slice(0, 12);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function removeRecent(path) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(getRecent().filter((p) => p !== path)));
  } catch {
    /* ignore */
  }
}

const draftKey = () => `gitthing.draft.${state.repo}`;
function saveDraft() {
  if (!state.repo) return;
  try {
    const v = $('commit-msg').value;
    if (v) sessionStorage.setItem(draftKey(), v);
    else sessionStorage.removeItem(draftKey());
  } catch {
    /* ignore */
  }
}
function loadDraft() {
  try {
    return sessionStorage.getItem(draftKey()) || '';
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* running actions                                                     */
/* ------------------------------------------------------------------ */

/**
 * Run an action from shared/actions.js and refresh afterwards.
 * @returns {Promise<object|null>} server result, or null when cancelled/failed
 */
async function runAction(name, params = {}, opts = {}) {
  hideTip();
  const preview = previewAction(name, params, ctx());
  if (!preview.ok) {
    toast(preview.error, { type: 'error', timeout: 7000 });
    return null;
  }
  if (ACTIONS[name].destructive && opts.confirm !== false) {
    const ok = await confirmDialog({
      title: opts.confirmTitle || ACTIONS[name].label,
      message: opts.confirmMessage,
      commands: preview.lines,
      okLabel: opts.confirmLabel || ACTIONS[name].label,
      danger: true,
    });
    if (!ok) return null;
  }
  let result = null;
  try {
    result = await api.action(state.repo, name, params);
    if (opts.success) toast(opts.success);
  } catch (err) {
    // onError may handle the failure itself (return true) instead of a toast.
    if (!(opts.onError && opts.onError(err))) showError(err);
    result = null;
  }
  // Any write can move refs (push, fetch, commit…): reload history next time.
  state.history.key = null;
  if (opts.refresh !== false && state.repo) await refresh();
  return result;
}

/* ------------------------------------------------------------------ */
/* opening repositories                                                */
/* ------------------------------------------------------------------ */

async function openRepo(path, { silent = false } = {}) {
  let data;
  try {
    data = await api.state(path);
  } catch (err) {
    if (!silent) showError(err);
    else if (err.status === 404) removeRecent(path);
    return false;
  }
  if (!data.isRepo) {
    if (silent) return false;
    const init = await confirmDialog({
      title: 'Not a git repository',
      message: `${data.path}\n\nis not inside a git repository. Initialize a new repository there?`,
      commands: previewAction('init', { path: data.path }).lines,
      okLabel: 'Initialize repository',
    });
    if (init) return initRepo(data.path);
    return false;
  }
  if (state.repo && state.repo !== data.root) saveDraft();
  state.repo = data.root;
  state.data = data;
  state.selection = { section: null, paths: new Set(), anchor: null };
  state.view = null;
  state.viewResult = null;
  state.history = { commits: [], hasMore: false, loading: false, all: $('history-all').checked, key: null };
  state.stash = { list: [], loaded: false };
  renderStashes();
  addRecent(data.root);
  history.replaceState(null, '', `#repo=${encodeURIComponent(data.root)}`);
  document.title = `${basename(data.root)} – GitThing`;
  $('commit-msg').value = loadDraft();
  $('amend-check').checked = false;
  showLayout(true);
  renderAll();
  renderContent();
  if (state.tab === 'history') loadHistory(true);
  if (settings.stashTab) loadStashes();
  return true;
}

function closeRepo() {
  saveDraft();
  state.repo = null;
  state.data = null;
  state.view = null;
  history.replaceState(null, '', location.pathname);
  document.title = 'GitThing';
  showLayout(false);
  renderHeader();
  renderWelcome();
}

async function initRepo(path, initialBranch) {
  const res = await runAction('init', { path, initialBranch: initialBranch || undefined }, { refresh: false });
  if (!res) return false;
  toast(`Initialized a new repository in ${res.root}`);
  return openRepo(res.root);
}

async function refresh() {
  if (!state.repo) return;
  let data;
  try {
    data = await api.state(state.repo);
  } catch (err) {
    showError(err);
    return;
  }
  if (!data.isRepo) {
    toast(`${state.repo} is no longer a git repository.`, { type: 'error' });
    closeRepo();
    return;
  }
  state.data = data;
  renderAll();
  revalidateView();
  if (state.tab === 'history' && historyKey() !== state.history.key) loadHistory(true);
  if (settings.stashTab) loadStashes();
}

let lastFocusRefresh = 0;
function refreshOnFocus() {
  if (!state.repo || document.querySelector('dialog[open]')) return;
  const now = Date.now();
  if (now - lastFocusRefresh < 1500) return;
  lastFocusRefresh = now;
  refresh();
}

/* ------------------------------------------------------------------ */
/* rendering: layout & header                                          */
/* ------------------------------------------------------------------ */

function showLayout(hasRepo) {
  $('welcome').hidden = hasRepo;
  $('sidebar').hidden = !hasRepo;
  $('sidebar-splitter').hidden = !hasRepo;
  $('content').hidden = !hasRepo;
  $('branch-area').hidden = !hasRepo;
  $('remote-actions').hidden = !hasRepo;
  renderMenubar();
  renderStatusBar();
}

/** Window title bar and status bar: repository, branch, sync state, change count, git version. */
function renderStatusBar() {
  const d = state.repo && state.data && state.data.isRepo ? state.data : null;
  const b = d && d.branch;
  let branch = '';
  if (b) branch = b.detached ? `detached at ${b.oid ? b.oid.slice(0, 7) : '?'}` : b.head;
  $('window-title').replaceChildren(
    'GitThing',
    ...(d ? [' ', h('span', { class: 'title-field' }, `repository: ${basename(state.repo)}`), ' ', h('span', { class: 'title-field' }, `branch: ${branch}`)] : []),
  );

  const sbBranch = $('sb-branch');
  sbBranch.hidden = !b;
  if (b) {
    let sync = '';
    if (b.upstream) sync = `  ↑${b.ahead} ↓${b.behind}`;
    else if (!b.detached && !b.unborn) sync = '  (not published)';
    sbBranch.textContent = branch + sync;
  }
  const sbGit = $('sb-git');
  const version = state.info && state.info.gitVersion;
  sbGit.hidden = !version;
  if (version) sbGit.textContent = String(version).replace(/^git version\s*/, 'git ');
}

function renderAll() {
  renderHeader();
  renderFiles();
  renderCommitBox();
}

function renderWelcome() {
  const box = $('welcome-recent');
  box.textContent = '';
  const recent = getRecent();
  if (!recent.length) return;
  const list = h('div', { class: 'list' });
  box.append(h('h2', {}, 'Recent repositories:'), list);
  for (const p of recent) {
    const btn = h(
      'button',
      { type: 'button', class: 'recent-item', onclick: () => openRepo(p) },
      h('span', { class: 'name' }, basename(p)),
      h('span', { class: 'path' }, p),
    );
    setTip(btn, readTip([QUERIES.resolve(), QUERIES.status(), QUERIES.remotes()], p));
    list.append(btn);
  }
}

function setDisabled(el, disabled) {
  el.setAttribute('aria-disabled', disabled ? 'true' : 'false');
}

function renderHeader() {
  const repoLabel = $('repo-btn').querySelector('.label');
  repoLabel.textContent = state.repo ? basename(state.repo) : 'Open repository…';
  renderMenubar();
  renderStatusBar();

  const d = state.data;
  if (!d || !d.isRepo) {
    $('op-banner').hidden = true;
    return;
  }
  const b = d.branch;
  let label;
  if (b.detached) label = `(detached at ${b.oid ? b.oid.slice(0, 7) : '?'})`;
  else if (b.unborn) label = `${b.head} (no commits yet)`;
  else label = b.head;
  $('branch-btn').querySelector('.label').textContent = label;

  const sync = $('sync-info');
  if (b.upstream) sync.textContent = `↑${b.ahead} ↓${b.behind}`;
  else if (!b.detached && !b.unborn) sync.textContent = 'not published';
  else sync.textContent = '';

  for (const [id, action] of [
    ['fetch-btn', 'fetch'],
    ['pull-btn', 'pull'],
    ['push-btn', 'push'],
  ]) {
    setDisabled($(id), !previewAction(action, {}, ctx()).ok);
  }

  const total = new Set([...d.files.staged, ...d.files.unstaged, ...d.files.conflicts].map((f) => f.path)).size;
  $('changes-count').textContent = total ? String(total) : '';

  const banner = $('op-banner');
  const ops = {
    merge: 'A merge is in progress. Resolve the conflicts, stage the files, then commit to finish the merge.',
    rebase: 'A rebase is in progress. Finish or abort it in a terminal (git rebase --continue / --abort).',
    'cherry-pick': 'A cherry-pick is in progress. Resolve the conflicts, stage the files, then commit.',
    revert: 'A revert is in progress. Resolve the conflicts, stage the files, then commit.',
  };
  banner.hidden = !d.operation;
  banner.textContent = d.operation ? ops[d.operation] || `Operation in progress: ${d.operation}` : '';
}

/* ------------------------------------------------------------------ */
/* rendering: file lists                                               */
/* ------------------------------------------------------------------ */

function sectionEl(section) {
  return document.querySelector(`.file-section[data-section="${section}"]`);
}

function filesOf(section) {
  return (state.data && state.data.files[section]) || [];
}

function findFile(section, path) {
  return filesOf(section).find((f) => f.path === path) || null;
}

function statusClass(f) {
  return f.untracked ? 'st-untracked' : `st-${f.status}`;
}

const STATUS_NAMES = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  U: 'Conflict',
  '?': 'Untracked',
};

function renderFiles() {
  for (const section of ['conflicts', 'staged', 'unstaged']) {
    const el = sectionEl(section);
    const files = filesOf(section);
    if (section === 'conflicts') el.hidden = files.length === 0;
    el.querySelector('.count').textContent = files.length ? `(${files.length})` : '';
    const list = el.querySelector('.file-list');
    list.textContent = '';
    for (const f of files) list.append(fileItem(section, f));
    renderSectionActions(section, el.querySelector('.section-actions'), files);
  }
  // Drop selected paths that no longer exist.
  const sel = state.selection;
  if (sel.section) {
    for (const p of [...sel.paths]) if (!findFile(sel.section, p)) sel.paths.delete(p);
  }
  markSelection();
}

function fileItem(section, f) {
  const { dir, name } = splitPath(f.path);
  const li = h(
    'li',
    { class: 'file', dataset: { path: f.path, section } },
    h('span', { class: `st ${statusClass(f)}`, title: STATUS_NAMES[f.untracked ? '?' : f.status] || f.status }, f.untracked ? '?' : f.status),
    h('span', { class: 'name' }, name),
    h('span', { class: 'dir' }, [dir, f.origPath ? `← ${f.origPath}` : ''].filter(Boolean).join('  ')),
    h('span', { class: 'row-actions' }, ...rowButtons(section, f)),
  );
  return li;
}

function rowButtons(section, f) {
  const btn = (label, aria, tip, run) => {
    const b = h('button', { type: 'button', class: 'row-btn', 'aria-label': aria }, label);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      run();
    });
    b.addEventListener('dblclick', (e) => e.stopPropagation());
    setTip(b, tip);
    return b;
  };
  if (section === 'staged') {
    const p = unstageParams([f]);
    return [btn(icon('minus'), 'Unstage', actionTip('unstage', p, { title: 'Unstage', desc: 'Moves this file back to the unstaged changes. Your edits stay in the file.' }), () => runAction('unstage', p))];
  }
  if (section === 'conflicts') {
    const p = { paths: [f.path] };
    return [btn(icon('check'), 'Mark resolved', actionTip('stage', p, { title: 'Mark as resolved', desc: 'Stages the file to record that its conflict is resolved.' }), () => runAction('stage', p))];
  }
  const d = discardParams([f]);
  const s = { paths: [f.path] };
  return [
    btn(icon('undo'), 'Discard changes', actionTip('discard', d, {
      title: 'Discard changes',
      desc: f.untracked
        ? 'Deletes this new (untracked) file.'
        : 'Throws away the unstaged changes in this file and restores the staged or last committed version.',
    }), () => discard([f])),
    btn(icon('plus'), 'Stage', actionTip('stage', s, { title: 'Stage', desc: "Adds this file's changes to the next commit." }), () => runAction('stage', s)),
  ];
}

function renderSectionActions(section, box, files) {
  box.textContent = '';
  if (!files.length) return;
  const btn = (label, aria, tip, run) => {
    const b = h('button', { type: 'button', class: 'row-btn', 'aria-label': aria }, label);
    b.addEventListener('click', run);
    setTip(b, tip);
    box.append(b);
  };
  if (section === 'staged') {
    btn(icon('minus'), 'Unstage all', actionTip('unstageAll', {}, { title: 'Unstage all', desc: 'Moves every staged file back to the unstaged changes. Your edits stay in the files.' }), () => runAction('unstageAll'));
  } else if (section === 'unstaged') {
    btn(icon('undo'), 'Discard all', actionTip('discard', discardParams(files), {
      title: 'Discard all changes',
      desc: 'Throws away every unstaged change and deletes new (untracked) files.',
    }), () => discard(files));
    btn(icon('plus'), 'Stage all', actionTip('stageAll', {}, { title: 'Stage all', desc: 'Adds all changes, including new and deleted files, to the next commit.' }), () => runAction('stageAll'));
  }
}

function unstageParams(files) {
  const paths = [];
  for (const f of files) {
    paths.push(f.path);
    if (f.origPath) paths.push(f.origPath); // unstage both halves of a rename
  }
  return { paths };
}

function discardParams(files) {
  return {
    paths: files.filter((f) => !f.untracked).map((f) => f.path),
    untracked: files.filter((f) => f.untracked).map((f) => f.path),
  };
}

function discard(files) {
  const untracked = files.filter((f) => f.untracked).length;
  const what = files.length === 1 ? `"${files[0].path}"` : `${files.length} files`;
  let message = `Discard all unstaged changes to ${what}?`;
  if (untracked) message += `\n\n${untracked} untracked file${untracked > 1 ? 's' : ''} will be deleted.`;
  message += '\n\nThis cannot be undone.';
  return runAction('discard', discardParams(files), {
    confirmTitle: 'Discard changes',
    confirmMessage: message,
    confirmLabel: 'Discard',
  });
}

function markSelection() {
  const sel = state.selection;
  const cur = state.view && state.view.kind === 'file' ? state.view : null;
  for (const li of document.querySelectorAll('.file')) {
    const { path, section } = li.dataset;
    li.classList.toggle('selected', section === sel.section && sel.paths.has(path));
    li.classList.toggle('current', !!cur && cur.section === section && cur.file.path === path);
  }
}

function selectedFiles() {
  const sel = state.selection;
  return filesOf(sel.section).filter((f) => sel.paths.has(f.path));
}

function handleFileClick(e) {
  const li = e.target.closest('.file');
  if (!li) return;
  const { path, section } = li.dataset;
  const sel = state.selection;
  const files = filesOf(section);
  if ((e.ctrlKey || e.metaKey) && sel.section === section) {
    if (sel.paths.has(path)) sel.paths.delete(path);
    else sel.paths.add(path);
    sel.anchor = path;
  } else if (e.shiftKey && sel.section === section && sel.anchor) {
    const a = files.findIndex((f) => f.path === sel.anchor);
    const b = files.findIndex((f) => f.path === path);
    sel.paths = new Set(files.slice(Math.min(a, b), Math.max(a, b) + 1).map((f) => f.path));
  } else {
    state.selection = { section, paths: new Set([path]), anchor: path };
  }
  const f = findFile(section, path);
  if (f && state.selection.paths.has(path)) showFile(section, f);
  else markSelection();
}

function handleFileDblClick(e) {
  const li = e.target.closest('.file');
  if (!li) return;
  toggleStage(li.dataset.section, [findFile(li.dataset.section, li.dataset.path)].filter(Boolean));
}

function toggleStage(section, files) {
  if (!files.length) return;
  if (section === 'staged') return runAction('unstage', unstageParams(files));
  return runAction('stage', { paths: files.map((f) => f.path) });
}

function handleFileContextMenu(e) {
  const li = e.target.closest('.file');
  if (!li) return;
  e.preventDefault();
  const { path, section } = li.dataset;
  const sel = state.selection;
  if (sel.section !== section || !sel.paths.has(path)) {
    state.selection = { section, paths: new Set([path]), anchor: path };
    const f = findFile(section, path);
    if (f) showFile(section, f);
  }
  showFileMenu(section, selectedFiles(), e.clientX, e.clientY);
}

function showFileMenu(section, files, x, y) {
  if (!files.length) return;
  const n = files.length;
  const many = n > 1 ? ` (${n} files)` : '';
  const items = [];
  if (section === 'unstaged') {
    const s = { paths: files.map((f) => f.path) };
    items.push({ label: `Stage${many}`, tip: actionTip('stage', s), run: () => runAction('stage', s) });
    items.push({
      label: `Discard changes${many}…`,
      tip: actionTip('discard', discardParams(files)),
      run: () => discard(files),
    });
  } else if (section === 'staged') {
    const p = unstageParams(files);
    items.push({ label: `Unstage${many}`, tip: actionTip('unstage', p), run: () => runAction('unstage', p) });
  } else {
    const s = { paths: files.map((f) => f.path) };
    items.push({ label: `Mark as resolved (stage)${many}`, tip: actionTip('stage', s), run: () => runAction('stage', s) });
  }
  if (settings.stashTab && section !== 'conflicts') items.push(stashFilesItem(section, files, many));
  if (n === 1) {
    const f = files[0];
    items.push('-');
    items.push({
      label: section === 'conflicts' ? 'Show file' : 'Show diff',
      tip: diffTip(section, f),
      run: () => showFile(section, f),
    });
    items.push(openItem(f));
  }
  items.push('-');
  const rel = files.map((f) => f.path).join('\n');
  const abs = files.map((f) => joinPath(state.repo, f.path)).join('\n');
  items.push({
    label: n > 1 ? 'Copy paths' : 'Copy path',
    tip: noGitTip('Copies the repository-relative path to the clipboard.'),
    run: async () => (await copyText(rel)) && toast('Copied.'),
  });
  items.push({
    label: n > 1 ? 'Copy full paths' : 'Copy full path',
    tip: noGitTip('Copies the absolute path to the clipboard.'),
    run: async () => (await copyText(abs)) && toast('Copied.'),
  });
  showMenu({ x, y, items });
}

/**
 * "Open remote": the remote's web page (GitHub, GitLab, …) in a new browser tab.
 * Opens origin; with several remotes and no origin, a submenu lists them.
 */
function openRemoteItem() {
  const remotes = (state.data && state.data.remotes) || [];
  const web = (r) => remoteWebUrl(r.fetchUrl || r.pushUrl);
  const open = (url) => window.open(url, '_blank', 'noopener');
  const tip = (r, url) =>
    infoTip(
      'Open remote',
      url
        ? `Opens the web page of "${r.name}" in a new browser tab: ${url}`
        : `"${r.name}" is not a website (${r.fetchUrl || r.pushUrl}), so there is no page to open.`,
    );
  if (!remotes.length) {
    return { label: 'Open remote', disabled: true, tip: infoTip('Open remote', 'This repository has no remote yet, so there is no web page to open.') };
  }
  const main = remotes.find((r) => r.name === 'origin') || (remotes.length === 1 ? remotes[0] : null);
  if (main) {
    const url = web(main);
    return { label: 'Open remote', disabled: !url, tip: tip(main, url), run: () => open(url) };
  }
  return {
    label: 'Open remote',
    submenu: remotes.map((r) => {
      const url = web(r);
      return { label: r.name, hint: url ? url.replace(/^https?:\/\//, '') : 'not a website', disabled: !url, tip: tip(r, url), run: () => open(url) };
    }),
  };
}

/** "Open": the file in the app the system uses for its type. */
function openItem(f) {
  const deleted = f.status === 'D';
  const abs = joinPath(state.repo, f.path);
  const cmd = () => openCommand((state.info && state.info.platform) || 'linux', abs).display;
  const program = runsAsProgram(f.path);
  return {
    label: 'Open',
    disabled: deleted,
    tip: () => ({
      title: 'Open',
      desc: deleted
        ? 'The file is deleted, so there is nothing to open.'
        : 'Opens the file in the app your system uses for this file type.',
      note: program && !deleted ? 'This file is a program or script: opening it runs it, so GitThing asks first.' : null,
      cmdLabel: 'Runs (not a git command):',
      lines: [cmd()],
    }),
    run: async () => {
      if (program) {
        const ok = await confirmDialog({
          title: 'Run this file?',
          message: `"${f.path}" is a program or script. Opening it runs it on your computer.`,
          commands: [cmd()],
          okLabel: 'Run it',
          danger: true,
        });
        if (!ok) return;
      }
      try {
        await api.open(state.repo, f.path);
      } catch (err) {
        showError(err);
      }
    },
  };
}

function showSectionMenu(section, x, y) {
  const files = filesOf(section);
  const items = [];
  if (section === 'unstaged') {
    items.push({ label: 'Stage all', tip: actionTip('stageAll'), run: () => runAction('stageAll'), disabled: !files.length });
    items.push({
      label: 'Discard all…',
      disabled: !files.length,
      tip: files.length ? actionTip('discard', discardParams(files)) : noGitTip('Nothing to discard.'),
      run: () => discard(files),
    });
    if (settings.stashTab) items.push(stashAllItem());
  } else if (section === 'staged') {
    items.push({ label: 'Unstage all', tip: actionTip('unstageAll'), run: () => runAction('unstageAll'), disabled: !files.length });
    if (settings.stashTab) items.push(stashAllItem());
  } else {
    const s = { paths: files.map((f) => f.path) };
    items.push({ label: 'Mark all as resolved', tip: actionTip('stage', s), run: () => runAction('stage', s), disabled: !files.length });
  }
  items.push('-');
  items.push({ label: 'Refresh', tip: readTip([QUERIES.status(), QUERIES.remotes()]), run: refresh });
  showMenu({ x, y, items });
}

function joinPath(root, rel) {
  const sep = (state.info && state.info.pathSep) || '/';
  return root.replace(/[\\/]+$/, '') + sep + (sep === '\\' ? rel.replace(/\//g, '\\') : rel);
}

function diffMode(section, f) {
  if (section === 'staged') return 'staged';
  if (section === 'conflicts') return 'conflict';
  return f.untracked ? 'untracked' : 'unstaged';
}

function diffTip(section, f) {
  const mode = diffMode(section, f);
  if (mode === 'conflict') return noGitTip('Shows the working tree file with its conflict markers.');
  return () => {
    const { args } = QUERIES.diff({
      mode,
      path: f.path,
      origPath: mode === 'staged' ? f.origPath || undefined : undefined,
      context: settings.contextLines,
      ignoreWhitespace: settings.ignoreWhitespace,
    });
    return { cmdLabel: 'Runs (read-only):', lines: [git(args)] };
  };
}

function handleListKeys(e) {
  const list = e.currentTarget;
  const section = list.closest('.file-section').dataset.section;
  const files = filesOf(section);
  if (!files.length) return;
  const cur = state.view && state.view.kind === 'file' && state.view.section === section ? state.view.file.path : null;
  let idx = files.findIndex((f) => f.path === cur);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    idx = idx < 0 ? 0 : Math.max(0, Math.min(files.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)));
    const f = files[idx];
    state.selection = { section, paths: new Set([f.path]), anchor: f.path };
    showFile(section, f);
    const li = list.querySelector(`.file[data-path="${CSS.escape(f.path)}"]`);
    if (li) li.scrollIntoView({ block: 'nearest' });
  } else if ((e.key === 'Enter' || e.key === ' ') && idx >= 0) {
    e.preventDefault();
    const sel = selectedFiles();
    toggleStage(section, sel.length ? sel : [files[idx]]);
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && section === 'unstaged' && idx >= 0) {
    e.preventDefault();
    const sel = selectedFiles();
    discard(sel.length ? sel : [files[idx]]);
  } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault();
    const li = list.querySelector('.file.current') || list.querySelector('.file');
    if (li) {
      const r = li.getBoundingClientRect();
      const sel = selectedFiles();
      showFileMenu(section, sel.length ? sel : [files[Math.max(0, idx)]], r.left + 20, r.bottom);
    }
  }
}

/* ------------------------------------------------------------------ */
/* commit box                                                          */
/* ------------------------------------------------------------------ */

function commitParams() {
  return { message: $('commit-msg').value, amend: $('amend-check').checked };
}

/** Whether Commit can run now: a valid message and something staged (or amending). */
function canCommit() {
  const d = state.data;
  const staged = d && d.isRepo ? d.files.staged.length : 0;
  return previewAction('commit', commitParams(), ctx()).ok && (staged > 0 || $('amend-check').checked);
}

function commitTip() {
  const d = state.data;
  const p = previewAction('commit', commitParams(), ctx());
  const desc = 'Records the staged changes as a new commit with the message in the Commit box.';
  if (!p.ok) return { title: 'Commit', desc, error: p.error };
  if (d && !d.files.staged.length && !$('amend-check').checked) {
    return { title: 'Commit', desc, error: 'Nothing staged yet.', cmdLabel: 'Runs:', lines: p.lines };
  }
  return {
    title: 'Commit',
    desc,
    note: 'Ctrl+Enter (⌘+Enter) in the message box also commits.',
    cmdLabel: 'Runs:',
    lines: p.lines,
  };
}

const AMEND_TIP = actionTip('commit', () => ({ ...commitParams(), amend: true }), {
  title: 'Amend last commit',
  desc: 'Replaces the last commit with one that also has the staged changes. Fills in the last message so you can edit it.',
});

function renderCommitBox() {
  const d = state.data;
  const staged = d && d.isRepo ? d.files.staged.length : 0;
  const amend = $('amend-check').checked;
  setDisabled($('commit-btn'), !canCommit());
  $('commit-btn').textContent = amend ? 'Amend' : staged ? `Commit (${staged})` : 'Commit';
  setDisabled($('amend-check').parentElement, !!(d && d.branch && d.branch.unborn));
  $('amend-check').disabled = !!(d && d.branch && d.branch.unborn);
}

async function doCommit() {
  const d = state.data;
  const params = commitParams();
  if (!params.amend && d && !d.files.staged.length) {
    toast('Nothing is staged. Stage some changes first.', { type: 'error', timeout: 5000 });
    return;
  }
  const res = await runAction('commit', params, { success: params.amend ? 'Amended the last commit.' : 'Committed.' });
  if (res) {
    $('commit-msg').value = '';
    $('amend-check').checked = false;
    saveDraft();
    renderCommitBox();
    state.history.key = null;
  }
}

let amendFilled = null;
async function onAmendToggle() {
  const box = $('commit-msg');
  if ($('amend-check').checked) {
    if (!box.value.trim()) {
      try {
        const { message } = await api.lastMessage(state.repo);
        box.value = message;
        amendFilled = message;
      } catch (err) {
        showError(err);
      }
    }
  } else if (amendFilled !== null && box.value === amendFilled) {
    box.value = '';
    amendFilled = null;
  }
  renderCommitBox();
}

/* ------------------------------------------------------------------ */
/* content area: file diffs and commits                                */
/* ------------------------------------------------------------------ */

function revalidateView() {
  const v = state.view;
  if (!v) return renderContent();
  if (v.kind === 'file') {
    const f = findFile(v.section, v.file.path);
    if (f) return showFile(v.section, f, { keepScroll: true });
    // The file moved to another section (e.g. after staging): follow it.
    for (const s of ['unstaged', 'staged', 'conflicts']) {
      const alt = findFile(s, v.file.path);
      if (alt) {
        state.selection = { section: s, paths: new Set([alt.path]), anchor: alt.path };
        return showFile(s, alt);
      }
    }
    state.view = null;
    state.viewResult = null;
    return renderContent();
  }
  return undefined;
}

async function showFile(section, f, { keepScroll = false } = {}) {
  const body = $('content-body');
  const scroll = keepScroll ? { top: body.scrollTop, left: body.scrollLeft } : null;
  const same = state.view && state.view.kind === 'file' && state.view.section === section && state.view.file.path === f.path;
  state.view = { kind: 'file', section, file: f };
  if (!same) state.showAllLines = false;
  markSelection();
  renderContentHead();
  const token = ++state.viewToken;
  const mode = diffMode(section, f);
  try {
    let res = await api.diff(state.repo, {
      path: f.path,
      origPath: mode === 'staged' && f.origPath ? f.origPath : undefined,
      mode,
      context: settings.contextLines,
      ignoreWhitespace: settings.ignoreWhitespace,
    });
    if (token !== state.viewToken) return;
    // With "Ignore whitespace changes" on, git prints nothing for a file whose
    // only changes are whitespace. Show that file's diff with whitespace, so you
    // can see what the old and the new whitespace look like.
    if (!res.files.length && settings.ignoreWhitespace && mode !== 'conflict') {
      const full = await api.diff(state.repo, {
        path: f.path,
        origPath: mode === 'staged' && f.origPath ? f.origPath : undefined,
        mode,
        context: settings.contextLines,
        ignoreWhitespace: false,
      });
      if (token !== state.viewToken) return;
      if (full.files.length) res = { ...full, whitespaceOnly: true };
    }
    state.viewResult = res;
    renderContent();
    if (scroll) {
      body.scrollTop = scroll.top;
      body.scrollLeft = scroll.left;
    } else {
      body.scrollTop = 0;
      body.scrollLeft = 0;
    }
  } catch (err) {
    if (token !== state.viewToken) return;
    state.viewResult = null;
    body.textContent = '';
    body.append(h('div', { class: 'empty error-text' }, err.message));
  }
}

async function showCommit(hash) {
  state.view = { kind: 'commit', hash };
  state.showAllLines = false;
  markCurrentCommit();
  renderContentHead();
  const token = ++state.viewToken;
  try {
    const res = await api.commit(state.repo, hash, { context: settings.contextLines });
    if (token !== state.viewToken) return;
    state.viewResult = res;
    renderContent();
    $('content-body').scrollTop = 0;
  } catch (err) {
    if (token !== state.viewToken) return;
    $('content-body').textContent = '';
    $('content-body').append(h('div', { class: 'empty error-text' }, err.message));
  }
}

// The header only names what is shown: actions on it are in the right-click
// menus (and the file rows' buttons), so nothing here repeats them.
function renderContentHead() {
  const title = $('content-title');
  title.textContent = '';
  const v = state.view;
  const r = state.viewResult;
  if (!v) return;

  if (v.kind === 'file') {
    const f = v.file;
    const modeLabel = { staged: 'Staged', unstaged: 'Unstaged', untracked: 'Untracked', conflict: 'Conflict' }[diffMode(v.section, f)];
    title.append(h('strong', {}, f.origPath ? `${f.origPath} → ${f.path}` : f.path), h('span', { class: 'mode' }, modeLabel));
    if (r && r.files && r.files[0] && !r.files[0].binary && v.section !== 'conflicts') {
      let add = 0;
      let del = 0;
      for (const file of r.files) {
        for (const hk of file.hunks) for (const l of hk.lines) l.type === 'add' ? add++ : l.type === 'del' ? del++ : 0;
      }
      title.append(' ', h('span', { class: 'stat-add' }, `+${add}`), ' ', h('span', { class: 'stat-del' }, `−${del}`));
    }
  } else if (v.kind === 'commit') {
    title.append(h('strong', {}, `Commit ${v.hash.slice(0, 10)}`));
    if (r && r.commit) title.append(h('span', { class: 'mode' }, r.commit.message.split('\n')[0]));
  } else if (v.kind === 'stash') {
    const s = currentStash();
    title.append(h('strong', {}, v.ref));
    if (s) title.append(h('span', { class: 'mode' }, stashTitle(s)));
  }
}

function renderContent() {
  const body = $('content-body');
  renderContentHead();
  body.textContent = '';
  const v = state.view;
  const r = state.viewResult;
  if (!state.repo) return;
  if (!v) {
    const d = state.data;
    const clean = d && d.isRepo && !d.files.staged.length && !d.files.unstaged.length && !d.files.conflicts.length;
    body.append(
      h(
        'div',
        { class: 'empty muted' },
        state.tab === 'history'
          ? 'Select a commit to see its changes.'
          : state.tab === 'stash'
            ? state.stash.list.length
              ? 'Select a stash to see its changes.'
              : 'No stashes. To set changes aside, right-click files in the Changes tab and pick "Stash…", or "Stash all…" for everything.'
            : clean
              ? 'Nothing to commit, working tree clean.'
              : 'Select a file to see its changes.',
      ),
    );
    return;
  }
  if (!r) {
    body.append(h('div', { class: 'empty muted' }, 'Loading…'));
    return;
  }
  const opts = { showSpaces: settings.showSpaces, unlimited: state.showAllLines, inline: settings.inlineChanges };

  if (v.kind === 'file') {
    if (!r.files.length) {
      body.append(h('div', { class: 'empty muted' }, 'No changes to show.'));
      return;
    }
    if (r.whitespaceOnly) {
      // Only this diff shows the whitespace marks; the View setting is unchanged.
      body.append(
        h(
          'div',
          { class: 'diff-note' },
          'Only whitespace changed. "Ignore whitespace changes" is on in Settings, so it is shown here with the whitespace marked: · space, → tab, CR and LF line ends.',
        ),
      );
    }
    const { html } = renderDiffHtml(r.files, {
      ...opts,
      showSpaces: opts.showSpaces || r.whitespaceOnly,
      showFileHeaders: r.files.length > 1,
      allWhitespace: r.whitespaceOnly,
    });
    body.insertAdjacentHTML('beforeend', html);
  } else if (v.kind === 'commit') {
    body.append(commitInfoEl(r.commit, r.files));
    const { html } = renderDiffHtml(r.files, opts);
    body.insertAdjacentHTML('beforeend', html);
  } else if (v.kind === 'stash') {
    body.append(stashInfoEl(currentStash(), r.commit, r.files));
    const { html } = renderDiffHtml(r.files, opts);
    body.insertAdjacentHTML('beforeend', html);
  }
  if (r.truncated) body.append(h('div', { class: 'diff-more muted' }, 'Output was too large and has been cut off.'));
  const more = body.querySelector('[data-show-all]');
  if (more) {
    more.addEventListener('click', () => {
      state.showAllLines = true;
      renderContent();
    });
  }
}

function commitInfoEl(c, files) {
  const row = (k, v) => h('tr', {}, h('td', {}, k), h('td', {}, v));
  const date = (iso) => `${new Date(iso).toLocaleString()} (${relativeTime(iso)})`;
  const info = h(
    'div',
    { class: 'commit-info' },
    h(
      'table',
      {},
      row('Commit', h('span', { class: 'mono' }, c.hash)),
      c.parents.length ? row(c.parents.length > 1 ? 'Parents' : 'Parent', h('span', { class: 'mono' }, c.parents.map((p) => p.slice(0, 10)).join(', '))) : null,
      row('Author', `${c.author} <${c.email}>`),
      row('Date', date(c.date)),
      c.committer !== c.author || c.committerEmail !== c.email ? row('Committer', `${c.committer} <${c.committerEmail}>`) : null,
      c.refs.length ? row('Refs', h('span', {}, ...c.refs.map(refChip))) : null,
    ),
    h('div', { class: 'msg' }, c.message),
  );
  if (c.parents.length > 1) {
    info.append(h('div', { class: 'muted', style: 'margin-top:0.5em' }, 'Merge commit: changes are shown against the first parent.'));
  }
  return h('div', {}, info, changedFilesEl(files));
}

/** The list of changed files above a commit's or stash's diff; each links to its part of the diff. */
function changedFilesEl(files) {
  const list = h('ul');
  files.forEach((f, idx) => {
    let add = 0;
    let del = 0;
    for (const hk of f.hunks) for (const l of hk.lines) l.type === 'add' ? add++ : l.type === 'del' ? del++ : 0;
    const letter = { added: 'A', deleted: 'D', renamed: 'R', copied: 'C' }[f.status] || 'M';
    const a = h('a', {}, fileDisplayPath(f));
    a.addEventListener('click', () => {
      const target = document.getElementById(`dfile-${idx}`);
      if (target) target.scrollIntoView({ block: 'start' });
    });
    list.append(
      h(
        'li',
        {},
        h('span', { class: `st st-${letter}` }, letter),
        a,
        f.untracked ? h('span', { class: 'muted' }, 'untracked') : null,
        f.binary ? h('span', { class: 'muted' }, 'binary') : [h('span', { class: 'stat-add' }, `+${add}`), h('span', { class: 'stat-del' }, `−${del}`)],
      ),
    );
  });
  return h('div', { class: 'commit-files' }, h('div', { class: 'muted' }, `${files.length} file${files.length === 1 ? '' : 's'} changed`), list);
}

function refChip(ref) {
  let cls = 'ref-chip';
  let label = ref;
  if (ref.startsWith('HEAD -> ')) {
    cls += ' head';
    label = ref.slice(8);
  } else if (ref === 'HEAD') {
    cls += ' head';
  } else if (ref.startsWith('tag: ')) {
    cls += ' tag';
    label = ref.slice(5);
  } else if (state.data && state.data.remotes.some((r) => ref.startsWith(r.name + '/'))) {
    cls += ' remote';
  }
  return h('span', { class: cls }, label);
}

/* ------------------------------------------------------------------ */
/* history                                                             */
/* ------------------------------------------------------------------ */

function historyKey() {
  const d = state.data;
  return d && d.isRepo ? `${d.branch.oid || 'unborn'}|${d.branch.head}|${state.history.all}` : null;
}

async function loadHistory(reset) {
  const hist = state.history;
  const list = $('commit-list');
  if (hist.loading) return;
  if (reset) {
    hist.commits = [];
    hist.hasMore = false;
    list.textContent = '';
    state.graph = null;
    if (!hist.all) {
      // The current branch: the graph, unless there's nothing to draw (then the plain list).
      hist.loading = true;
      const key = historyKey();
      let g = null;
      try {
        g = await api.graph(state.repo, graphStartParams());
      } catch (err) {
        showError(err);
      } finally {
        hist.loading = false;
      }
      if (key !== historyKey()) return;
      state.graph = g;
      renderGraphToolbar();
      if (g && g.mode !== 'plain') {
        renderGraph(g);
        hist.key = key;
        return;
      }
    } else {
      renderGraphToolbar();
    }
  }
  hist.loading = true;
  const key = historyKey();
  try {
    const res = await api.log(state.repo, { limit: 200, skip: hist.commits.length, all: hist.all });
    if (key !== historyKey()) return;
    hist.commits.push(...res.commits);
    hist.hasMore = res.hasMore;
    hist.key = key;
    for (const c of res.commits) list.append(commitItem(c));
    if (!hist.commits.length) list.append(h('li', { class: 'empty muted' }, 'No commits yet.'));
    $('history-more').hidden = !hist.hasMore;
    markCurrentCommit();
  } catch (err) {
    showError(err);
  } finally {
    hist.loading = false;
  }
}

/* ---------- commit graph ---------- */

// Where the graph starts, per repository and branch: { hash } or { all: true }; none = automatic.
const GRAPH_START_KEY = 'gitthing.graphStart.v1';
function graphStarts() {
  try {
    return JSON.parse(localStorage.getItem(GRAPH_START_KEY)) || {};
  } catch {
    return {};
  }
}
const graphStartKey = () => `${state.repo}\n${(state.data && state.data.branch.head) || ''}`;
const graphStart = () => graphStarts()[graphStartKey()] || null;
function graphStartParams() {
  const s = graphStart();
  return s && s.all ? { all: true } : s && s.hash ? { root: s.hash } : {};
}
function setGraphStart(choice) {
  const all = graphStarts();
  if (choice) all[graphStartKey()] = choice;
  else delete all[graphStartKey()];
  try {
    localStorage.setItem(GRAPH_START_KEY, JSON.stringify(all));
  } catch {
    /* storage full or blocked: the choice lasts until the page reloads */
  }
  loadHistory(true);
}

const DOT_TITLES = {
  pushed: 'Pushed (square: on the remote)',
  local: 'Not pushed yet (circle: only here)',
  push: 'To push (circle: only here)',
  pull: 'To pull (square: on the remote)',
  root: 'Where it begins',
};

function sinceLabel(g) {
  if (g.source === 'created') return 'Since the branch was made';
  if (g.source === 'mergeBase') return `Since it splits from ${g.mergeBase.base}`;
  if (g.source === 'chosen') return `Since ${g.root ? g.root.short : 'commit'}`;
  return 'Whole history';
}

function legendDot(kind, text) {
  return h('span', { class: 'legend-item' }, h('span', { class: `legend-dot dot-${kind}` }), text);
}

function renderGraphToolbar() {
  const g = state.graph;
  const since = $('graph-since');
  const summary = $('graph-summary');
  const legend = $('graph-legend');
  const note = $('graph-note');
  const branchMode = !!g && !state.history.all && (g.mode === 'branch' || g.source === 'all');
  since.hidden = !branchMode;
  if (branchMode) since.textContent = `${sinceLabel(g)} ▾`;
  const upstream = !!g && g.mode === 'upstream';
  summary.hidden = !upstream;
  if (upstream) summary.textContent = `${g.branch} vs ${g.upstream}: ${g.push.length} to push, ${g.pull.length} to pull`;
  legend.textContent = '';
  legend.hidden = !g || g.mode === 'plain';
  if (g && g.mode === 'branch') legend.append(legendDot('pushed', 'pushed'), legendDot('local', 'not pushed yet'), legendDot('root', 'where the branch begins'));
  if (upstream) legend.append(legendDot('push', 'to push'), legendDot('pull', 'to pull'), legendDot('root', 'where they split'));
  note.hidden = !(g && g.note);
  note.textContent = (g && g.note) || '';
}

/**
 * Rows of the graph. Each row has one entry per lane: a dot, lines above
 * (up) and below (down) it, a line passing by, or the bend where the second
 * lane joins the first at the bottom.
 */
function graphRows(g) {
  const rows = [];
  if (g.mode === 'branch') {
    const unpushed = new Set(g.unpushed);
    g.commits.forEach((c, i) => rows.push({ c, lanes: [{ dot: unpushed.has(c.hash) ? 'local' : 'pushed', up: i > 0, down: true }] }));
    if (g.truncated) rows.push({ more: true, lanes: [{ up: true, down: true, dashed: true }] });
    if (!g.commits.length) rows.push({ empty: 'No commits on this branch since it began.', lanes: [null] });
    rows.push({ c: g.root, root: true, lanes: [{ dot: 'root', up: g.commits.length > 0, down: false }] });
    return rows;
  }
  // upstream: to push on the left, to pull on the right, in date order.
  const time = (c) => Date.parse(c.date) || 0;
  const seen = [false, false];
  let i = 0;
  let j = 0;
  while (i < g.push.length || j < g.pull.length) {
    const left = j >= g.pull.length || (i < g.push.length && time(g.push[i]) >= time(g.pull[j]));
    const lane = left ? 0 : 1;
    const c = left ? g.push[i++] : g.pull[j++];
    rows.push({ c, lanes: [0, 1].map((k) => (k === lane ? { dot: k === 0 ? 'push' : 'pull', up: seen[k], down: true } : seen[k] ? { up: true, down: true } : null)) });
    seen[lane] = true;
  }
  if (g.truncated) rows.push({ more: true, lanes: [seen[0] ? { up: true, down: true, dashed: true } : null, seen[1] ? { up: true, down: true, dashed: true } : null] });
  rows.push({ c: g.root, root: true, lanes: [{ dot: 'root', up: seen[0], down: false }, seen[1] ? { elbow: true } : null] });
  return rows;
}

function laneEl(l, k, g) {
  const color = g.mode === 'upstream' ? (k === 0 ? 'push' : 'pull') : 'branch';
  if (!l) return h('span', { class: 'lane' });
  const cls = ['lane', `lane-${color}`];
  if (l.elbow) cls.push('elbow');
  if (l.up) cls.push('up');
  if (l.down) cls.push('down');
  if (l.dashed) cls.push('dashed');
  return h('span', { class: cls.join(' ') }, l.dot ? h('span', { class: `dot dot-${l.dot}`, title: DOT_TITLES[l.dot] }) : null);
}

function renderGraph(g) {
  const hist = state.history;
  const list = $('commit-list');
  list.textContent = '';
  const rows = graphRows(g);
  hist.commits = rows.filter((r) => r.c).map((r) => r.c);
  hist.hasMore = false;
  $('history-more').hidden = true;
  for (const r of rows) {
    const lanes = h('span', { class: 'lanes' }, ...r.lanes.map((l, k) => laneEl(l, k, g)));
    if (!r.c) {
      list.append(h('li', { class: 'commit graph-row info' }, lanes, h('div', { class: 'commit-text muted' }, r.empty || `More commits not shown (only the latest 300).`)));
      continue;
    }
    const li = commitItem(r.c);
    const text = h('div', { class: 'commit-text' });
    text.append(...li.childNodes);
    if (r.root) {
      li.classList.add('root');
      text.querySelector('.subject').prepend(h('span', { class: 'graph-tag' }, g.mode === 'upstream' ? 'they split here' : g.source === 'chosen' ? 'starts here' : 'branch begins here'));
    }
    li.classList.add('graph-row');
    li.append(lanes, text);
    list.append(li);
  }
  markCurrentCommit();
}

function showSinceMenu() {
  const g = state.graph;
  if (!g) return;
  const choice = graphStart();
  const r = $('graph-since').getBoundingClientRect();
  const short = (hash) => hash.slice(0, 7);
  const created = g.created && g.created.inHistory ? g.created : null;
  // git writes "Created from HEAD" (or HEAD~2, …) when a branch starts where you are: no name worth showing.
  const from = created && !/^HEAD\b/.test(created.from) ? `from ${created.from} · ` : '';
  const autoHint = created ? `${from}${short(created.hash)}` : g.mergeBase ? `splits from ${g.mergeBase.base} · ${short(g.mergeBase.hash)}` : 'whole history';
  const known = new Set([created && created.hash, g.mergeBase && g.mergeBase.hash].filter(Boolean));
  const items = [
    {
      label: 'Automatic',
      hint: autoHint,
      checked: !choice,
      tip: infoTip(
        'Automatic',
        "Starts at the commit this branch was made at, as git's reflog remembers it. Without that entry (it expires after 90 days, and a rebase moves the branch away from it), where the branch splits from the default branch.",
      ),
      run: () => setGraphStart(null),
    },
  ];
  if (created) {
    items.push({
      label: 'When the branch was made',
      hint: `${short(created.hash)}${created.date ? ` · ${relativeTime(created.date)}` : ''}`,
      checked: !!choice && choice.hash === created.hash,
      tip: readTip([QUERIES.branchReflog(g.branch)], { desc: `The commit the branch was created at${from ? `, from ${created.from}` : ''}.` }),
      run: () => setGraphStart({ hash: created.hash }),
    });
  }
  if (g.mergeBase && !(created && created.hash === g.mergeBase.hash)) {
    items.push({
      label: `Where it splits from ${g.mergeBase.base}`,
      hint: short(g.mergeBase.hash),
      checked: !!choice && choice.hash === g.mergeBase.hash && !(created && created.hash === g.mergeBase.hash),
      tip: readTip([QUERIES.mergeBase('HEAD', g.mergeBase.base)], { desc: `The newest commit this branch and ${g.mergeBase.base} have in common.` }),
      run: () => setGraphStart({ hash: g.mergeBase.hash }),
    });
  }
  items.push({
    label: 'Commit…',
    hint: choice && choice.hash && !known.has(choice.hash) ? short(choice.hash) : '',
    checked: !!choice && !!choice.hash && !known.has(choice.hash),
    tip: infoTip('Commit…', 'Starts the graph at a commit you enter. Right-click a commit › "Start the graph here" does the same.'),
    run: chooseGraphStartDialog,
  });
  items.push('-');
  items.push({
    label: 'Whole history',
    checked: !!choice && !!choice.all,
    tip: infoTip('Whole history', "Shows the branch's whole history as a plain list, without the graph."),
    run: () => setGraphStart({ all: true }),
  });
  showMenu({ x: r.left, y: r.bottom, items, minWidth: 260 });
}

async function chooseGraphStartDialog() {
  const values = await promptDialog({
    title: 'Start the graph at a commit',
    okLabel: 'Show',
    fields: [{ name: 'hash', label: 'Commit hash', placeholder: 'e.g. 1a2b3c4', help: 'At least 4 characters. It must be in the current branch’s history.' }],
  });
  if (!values) return;
  const hash = values.hash.trim();
  if (!/^[0-9a-fA-F]{4,64}$/.test(hash)) {
    toast('Enter a commit hash (letters a–f and digits, at least 4 characters).', { type: 'error' });
    return;
  }
  setGraphStart({ hash });
}

function commitItem(c) {
  const li = h(
    'li',
    { class: 'commit', dataset: { hash: c.hash } },
    h('div', { class: 'subject' }, ...c.refs.map(refChip), c.subject),
    h(
      'div',
      { class: 'meta' },
      // Shown only with Settings › "Show commit hashes in History".
      h('span', { class: 'hash-part' }, h('span', { class: 'hash' }, c.short), ' · '),
      `${c.author} · `,
      h('span', { title: new Date(c.date).toLocaleString() }, relativeTime(c.date)),
    ),
  );
  return li;
}

function markCurrentCommit() {
  const hash = state.view && state.view.kind === 'commit' ? state.view.hash : null;
  for (const li of $('commit-list').querySelectorAll('.commit')) li.classList.toggle('current', li.dataset.hash === hash);
}

function showCommitMenu(c, x, y) {
  const createParams = (name) => ({ name, startPoint: c.short, checkout: true });
  const g = state.graph;
  const graphStartItems =
    g && (g.mode === 'branch' || g.source === 'all') && !state.history.all
      ? [
          {
            label: 'Start the graph here',
            tip: infoTip('Start the graph here', 'Shows this branch only from this commit on. Remembered for this branch; change it with the "Since" button.'),
            run: () => setGraphStart({ hash: c.hash }),
          },
          '-',
        ]
      : [];
  showMenu({
    x,
    y,
    items: [
      ...graphStartItems,
      {
        label: 'Create branch here…',
        tip: actionTip('createBranch', createParams('<name>')),
        run: () => createBranchDialog(c.short),
      },
      {
        label: 'Check out this commit (detached HEAD)…',
        tip: actionTip('checkoutDetached', { rev: c.hash }),
        run: async () => {
          const ok = await confirmDialog({
            title: 'Check out commit',
            message:
              `Check out ${c.short} "${c.subject}"?\n\nYou will be in "detached HEAD" state: new commits will not ` +
              'belong to any branch until you create one.',
            commands: previewAction('checkoutDetached', { rev: c.hash }, ctx()).lines,
            okLabel: 'Check out',
          });
          if (ok) runAction('checkoutDetached', { rev: c.hash }, { success: `Checked out ${c.short}.` });
        },
      },
      '-',
      {
        label: 'Copy hash',
        tip: noGitTip('Copies the full commit hash.'),
        run: async () => (await copyText(c.hash)) && toast('Copied hash.'),
      },
      {
        label: 'Copy subject',
        tip: noGitTip('Copies the first line of the commit message.'),
        run: async () => (await copyText(c.subject)) && toast('Copied subject.'),
      },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* branches                                                            */
/* ------------------------------------------------------------------ */

/** Branch list with switch, create and delete items, as showMenu options. */
/** At most this many remote branches are listed while filtering; typing more narrows them down. */
const MAX_REMOTE_MATCHES = 50;

async function branchMenu() {
  let branches;
  try {
    branches = await api.branches(state.repo, 'local');
  } catch (err) {
    showError(err);
    return null;
  }
  const localNames = new Set(branches.local.map((b) => b.name));
  // Remote branches can be thousands, so they load only when asked for:
  // by opening Remote ► or by typing in the filter.
  let remoteList = null;
  const loadRemote = () => (remoteList ||= api.branches(state.repo, 'remote').then((b) => b.remote));
  const remoteItem = (r) => {
    const local = r.name.replace(/^[^/]+\//, '');
    const exists = localNames.has(local);
    return {
      label: r.name,
      hint: exists ? `local: ${local}` : '',
      tip: exists
        ? actionTip('switchBranch', { name: local }, { title: `Switch to the existing local branch "${local}"` })
        : actionTip('trackRemoteBranch', { remoteBranch: r.name }, { title: 'Create a local tracking branch' }),
      run: () =>
        exists
          ? runAction('switchBranch', { name: local }, { success: `Switched to ${local}.` })
          : runAction('trackRemoteBranch', { remoteBranch: r.name }, { success: `Created ${local} tracking ${r.name}.` }),
    };
  };
  const hasRemotes = !!(state.data && state.data.remotes.length);

  const items = [
    { label: 'New…', sticky: true, tip: actionTip('createBranch', { name: '<name>' }, { desc: 'Creates a branch from the current commit.' }), run: () => createBranchDialog() },
  ];
  const deletable = branches.local.filter((b) => !b.current);
  if (deletable.length) {
    items.push({
      label: 'Delete',
      sticky: true,
      submenu: deletable.map((b) => ({
        label: b.name,
        tip: actionTip('deleteBranch', { name: b.name }),
        run: () => deleteBranch(b.name),
      })),
    });
  }
  items.push({
    label: 'Remote',
    disabled: !hasRemotes,
    tip: readTip([QUERIES.branches('remote')], {
      title: 'Remote branches',
      desc: hasRemotes
        ? 'The branches on your remotes, as of the last fetch. Pick one to switch to it; if there is no local branch for it yet, GitThing creates one that tracks it. Typing in the filter box searches them too.'
        : 'This repository has no remotes yet. Add one with Remote › Manage….',
    }),
    emptyText: 'No remote branches. Fetch downloads them.',
    submenu: async () => (await loadRemote()).map(remoteItem),
  });
  items.push('-');
  items.push({ header: 'Local' });
  for (const b of branches.local) {
    items.push({
      label: b.name,
      checked: b.current,
      hint: b.track.replace(/[[\]]/g, '') || (b.upstream ? '' : 'local only'),
      tip: b.current
        ? () => ({ title: 'Current branch', note: b.upstream ? `Tracks ${b.upstream}` : 'No upstream branch' })
        : actionTip('switchBranch', { name: b.name }, { title: 'Switch to this branch' }),
      run: () => {
        if (!b.current) runAction('switchBranch', { name: b.name }, { success: `Switched to ${b.name}.` });
      },
    });
  }
  const filterMore = async (query) => {
    if (!hasRemotes) return [];
    const q = query.toLowerCase();
    const hits = (await loadRemote()).filter((r) => r.name.toLowerCase().includes(q));
    if (!hits.length) return [];
    const out = [{ header: 'Remote' }, ...hits.slice(0, MAX_REMOTE_MATCHES).map(remoteItem)];
    const rest = hits.length - MAX_REMOTE_MATCHES;
    if (rest > 0) out.push({ label: `${rest} more: type more to narrow down`, disabled: true, sticky: true });
    return out;
  };
  return { items, filter: true, filterPlaceholder: 'Filter branches…', filterMore, minWidth: 280 };
}

async function openBranchMenu() {
  const opts = await branchMenu();
  if (opts) showMenuBelow($('branch-btn'), opts);
}

async function deleteBranch(name) {
  let notMerged = null;
  await runAction('deleteBranch', { name }, {
    confirmTitle: 'Delete branch',
    confirmMessage: `Delete the local branch "${name}"?\n\ngit refuses if it has commits that are not merged.`,
    confirmLabel: 'Delete',
    success: `Deleted ${name}.`,
    onError: (err) => {
      if (/not fully merged/i.test(err.message)) notMerged = err.message;
      return !!notMerged;
    },
  });
  if (!notMerged) return;
  // git refused because of unmerged commits: offer a forced delete.
  const force = await confirmDialog({
    title: 'Branch not fully merged',
    message: `${notMerged}\n\nDelete "${name}" anyway? Its unmerged commits may be lost.`,
    commands: previewAction('deleteBranch', { name, force: true }, ctx()).lines,
    okLabel: 'Force delete',
    danger: true,
  });
  if (force) runAction('deleteBranch', { name, force: true }, { confirm: false, success: `Deleted ${name}.` });
}

async function createBranchDialog(startPoint) {
  const values = await promptDialog({
    title: startPoint ? `Create branch at ${startPoint}` : 'Create branch',
    okLabel: 'Create branch',
    fields: [
      { name: 'name', label: 'Branch name', placeholder: 'feature/my-change' },
      { name: 'checkout', label: 'Switch to the new branch', type: 'checkbox', value: true },
    ],
    preview: (v) => {
      if (!v.name.trim()) return { lines: [], error: 'Enter a branch name.' };
      const p = previewAction('createBranch', { name: v.name.trim(), startPoint, checkout: v.checkout }, ctx());
      return p.ok ? { lines: p.lines } : { error: p.error };
    },
  });
  if (!values || !values.name.trim()) return;
  const name = values.name.trim();
  runAction('createBranch', { name, startPoint, checkout: values.checkout }, { success: `Created branch ${name}.` });
}

/* ------------------------------------------------------------------ */
/* stash                                                               */
/* ------------------------------------------------------------------ */

const STASH_PUSH_DESC = 'Sets all your uncommitted changes aside and cleans the working tree, so you can work on something else. The Stash tab brings them back.';
const STASH_FILES_DESC = 'Sets all changes to these files aside, staged and unstaged, and removes them from your files. The Stash tab brings them back.';

/** "Stash all…": every uncommitted change, from the Changes menu and section menus. */
function stashAllItem() {
  const can = hasChangesToStash();
  return {
    label: 'Stash all…',
    disabled: !can,
    tip: can ? actionTip('stashPush', { includeUntracked: true }, { desc: STASH_PUSH_DESC }) : noGitTip('Nothing to stash.'),
    run: () => stashPushDialog(),
  };
}

/**
 * "Stash…" for the selected files. git can stash single files that exist in
 * the index or the working tree; a staged deletion or a rename it can't.
 */
function stashFilesItem(section, files, many) {
  const label = `Stash${many}…`;
  if (section === 'staged' && files.some((f) => f.status === 'D' || f.origPath)) {
    return { label, disabled: true, tip: infoTip('Stash', "Staged deletions and renamed files can't be stashed one by one. Use Stash all… instead.") };
  }
  return { label, tip: actionTip('stashPush', stashFileParams(files), { desc: STASH_FILES_DESC }), run: () => stashPushDialog(files) };
}

function stashFileParams(files, message) {
  return { message, paths: [...new Set(files.map((f) => f.path))], includeUntracked: files.some((f) => f.untracked) };
}
const STASH_DESC = {
  stashApply: 'Puts the stashed changes back into your files and keeps the stash.',
  stashPop: 'Puts the stashed changes back into your files and removes the stash. If they conflict with your files, the stash is kept.',
  stashDrop: 'Deletes the stash without putting its changes back.',
};

const currentStash = () => (state.view && state.view.kind === 'stash' ? state.stash.list.find((s) => s.oid === state.view.oid) : undefined);
const stashTitle = (s) => (s.wip ? `WIP: ${s.message}` : s.message);
function hasChangesToStash() {
  const d = state.data;
  return !!d && d.isRepo && (d.files.staged.length > 0 || d.files.unstaged.length > 0);
}

/** Show or hide the Stash tab to match the setting. */
function applyStashTab() {
  $('stash-tab').hidden = !settings.stashTab;
  if (settings.stashTab) {
    if (state.repo && !state.stash.loaded) loadStashes();
  } else if (state.tab === 'stash') {
    switchTab('changes');
  }
}

async function loadStashes() {
  if (!state.repo) return;
  const repo = state.repo;
  let res;
  try {
    res = await api.stashes(repo);
  } catch (err) {
    if (state.tab === 'stash') showError(err);
    return;
  }
  if (repo !== state.repo) return;
  state.stash = { list: res.stashes, loaded: true };
  renderStashes();
}

function renderStashes() {
  const list = $('stash-list');
  const stashes = state.stash.list;
  $('stash-count').textContent = stashes.length ? String(stashes.length) : '';
  list.textContent = '';
  for (const s of stashes) list.append(stashItem(s));
  if (!stashes.length && state.stash.loaded) list.append(h('li', { class: 'empty muted' }, 'No stashes.'));
  const v = state.view;
  if (v && v.kind === 'stash') {
    // Popping or dropping renumbers the others: follow the stash by its commit id.
    const cur = stashes.find((s) => s.oid === v.oid);
    if (!cur) {
      state.view = null;
      state.viewResult = null;
      renderContent();
    } else if (cur.ref !== v.ref) {
      v.ref = cur.ref;
      renderContentHead();
    }
  } else if (state.tab === 'stash' && !v) {
    renderContent();
  }
  markCurrentStash();
}

function stashItem(s) {
  return h(
    'li',
    { class: 'commit stash', dataset: { oid: s.oid } },
    h('div', { class: 'subject' }, stashTitle(s)),
    h(
      'div',
      { class: 'meta' },
      h('span', { class: 'hash' }, s.ref),
      s.branch ? ` · on ${s.branch}` : '',
      s.untracked ? ' · with untracked files' : '',
      ' · ',
      h('span', { title: new Date(s.date).toLocaleString() }, relativeTime(s.date)),
    ),
  );
}

function markCurrentStash() {
  const oid = state.view && state.view.kind === 'stash' ? state.view.oid : null;
  for (const li of $('stash-list').querySelectorAll('.stash')) li.classList.toggle('current', li.dataset.oid === oid);
}

async function showStash(oid) {
  const s = state.stash.list.find((x) => x.oid === oid);
  if (!s) return;
  state.view = { kind: 'stash', oid, ref: s.ref };
  state.showAllLines = false;
  markCurrentStash();
  renderContentHead();
  const token = ++state.viewToken;
  try {
    const res = await api.stash(state.repo, oid, { context: settings.contextLines });
    if (token !== state.viewToken) return;
    state.viewResult = res;
    renderContent();
    $('content-body').scrollTop = 0;
  } catch (err) {
    if (token !== state.viewToken) return;
    $('content-body').textContent = '';
    $('content-body').append(h('div', { class: 'empty error-text' }, err.message));
  }
}

function stashInfoEl(s, c, files) {
  const row = (k, v) => h('tr', {}, h('td', {}, k), h('td', {}, v));
  const info = h(
    'div',
    { class: 'commit-info' },
    h(
      'table',
      {},
      row('Stash', h('span', { class: 'mono' }, s ? s.ref : c.hash.slice(0, 10))),
      row('Made on', h('span', {}, s && s.branch ? `${s.branch} at ` : '', h('span', { class: 'mono' }, (c.parents[0] || '').slice(0, 10)))),
      row('Date', `${new Date(c.date).toLocaleString()} (${relativeTime(c.date)})`),
    ),
    h('div', { class: 'msg' }, s ? stashTitle(s) : c.message),
  );
  if (files.some((f) => f.untracked)) {
    info.append(h('div', { class: 'muted', style: 'margin-top:0.5em' }, 'Includes untracked (new) files, marked "untracked" below.'));
  }
  return h('div', {}, info, changedFilesEl(files));
}

/** Apply, pop or drop a stash. The server checks that the ref still names this stash. */
function runStash(name, s) {
  const done = { stashApply: `Applied ${s.ref}.`, stashPop: `Applied and removed ${s.ref}.`, stashDrop: `Dropped ${s.ref}.` }[name];
  return runAction(name, { ref: s.ref, oid: s.oid }, {
    success: done,
    confirmTitle: 'Drop stash',
    confirmMessage: `Delete ${s.ref} "${stashTitle(s)}"? Its changes are lost.`,
    confirmLabel: 'Drop',
  });
}

function showStashMenu(s, x, y) {
  showMenu({
    x,
    y,
    items: [
      { label: 'Apply', tip: actionTip('stashApply', { ref: s.ref }, { desc: STASH_DESC.stashApply }), run: () => runStash('stashApply', s) },
      { label: 'Pop', tip: actionTip('stashPop', { ref: s.ref }, { desc: STASH_DESC.stashPop }), run: () => runStash('stashPop', s) },
      '-',
      { label: 'Drop…', tip: actionTip('stashDrop', { ref: s.ref }, { desc: STASH_DESC.stashDrop }), run: () => runStash('stashDrop', s) },
    ],
  });
}

/** Stash the given files, or (without files) all changes. */
async function stashPushDialog(files) {
  if (!files && !hasChangesToStash()) return;
  const what = !files ? 'all changes' : files.length === 1 ? `"${files[0].path}"` : `${files.length} files`;
  const params = (v) => (files ? stashFileParams(files, v.message) : { message: v.message, includeUntracked: v.includeUntracked });
  // git also records the other files' staged changes in a stash of single
  // files (they stay staged here, and applying the stash later leaves them as they are).
  const chosen = new Set(files ? files.map((f) => f.path) : []);
  const otherStaged = files ? filesOf('staged').filter((f) => !chosen.has(f.path)) : [];
  const help = otherStaged.length
    ? `Note: git also records the staged changes of ${otherStaged.length === 1 ? `"${otherStaged[0].path}"` : `${otherStaged.length} other files`} in this stash. They stay staged here.`
    : undefined;
  const values = await promptDialog({
    title: files ? `Stash ${what}` : 'Stash all changes',
    okLabel: 'Stash',
    fields: [
      { name: 'message', label: 'Message (optional)', placeholder: 'e.g. half-done login fix', help },
      ...(files ? [] : [{ name: 'includeUntracked', label: 'Include untracked (new) files', type: 'checkbox', value: true }]),
    ],
    preview: (v) => {
      const p = previewAction('stashPush', params(v), ctx());
      return p.ok ? { lines: p.lines } : { error: p.error };
    },
  });
  if (!values) return;
  runAction('stashPush', params(values), { success: `Stashed ${what}. The Stash tab lists it.` });
}

/* ------------------------------------------------------------------ */
/* remotes                                                             */
/* ------------------------------------------------------------------ */

function remotesDialog() {
  return openDialog({
    title: 'Remotes',
    okLabel: null,
    cancelLabel: 'Close',
    wide: true,
    build({ body }) {
      const listBox = h('div');
      const renderList = () => {
        listBox.textContent = '';
        const remotes = (state.data && state.data.remotes) || [];
        if (!remotes.length) listBox.append(h('div', { class: 'muted' }, 'No remotes configured yet.'));
        for (const r of remotes) {
          const rm = h('button', { type: 'button', class: 'btn small' }, 'Remove…');
          setTip(rm, actionTip('removeRemote', { name: r.name }));
          rm.addEventListener('click', async () => {
            const res = await runAction('removeRemote', { name: r.name }, {
              confirmMessage: `Remove the remote "${r.name}"? Its remote-tracking branches are deleted too.`,
              confirmLabel: 'Remove',
              success: `Removed ${r.name}.`,
            });
            if (res) renderList();
          });
          const url = r.fetchUrl === r.pushUrl || !r.pushUrl ? r.fetchUrl : `${r.fetchUrl} (fetch)\n${r.pushUrl} (push)`;
          listBox.append(h('div', { class: 'remote-row' }, h('strong', {}, r.name), h('span', { class: 'url' }, url), rm));
        }
      };
      renderList();

      const name = h('input', { type: 'text', placeholder: 'origin', value: (state.data && state.data.remotes.length) ? '' : 'origin', spellcheck: 'false' });
      const url = h('input', { type: 'text', placeholder: 'https://github.com/you/repo.git or git@host:you/repo.git', spellcheck: 'false' });
      const add = h('button', { type: 'button', class: 'btn primary' }, 'Add remote');
      const params = () => ({ name: name.value.trim(), url: url.value.trim() });
      setTip(add, actionTip('addRemote', params));
      add.addEventListener('click', async () => {
        const res = await runAction('addRemote', params(), { success: `Added remote ${params().name}.` });
        if (res) {
          name.value = '';
          url.value = '';
          renderList();
        }
      });
      body.append(
        h('div', { class: 'muted' }, 'Remotes are other copies of this repository you push to and pull from.'),
        listBox,
        h('div', { class: 'field' }, h('label', {}, 'Add a remote'), h('div', { class: 'row' }, name, url, add)),
      );
      name.style.width = '9em';
      url.style.flex = '1';
    },
  });
}

/* ------------------------------------------------------------------ */
/* open / init dialogs (folder picker)                                 */
/* ------------------------------------------------------------------ */

function folderPicker(body, { start }) {
  const pathInput = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: 'Folder path' });
  const go = h('button', { type: 'button', class: 'btn' }, 'Go');
  const up = h('button', { type: 'button', class: 'btn', 'aria-label': 'Parent folder' }, '↑ Up');
  const roots = h('div', { class: 'fs-roots' });
  const list = h('ul', { class: 'fs-list' });
  const status = h('div', { class: 'muted' });
  let listing = null;
  let onChange = () => {};
  setTip(go, infoTip('Go', 'Shows the folder typed in the box.'));
  setTip(up, infoTip('Parent folder', 'Goes up one folder.'));

  async function browse(p) {
    status.textContent = 'Loading…';
    try {
      listing = await api.fs(p);
    } catch (err) {
      status.textContent = err.message;
      return;
    }
    pathInput.value = listing.path;
    status.textContent = listing.isRepo ? 'This folder is a git repository.' : `${listing.folders.length} folders`;
    up.disabled = !listing.parent;
    list.textContent = '';
    for (const f of listing.folders) {
      const li = h('li', { class: 'fs-item' }, h('span', {}, f.isRepo ? '📦' : '📁'), h('span', {}, f.name), f.isRepo ? h('span', { class: 'repo-tag' }, 'git repo') : null);
      li.addEventListener('click', () => {
        for (const x of list.children) x.classList.remove('selected');
        li.classList.add('selected');
        pathInput.value = f.path;
        onChange();
      });
      li.addEventListener('dblclick', () => browse(f.path));
      list.append(li);
    }
    roots.textContent = '';
    const rootBtn = (label, p2) => {
      const b = h('button', { type: 'button', class: 'btn small' }, label);
      b.addEventListener('click', () => browse(p2));
      roots.append(b);
    };
    rootBtn('Home', listing.home);
    for (const r of listing.roots) rootBtn(r, r);
    onChange();
  }

  go.addEventListener('click', () => browse(pathInput.value));
  up.addEventListener('click', () => listing && listing.parent && browse(listing.parent));
  pathInput.addEventListener('input', () => onChange());
  pathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey && pathInput.value && listing && pathInput.value !== listing.path) {
      e.preventDefault();
      browse(pathInput.value);
    }
  });
  body.append(
    h('div', { class: 'fs-path' }, pathInput, go, up),
    roots,
    list,
    status,
  );
  browse(start || '');
  return {
    get value() {
      return pathInput.value.trim();
    },
    get listing() {
      return listing;
    },
    onChange(fn) {
      onChange = fn;
    },
    input: pathInput,
  };
}

function parentDir(p) {
  return p.replace(/[\\/]+[^\\/]+[\\/]*$/, '') || p;
}

async function openRepoDialog() {
  const value = await openDialog({
    title: 'Open repository',
    okLabel: 'Open',
    wide: true,
    build({ body, onSubmit }) {
      body.append(h('div', { class: 'muted' }, 'Pick a folder inside a git repository. Double-click to enter a folder.'));
      const picker = folderPicker(body, { start: state.repo ? parentDir(state.repo) : '' });
      onSubmit(() => picker.value || undefined);
    },
  });
  if (value) openRepo(value);
}

async function initRepoDialog() {
  const values = await openDialog({
    title: 'Initialize new repository',
    okLabel: 'Initialize',
    wide: true,
    build({ body, onSubmit, ok }) {
      body.append(h('div', { class: 'muted' }, 'Choose the parent folder, then optionally a new folder name to create inside it.'));
      const picker = folderPicker(body, { start: state.repo ? parentDir(state.repo) : '' });
      const name = h('input', { type: 'text', placeholder: 'my-project (leave empty to use the folder above)', spellcheck: 'false' });
      const branch = h('input', { type: 'text', placeholder: 'e.g. main (empty = git default)', spellcheck: 'false' });
      body.append(
        h('div', { class: 'grid2' }, h('label', {}, 'New folder'), name, h('label', {}, 'Initial branch'), branch),
      );
      const pre = h('pre', { class: 'cmd-preview' });
      const err = h('div', { class: 'error-text' });
      body.append(h('div', { class: 'muted' }, 'This runs:'), pre, err);
      const target = () => {
        const base = picker.value;
        const n = name.value.trim();
        if (!n) return base;
        const sep = (picker.listing && picker.listing.sep) || '/';
        return base.replace(/[\\/]+$/, '') + sep + n;
      };
      const update = () => {
        const p = previewAction('init', { path: target(), initialBranch: branch.value.trim() || undefined });
        pre.textContent = p.ok ? p.lines.map((l) => '$ ' + l).join('\n') : '—';
        err.textContent = p.ok ? '' : p.error;
        ok.disabled = !p.ok;
        if (picker.listing && picker.listing.isRepo && !name.value.trim() && picker.value === picker.listing.path) {
          err.textContent = 'This folder already is a git repository (git init would only re-initialize it).';
        }
      };
      picker.onChange(update);
      name.addEventListener('input', update);
      branch.addEventListener('input', update);
      update();
      onSubmit(() => ({ path: target(), initialBranch: branch.value.trim() }));
    },
  });
  if (values && values.path) initRepo(values.path, values.initialBranch);
}

function repoMenuItems({ withRefresh = false } = {}) {
  const recent = getRecent();
  const items = [
    { label: 'Open…', tip: noGitTip('Opens a repository from a folder picker.'), run: openRepoDialog },
    { label: 'Initialize…', tip: actionTip('init', { path: '<folder>' }, { desc: 'Creates a new, empty repository in a folder.' }), run: initRepoDialog },
    {
      label: 'Recent',
      disabled: !recent.length,
      // The open repository is listed too, with a check mark, like the current branch.
      submenu: recent.map((p) =>
        p === state.repo
          ? { label: basename(p), checked: true, hint: p.length > 50 ? '…' + p.slice(-48) : p, tip: infoTip('Open now', `This repository is open: ${p}`), run: () => {} }
          : {
              label: basename(p),
              hint: p.length > 50 ? '…' + p.slice(-48) : p,
              tip: readTip([QUERIES.resolve(), QUERIES.status(), QUERIES.remotes()], p),
              run: () => openRepo(p),
            },
      ),
    },
  ];
  if (state.repo) {
    items.push('-');
    if (withRefresh) {
      items.push({
        label: 'Refresh',
        tip: readTip([QUERIES.status(), QUERIES.remotes()], { desc: 'Reloads the file lists, branch and history from disk. Does not contact any remote.' }),
        run: () => refresh(),
      });
    }
    items.push({
      label: 'Copy path',
      tip: noGitTip(`Copies the repository's folder: ${state.repo}`),
      run: async () => (await copyText(state.repo)) && toast('Copied.'),
    });
    items.push(openRemoteItem());
    items.push('-', { label: 'Close', tip: noGitTip('Closes the repository and returns to the start page.'), run: closeRepo });
  }
  return items;
}

function openRepoMenu() {
  showMenuBelow($('repo-btn'), { items: repoMenuItems(), minWidth: 260 });
}

/* ------------------------------------------------------------------ */
/* menu bar (the Win2k theme shows it in place of the toolbar)         */
/* ------------------------------------------------------------------ */

const REMOTE_DESC = {
  fetch: 'Downloads new commits and branches from all remotes. Your files and current branch stay unchanged; Pull afterwards to bring the changes in.',
  pull: 'Downloads new commits from the upstream branch and brings them into your current branch, updating your files.',
  push: 'Uploads your new commits on this branch to the remote. The first push of a new branch also sets its upstream.',
};

const hasRepoData = () => !!(state.repo && state.data && state.data.isRepo);

/** Top-level menus: label, access key (Alt+key) and a builder that returns showMenu options. */
const MENUS = [
  { label: 'Repository', key: 'r', build: () => ({ items: repoMenuItems({ withRefresh: true }), minWidth: 240 }) },
  { label: 'Branch', key: 'b', needsRepo: true, build: () => branchMenu() },
  { label: 'Changes', key: 'c', needsRepo: true, build: () => changesMenu() },
  { label: 'Remote', key: 'm', needsRepo: true, build: () => remoteMenu() },
  { label: 'View', key: 'v', build: () => viewMenu() },
];

const menubar = { open: -1, token: 0, keyboard: false };
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function changesMenu() {
  const staged = filesOf('staged');
  const unstaged = filesOf('unstaged');
  const conflicts = filesOf('conflicts');
  const items = [
    {
      label: 'Stage all',
      disabled: !unstaged.length,
      tip: unstaged.length ? actionTip('stageAll', {}, { desc: 'Adds all changes, including new and deleted files, to the next commit.' }) : noGitTip('Nothing to stage.'),
      run: () => runAction('stageAll'),
    },
    {
      label: 'Unstage all',
      disabled: !staged.length,
      tip: staged.length ? actionTip('unstageAll', {}, { desc: 'Moves every staged file back to the unstaged changes. Your edits stay in the files.' }) : noGitTip('Nothing is staged.'),
      run: () => runAction('unstageAll'),
    },
    {
      label: 'Discard all…',
      disabled: !unstaged.length,
      tip: unstaged.length
        ? actionTip('discard', discardParams(unstaged), { desc: 'Throws away every unstaged change and deletes new (untracked) files.' })
        : noGitTip('Nothing to discard.'),
      run: () => discard(unstaged),
    },
  ];
  if (conflicts.length) {
    const s = { paths: conflicts.map((f) => f.path) };
    items.push({ label: 'Mark all as resolved', tip: actionTip('stage', s, { desc: 'Stages every conflicted file, marking it as resolved.' }), run: () => runAction('stage', s) });
  }
  if (settings.stashTab) items.push(stashAllItem());
  items.push('-');
  items.push({ label: 'Commit', disabled: !canCommit(), tip: commitTip, run: doCommit });
  // No "Amend last commit" here: the commit form's checkbox is always on screen.
  return { items, minWidth: 240 };
}

function remoteMenu() {
  const item = (label, action, success) => ({
    label,
    disabled: !previewAction(action, {}, ctx()).ok,
    tip: actionTip(action, {}, { desc: REMOTE_DESC[action] }),
    run: () => runAction(action, {}, { success }),
  });
  return {
    items: [
      item('Fetch', 'fetch', 'Fetched.'),
      item('Pull', 'pull', 'Pulled.'),
      item('Push', 'push', 'Pushed.'),
      '-',
      {
        label: 'Manage…',
        tip: readTip([QUERIES.remotes()], { desc: 'Shows, adds and removes the remote repositories (for example on GitHub) that this one fetches from and pushes to.' }),
        run: remotesDialog,
      },
    ],
    minWidth: 200,
  };
}

function viewMenu() {
  return {
    items: [
      {
        label: 'Command log',
        toggle: true,
        checked: settings.logVisible,
        tip: noGitTip('Shows or hides the panel that lists every git command GitThing runs, with its output.'),
        run: () => setLogVisible(!settings.logVisible),
      },
      { label: 'Show whitespace', toggle: true, checked: allWhitespaceShown(), tip: noGitTip(WS_DESC), run: toggleWhitespace },
      '-',
      { label: 'Larger code font', hint: `${settings.codeFontSize}px`, tip: noGitTip('Makes the code text larger.'), run: () => changeCodeFont(1) },
      { label: 'Smaller code font', tip: noGitTip('Makes the code text smaller.'), run: () => changeCodeFont(-1) },
      '-',
      { label: 'Settings…', tip: noGitTip('Font sizes, code font, tab size, whitespace markers and theme.'), run: openSettings },
    ],
    minWidth: 220,
  };
}

const menubarTitles = () => [...$('menubar').querySelectorAll('.menubar-item')];
const menuDisabled = (i) => !!MENUS[i].needsRepo && !hasRepoData();
const menubarVisible = () => $('menubar').offsetParent !== null;

function buildMenubar() {
  const bar = $('menubar');
  MENUS.forEach((m, i) => {
    const at = m.label.toLowerCase().indexOf(m.key);
    const title = h(
      'button',
      {
        type: 'button',
        class: 'menubar-item',
        role: 'menuitem',
        'aria-label': m.label,
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'aria-keyshortcuts': `Alt+${m.key.toUpperCase()}`,
      },
      m.label.slice(0, at),
      h('span', { class: 'key' }, m.label[at]),
      m.label.slice(at + 1),
    );
    title.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); // keep the focus where it was, like a desktop menu bar
      if (menubar.open === i || menuDisabled(i)) closeMenu();
      else openMenubarMenu(i);
    });
    title.addEventListener('click', (e) => {
      if (e.detail !== 0) return; // mouse clicks were handled on mousedown; this is Enter or Space
      if (menubar.open === i) closeMenu();
      else openMenubarMenu(i, { keyboard: true });
    });
    title.addEventListener('mouseenter', () => {
      if (menubar.open >= 0 && menubar.open !== i) openMenubarMenu(i);
    });
    bar.append(title);
  });
  bar.addEventListener('mousedown', (e) => {
    if (e.target === bar) closeMenu();
  });
  renderMenubar();
}

/** Grey out the menus that need an open repository. */
function renderMenubar() {
  menubarTitles().forEach((t, i) => t.setAttribute('aria-disabled', menuDisabled(i) ? 'true' : 'false'));
}

function setMenubarOpen(i, keyboard = false) {
  menubar.open = i;
  menubar.keyboard = i >= 0 && keyboard;
  menubarTitles().forEach((t, k) => t.setAttribute('aria-expanded', k === i ? 'true' : 'false'));
  document.documentElement.classList.toggle('show-keys', menubar.keyboard);
}

async function openMenubarMenu(i, { keyboard = false } = {}) {
  if (menuDisabled(i)) return;
  const token = ++menubar.token;
  closeMenu();
  setMenubarOpen(i, keyboard);
  const title = menubarTitles()[i];
  const opts = await MENUS[i].build(title);
  if (token !== menubar.token) return; // another menu was opened meanwhile
  if (!opts) {
    setMenubarOpen(-1);
    return;
  }
  const r = title.getBoundingClientRect();
  showMenu({
    ...opts,
    x: r.left,
    y: r.bottom,
    keepOpenOn: $('menubar'),
    focusFirst: keyboard,
    onClose: () => {
      if (token === menubar.token) setMenubarOpen(-1);
    },
  });
}

/** Alt+letter opens a menu; Left and Right move between open menus. */
function handleMenubarKeys(e) {
  if (e.key === 'Alt') {
    document.documentElement.classList.add('show-keys');
    return;
  }
  if (!menubarVisible()) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    const editable = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]');
    if (IS_MAC && editable) return; // Option+letter types characters on a Mac
    const letter = IS_MAC ? (/^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '') : e.key.toLowerCase();
    const i = MENUS.findIndex((m) => m.key === letter);
    if (i >= 0 && !menuDisabled(i)) {
      e.preventDefault();
      openMenubarMenu(i, { keyboard: true });
    }
    return;
  }
  if (menubar.open >= 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (e.target.matches && e.target.matches('input, textarea')) return; // the branch filter keeps its caret keys
    e.preventDefault();
    const step = e.key === 'ArrowRight' ? 1 : -1;
    let i = menubar.open;
    do i = (i + step + MENUS.length) % MENUS.length;
    while (menuDisabled(i) && i !== menubar.open);
    openMenubarMenu(i, { keyboard: true });
  }
}

/* ------------------------------------------------------------------ */
/* settings, log panel, layout                                         */
/* ------------------------------------------------------------------ */

function updateSettings(patch, { rerender = false } = {}) {
  settings = { ...settings, ...patch };
  saveSettings(settings);
  applySettings(settings);
  if (rerender) renderContent();
}

const allWhitespaceShown = () => settings.showTabs && settings.showEol && settings.showSpaces;
const WS_DESC = 'Shows or hides tabs (→), spaces (·) and line endings (CR / LF) in the code view.';

function toggleWhitespace() {
  const on = !allWhitespaceShown();
  updateSettings({ showTabs: on, showEol: on, showSpaces: on }, { rerender: true });
}

function changeCodeFont(delta) {
  updateSettings({ codeFontSize: Math.max(8, Math.min(36, settings.codeFontSize + delta)) });
}

async function openSettings() {
  const result = await settingsDialog(settings);
  if (result) {
    const needsReload = result.contextLines !== settings.contextLines || result.ignoreWhitespace !== settings.ignoreWhitespace;
    updateSettings(result, { rerender: true });
    applyStashTab();
    if (needsReload) reloadView();
  }
}

function setLogVisible(v) {
  if (settings.logVisible !== v) updateSettings({ logVisible: v });
  $('log-panel').hidden = !v;
  $('log-splitter').hidden = !v;
  $('log-btn').setAttribute('aria-pressed', v ? 'true' : 'false');
  if (v) logPanel && logPanel.scrollToEnd();
}

let logPanel = null;

/* ------------------------------------------------------------------ */
/* wiring                                                              */
/* ------------------------------------------------------------------ */

function wire() {
  buildMenubar();
  $('repo-btn').addEventListener('click', openRepoMenu);
  setTip($('repo-btn'), () =>
    state.repo
      ? { title: 'Repository', desc: 'The open repository. Click to open another one, pick a recent one or close it.', note: state.repo, noCmd: true }
      : { title: 'Open repository', desc: 'Opens a git repository from a folder, or creates a new one.', noCmd: true },
  );
  $('welcome-open').addEventListener('click', openRepoDialog);
  $('welcome-init').addEventListener('click', initRepoDialog);
  setTip($('welcome-init'), actionTip('init', { path: '<folder>' }));

  $('branch-btn').addEventListener('click', openBranchMenu);
  setTip($('branch-btn'), () => {
    const b = state.data && state.data.branch;
    let desc = 'Shows the branch you are on. Click to switch to another branch, or to create or delete one.';
    if (b && b.detached) desc = 'No branch is checked out (detached HEAD). Click to switch to a branch or create one here.';
    else if (b && b.unborn) desc = `You are on ${b.head}, which has no commits yet. Click to see or create branches.`;
    return readTip([QUERIES.branches('local')], { title: 'Current branch', desc })();
  });
  setTip($('sync-info'), () => {
    const b = state.data && state.data.branch;
    if (!b) return null;
    if (b.upstream) {
      return {
        title: `↑ ${b.ahead} to push · ↓ ${b.behind} to pull`,
        desc: `Compared with ${b.upstream}. ↑ counts your commits that are not on the remote yet; ↓ counts commits on the remote that you do not have yet.`,
        note: 'As of the last fetch. Fetch to update these numbers.',
      };
    }
    return { title: 'Not published', desc: 'This branch has no upstream branch on a remote yet. Push once to publish it and start tracking it.' };
  });

  const remoteBtn = (id, action, success) => {
    $(id).addEventListener('click', () => {
      if ($(id).getAttribute('aria-disabled') === 'true') {
        const p = previewAction(action, {}, ctx());
        if (!p.ok) toast(p.error, { type: 'error', timeout: 6000 });
        return;
      }
      runAction(action, {}, { success });
    });
    setTip($(id), actionTip(action, {}, { desc: REMOTE_DESC[action] }));
  };
  remoteBtn('fetch-btn', 'fetch', 'Fetched.');
  remoteBtn('pull-btn', 'pull', 'Pulled.');
  remoteBtn('push-btn', 'push', 'Pushed.');
  $('remotes-btn').addEventListener('click', remotesDialog);
  setTip($('remotes-btn'), readTip([QUERIES.remotes()], {
    title: 'Remotes',
    desc: 'Shows, adds and removes the remote repositories (for example on GitHub) that this one fetches from and pushes to.',
  }));

  $('refresh-btn').addEventListener('click', () => refresh());
  setTip($('refresh-btn'), readTip([QUERIES.status(), QUERIES.remotes()], {
    title: 'Refresh',
    desc: 'Reloads the file lists, branch and history from disk. Does not contact any remote.',
    note: 'GitThing also refreshes when you come back to this window.',
  }));
  $('log-btn').addEventListener('click', () => setLogVisible(!settings.logVisible));
  setTip($('log-btn'), infoTip('Command log', 'Shows or hides the panel that lists every git command GitThing runs, with its output.'));
  $('log-close').addEventListener('click', () => setLogVisible(false));
  $('settings-btn').addEventListener('click', openSettings);
  setTip($('settings-btn'), infoTip('Settings', 'Font sizes, code font, tab size, whitespace markers and theme.'));

  // tabs
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  }

  // stash tab
  const stashList = $('stash-list');
  const stashOf = (e) => {
    const li = e.target.closest('.stash');
    return li ? state.stash.list.find((x) => x.oid === li.dataset.oid) : undefined;
  };
  stashList.addEventListener('click', (e) => {
    const s = stashOf(e);
    if (s) showStash(s.oid);
  });
  stashList.addEventListener('contextmenu', (e) => {
    const s = stashOf(e);
    if (!s) return;
    e.preventDefault();
    showStash(s.oid);
    showStashMenu(s, e.clientX, e.clientY);
  });
  stashList.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const list = state.stash.list;
    const cur = state.view && state.view.kind === 'stash' ? list.findIndex((x) => x.oid === state.view.oid) : -1;
    const next = list[Math.max(0, Math.min(list.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      showStash(next.oid);
      const li = stashList.querySelector(`.stash[data-oid="${next.oid}"]`);
      if (li) li.scrollIntoView({ block: 'nearest' });
    }
  });

  // file lists
  const sections = $('file-sections');
  sections.addEventListener('click', handleFileClick);
  sections.addEventListener('dblclick', handleFileDblClick);
  sections.addEventListener('contextmenu', (e) => {
    const head = e.target.closest('.section-head');
    if (head) {
      e.preventDefault();
      showSectionMenu(head.closest('.file-section').dataset.section, e.clientX, e.clientY);
      return;
    }
    handleFileContextMenu(e);
  });
  for (const list of document.querySelectorAll('.file-list')) list.addEventListener('keydown', handleListKeys);

  // commit box
  $('commit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    doCommit();
  });
  $('commit-msg').addEventListener('input', () => {
    renderCommitBox();
    refreshTip();
    saveDraft();
  });
  $('commit-msg').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      doCommit();
    }
  });
  $('amend-check').addEventListener('change', onAmendToggle);
  setTip($('commit-btn'), commitTip);
  setTip($('amend-check').parentElement, AMEND_TIP);

  // history
  $('graph-since').addEventListener('click', showSinceMenu);
  setTip($('graph-since'), () => {
    const g = state.graph;
    const desc = 'Where the graph begins. It shows only this branch’s own commits from there on. Click to change it.';
    if (!g) return { title: 'Since', desc, noCmd: true };
    return readTip([QUERIES.branchReflog(g.branch), QUERIES.laneLog('HEAD', g.root ? g.root.short : null, 301)], { title: sinceLabel(g), desc })();
  });
  $('history-all').addEventListener('change', () => {
    state.history.all = $('history-all').checked;
    loadHistory(true);
  });
  setTip($('history-all').parentElement, readTip([QUERIES.log({ all: true })], {
    title: 'All branches',
    desc: 'Shows commits from every local and remote branch, not just the current one.',
  }));
  const commitList = $('commit-list');
  commitList.addEventListener('click', (e) => {
    const li = e.target.closest('.commit');
    if (li && li.dataset.hash) showCommit(li.dataset.hash);
  });
  commitList.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('.commit');
    if (!li || !li.dataset.hash) return;
    e.preventDefault();
    const c = state.history.commits.find((x) => x.hash === li.dataset.hash);
    if (c) {
      showCommit(c.hash);
      showCommitMenu(c, e.clientX, e.clientY);
    }
  });
  commitList.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const commits = state.history.commits;
    const cur = state.view && state.view.kind === 'commit' ? commits.findIndex((c) => c.hash === state.view.hash) : -1;
    const next = Math.max(0, Math.min(commits.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)));
    if (commits[next]) {
      showCommit(commits[next].hash);
      const li = commitList.querySelector(`.commit[data-hash="${commits[next].hash}"]`);
      if (li) li.scrollIntoView({ block: 'nearest' });
    }
  });
  commitList.addEventListener('scroll', () => {
    const hist = state.history;
    if (hist.hasMore && !hist.loading && commitList.scrollHeight - commitList.scrollTop - commitList.clientHeight < 200) {
      loadHistory(false);
    }
  });
  $('history-more').querySelector('button').addEventListener('click', () => loadHistory(false));

  // splitters
  makeSplitter($('sidebar-splitter'), {
    axis: 'x',
    min: 200,
    max: () => innerWidth - 300,
    get: () => settings.sidebarWidth,
    set: (v) => {
      settings.sidebarWidth = v;
      document.documentElement.style.setProperty('--sidebar-width', `${v}px`);
    },
    onEnd: () => saveSettings(settings),
  });
  makeSplitter($('log-splitter'), {
    axis: 'y',
    min: 80,
    max: () => innerHeight - 200,
    get: () => settings.logHeight,
    set: (v) => {
      settings.logHeight = v;
      document.documentElement.style.setProperty('--log-height', `${v}px`);
    },
    onEnd: () => saveSettings(settings),
  });

  // global keys
  document.addEventListener('keydown', handleMenubarKeys);
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Alt' && !menubar.keyboard) document.documentElement.classList.remove('show-keys');
  });
  window.addEventListener('blur', () => document.documentElement.classList.remove('show-keys'));

  window.addEventListener('focus', refreshOnFocus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshOnFocus();
  });
  window.addEventListener('beforeunload', saveDraft);
  window.addEventListener('hashchange', () => {
    const p = repoFromHash();
    if (p && p !== state.repo) openRepo(p);
  });
  onBusyChange((n) => {
    $('busy-bar').hidden = n === 0;
    document.body.classList.toggle('busy', n > 0);
    $('sb-main').textContent = n === 0 ? 'Ready' : 'Working…';
  });
}

function reloadView() {
  const v = state.view;
  if (!v) return;
  if (v.kind === 'file') showFile(v.section, v.file, { keepScroll: true });
  else if (v.kind === 'commit') showCommit(v.hash);
  else if (v.kind === 'stash') showStash(v.oid);
}

function switchTab(tab) {
  state.tab = tab;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === tab);
  $('changes-panel').hidden = tab !== 'changes';
  $('history-panel').hidden = tab !== 'history';
  $('stash-panel').hidden = tab !== 'stash';
  if (tab === 'history' && (state.history.key !== historyKey() || !state.history.commits.length)) loadHistory(true);
  if (tab === 'stash') loadStashes();
  // The content pane shows only what belongs to the open tab.
  const TAB_VIEW = { changes: 'file', history: 'commit', stash: 'stash' };
  if (state.view && state.view.kind !== TAB_VIEW[tab]) {
    state.view = null;
    state.viewResult = null;
  }
  renderContent();
  markSelection();
}

function repoFromHash() {
  const m = /(?:^#|&)repo=([^&]*)/.exec(location.hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

async function main() {
  wire();
  applyStashTab();
  try {
    state.info = await api.info();
    // A server from before the stale check doesn't report it at all: it's older still.
    if (state.info.stale || state.info.stale === undefined) toast(RESTART_MESSAGE, { type: 'error' });
  } catch (err) {
    showError(err);
  }
  logPanel = createLogPanel({
    body: $('log-body'),
    readsToggle: $('log-reads'),
    clearBtn: $('log-clear'),
    info: $('log-info'),
    envNote: state.info && state.info.envNote,
  });
  logPanel.setShowReads(settings.logShowReads);
  $('log-reads').addEventListener('change', () => updateSettings({ logShowReads: $('log-reads').checked }));
  setLogVisible(settings.logVisible);

  if (state.info && !state.info.gitVersion) {
    toast('git was not found. Install git and make sure it is on your PATH, then restart GitThing.', { type: 'error' });
  }

  const fromHash = repoFromHash();
  const initial = fromHash || (state.info && state.info.initialRepo) || getRecent()[0];
  renderWelcome();
  showLayout(false);
  if (initial) {
    const opened = await openRepo(initial, { silent: !fromHash && !(state.info && state.info.initialRepo) });
    if (!opened) renderWelcome();
  }
}

main();
