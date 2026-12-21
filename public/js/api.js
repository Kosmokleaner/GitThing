// Thin client for the GitThing server API.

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
  if (!res.ok) {
    throw new ApiError((data && data.error) || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}

export const api = {
  info: () => request('GET', '/api/info'),
  state: (repo) => request('GET', '/api/state', { query: { repo } }),
  branches: (repo) => request('GET', '/api/branches', { query: { repo } }),
  log: (repo, opts = {}) => request('GET', '/api/log', { query: { repo, ...opts } }),
  commit: (repo, hash, opts = {}) => request('GET', '/api/commit', { query: { repo, hash, ...opts } }),
  diff: (repo, opts) => request('GET', '/api/diff', { query: { repo, ...opts } }),
  lastMessage: (repo) => request('GET', '/api/last-message', { query: { repo } }),
  fs: (path) => request('GET', '/api/fs', { query: { path } }),
  commands: () => request('GET', '/api/commands'),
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
