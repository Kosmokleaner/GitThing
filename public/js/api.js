// Thin client for the GitThing server API.

/** Shown when the page is newer than the server that serves it. */
export const RESTART_MESSAGE =
  'GitThing was updated, but its server still runs the old version. Restart GitThing (close its window and start it again), then reload this page.';

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

const listeners = new Set();
let inflight = 0;

/** Subscribe to the number of running write requests (for the busy bar). */
export function onBusyChange(fn) {
  listeners.add(fn);
}
function setBusy(delta) {
  inflight += delta;
  for (const fn of listeners) fn(inflight);
}

async function request(method, path, { query, body } = {}) {
  const url = new URL(path, location.origin);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== false) url.searchParams.set(k, v === true ? '1' : String(v));
    }
  }
  const headers = { 'X-GitThing': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch (err) {
    throw new ApiError('Cannot reach the GitThing server. Is it still running?', 0, null);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (data && ((res.status === 404 && /^Unknown endpoint/.test(data.error || '')) || (res.status === 400 && /^Unknown action:/.test(data.error || '')))) {
    // The page asks for something the running server doesn't have yet: the
    // page files are read fresh from disk, the server code only at its start.
    throw new ApiError(RESTART_MESSAGE, res.status, data);
  }
  if (!res.ok) {
    throw new ApiError((data && data.error) || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}

export const api = {
  info: () => request('GET', '/api/info'),
  state: (repo) => request('GET', '/api/state', { query: { repo } }),
  /** scope: 'local', 'remote', or omitted for both. */
  branches: (repo, scope) => request('GET', '/api/branches', { query: { repo, scope } }),
  log: (repo, opts = {}) => request('GET', '/api/log', { query: { repo, ...opts } }),
  commit: (repo, hash, opts = {}) => request('GET', '/api/commit', { query: { repo, hash, ...opts } }),
  stashes: (repo) => request('GET', '/api/stashes', { query: { repo } }),
  graph: (repo, opts = {}) => request('GET', '/api/graph', { query: { repo, ...opts } }),
  stash: (repo, oid, opts = {}) => request('GET', '/api/stash', { query: { repo, oid, ...opts } }),
  diff: (repo, opts) => request('GET', '/api/diff', { query: { repo, ...opts } }),
  lastMessage: (repo) => request('GET', '/api/last-message', { query: { repo } }),
  fs: (path) => request('GET', '/api/fs', { query: { path } }),
  commands: () => request('GET', '/api/commands'),
  /** Open a working-tree file in the system's default app for its type. */
  open: (repo, path) => request('POST', '/api/open', { body: { repo, path } }),
  async action(repo, action, params) {
    setBusy(1);
    try {
      return await request('POST', '/api/action', { body: { repo, action, params } });
    } finally {
      setBusy(-1);
    }
  },
};

/**
 * Live command log via Server-Sent Events.
 * @param {{ backlog: Function, start: Function, end: Function, status?: Function }} handlers
 */
export function connectEvents(handlers) {
  const es = new EventSource('/api/events');
  es.addEventListener('backlog', (e) => handlers.backlog(JSON.parse(e.data)));
  es.addEventListener('start', (e) => handlers.start(JSON.parse(e.data)));
  es.addEventListener('end', (e) => handlers.end(JSON.parse(e.data)));
  es.addEventListener('open', () => handlers.status && handlers.status(true));
  es.addEventListener('error', () => handlers.status && handlers.status(false));
  return es;
}
