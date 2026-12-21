// The command log panel: shows every git command the server runs, live.

import { connectEvents } from './api.js';
import { copyText, h, setTip, showMenu, toast } from './ui.js';

const MAX_ROWS = 1000;

export function createLogPanel({ body, readsToggle, clearBtn, info, envNote }) {
  const rows = new Map(); // id -> { row, out, entry }
  let clearedBefore = 0;

  if (envNote) setTip(info, () => ({ title: 'How GitThing runs git', desc: envNote }));

  const atBottom = () => body.scrollHeight - body.scrollTop - body.clientHeight < 30;

  function stateIcon(status) {
    return status === 'ok' ? '✓' : status === 'error' ? '✗' : '…';
  }

  function stateName(e) {
    if (e.status === 'ok') return 'Succeeded';
    if (e.status === 'error') return e.code !== undefined ? `Failed (exit code ${e.code})` : 'Failed';
    return 'Running';
  }

  function metaText(e) {
    if (e.status === 'running') return 'running';
    const parts = [];
    if (typeof e.ms === 'number') parts.push(`${e.ms} ms`);
    if (e.code !== undefined && e.code !== 0) parts.push(`exit ${e.code}`);
    return parts.join(' · ');
  }

  function fill(rec) {
    const e = rec.entry;
    rec.row.className = `log-entry ${e.status} ${e.kind}`;
    const st = rec.row.querySelector('.state');
    st.textContent = stateIcon(e.status);
    st.title = stateName(e);
    rec.row.querySelector('.meta').textContent = metaText(e);
    if (rec.out) renderOutput(rec);
  }

  function renderOutput(rec) {
    const e = rec.entry;
    rec.out.textContent = '';
    rec.out.className = `log-out ${e.kind}`;
    if (e.cwd) rec.out.append(h('div', { class: 'muted' }, `cwd: ${e.cwd}`));
    if (e.status === 'running') rec.out.append(h('div', { class: 'muted' }, 'Running…'));
    if (e.stdout) rec.out.append(h('div', {}, e.stdout));
    if (e.stderr) rec.out.append(h('div', { class: 'stderr' }, e.stderr));
    if (e.status !== 'running' && !e.stdout && !e.stderr) rec.out.append(h('div', { class: 'muted' }, '(no output)'));
  }

  function add(entry) {
    if (entry.id <= clearedBefore || rows.has(entry.id)) {
      if (rows.has(entry.id)) update(entry);
      return;
    }
    const stick = atBottom();
    const time = new Date(entry.time).toLocaleTimeString();
    const row = h(
      'div',
      { class: 'log-entry', title: entry.cwd ? `in ${entry.cwd}` : null },
      h('span', { class: 't' }, time),
      h('span', { class: 'state' }),
      h('span', { class: 'cmd' }, '$ ' + entry.display),
      h('span', { class: 'meta' }),
    );
    const rec = { row, out: null, entry };
    row.addEventListener('click', () => {
      if (rec.out) {
        rec.out.remove();
        rec.out = null;
      } else {
        rec.out = h('div');
        renderOutput(rec);
        row.after(rec.out);
      }
    });
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      showMenu({
        x: ev.clientX,
        y: ev.clientY,
        items: [
          {
            label: 'Copy command',
            tip: () => ({ desc: 'Copies the command line to the clipboard.', noCmd: true }),
            run: async () => (await copyText(entry.display)) && toast('Copied command.'),
          },
          {
            label: 'Copy output',
            tip: () => ({ desc: 'Copies stdout and stderr to the clipboard.', noCmd: true }),
            run: async () =>
              (await copyText([rec.entry.stdout, rec.entry.stderr].filter(Boolean).join('\n'))) && toast('Copied output.'),
          },
        ],
      });
    });
    rows.set(entry.id, rec);
    body.append(row);
    fill(rec);
    while (rows.size > MAX_ROWS) {
      const [firstId, first] = rows.entries().next().value;
      first.row.remove();
      if (first.out) first.out.remove();
      rows.delete(firstId);
    }
    if (stick) body.scrollTop = body.scrollHeight;
  }

  function update(entry) {
    const rec = rows.get(entry.id);
    if (!rec) return add(entry);
    rec.entry = entry;
    fill(rec);
  }

  readsToggle.addEventListener('change', () => body.classList.toggle('hide-reads', !readsToggle.checked));
  clearBtn.addEventListener('click', () => {
    for (const id of rows.keys()) clearedBefore = Math.max(clearedBefore, id);
    rows.clear();
    body.textContent = '';
  });
  setTip(clearBtn, () => ({ title: 'Clear', desc: 'Empties this list. The repository is not touched.', noCmd: true }));
  setTip(readsToggle.parentElement, () => ({
    title: 'Read-only commands',
    desc: 'Also list commands that only read, such as git status. Turn off to see only commands that change something.',
    noCmd: true,
  }));

  let lostConnection = false;
  connectEvents({
    backlog: (entries) => entries.forEach(add),
    start: add,
    end: update,
    status: (ok) => {
      if (!ok && !lostConnection) {
        lostConnection = true;
        toast('Lost connection to the GitThing server. Retrying…', { type: 'error', timeout: 6000 });
      } else if (ok && lostConnection) {
        lostConnection = false;
        toast('Reconnected to the GitThing server.');
      }
    },
  });

  return {
    setShowReads(v) {
      readsToggle.checked = v;
      body.classList.toggle('hide-reads', !v);
    },
    scrollToEnd() {
      body.scrollTop = body.scrollHeight;
    },
  };
}
