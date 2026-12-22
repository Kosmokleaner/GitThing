// HTTP server: static files for the web UI plus a small JSON API.
//
// Security model (GitThing can run any git command on your machine):
//  - listens on 127.0.0.1 by default;
//  - rejects requests whose Host header is not the server itself, which
//    blocks DNS-rebinding attacks;
//  - API calls must send the "X-GitThing: 1" header. Browsers do not let
//    other websites add custom headers to cross-origin requests without a
//    CORS preflight, which this server never approves, so foreign pages
//    cannot trigger actions (CSRF);
//  - a present Origin header must match the server's own origin.

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFolder } from './fsbrowse.js';
import { CommandLog, ENV_NOTE, createGitRunner } from './git.js';
import { createLauncher } from './launch.js';
import { UserError, createRepoService } from './repo.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(HERE, '../../public');
const SHARED_DIR = path.resolve(HERE, '../shared');
const MAX_BODY = 5 * 1024 * 1024;

/** Newest change time of GitThing's own server code, to notice an update while it runs. */
async function codeStamp() {
  let newest = 0;
  for (const dir of [HERE, SHARED_DIR]) {
    for (const name of await fs.readdir(dir)) {
      if (name.endsWith('.js')) newest = Math.max(newest, (await fs.stat(path.join(dir, name))).mtimeMs);
    }
  }
  return newest;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Create the request handler and supporting services.
 * @param {object} options
 * @param {string} [options.initialRepo] Repository to open on first load.
 * @param {string} [options.version]
 * @param {string} [options.gitBin]
 * @param {string[]} [options.extraHosts] Additional allowed Host names.
 * @param {Function} [options.openPath] Replaces the default-app launcher (for tests).
 */
export function createApp(options = {}) {
  const log = new CommandLog(1000);
  const runGit = createGitRunner({ log, gitBin: options.gitBin || 'git' });
  const repo = createRepoService({ runGit, openPath: options.openPath || createLauncher({ log }) });
  const startStamp = codeStamp().catch(() => 0);
  const sseClients = new Set();
  let allowedHosts = null; // filled in once the port is known

  const broadcast = (type, entry) => {
    const data = `event: ${type}\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const res of sseClients) res.write(data);
  };
  log.on('start', (e) => broadcast('start', e));
  log.on('end', (e) => broadcast('end', e));

  function setPort(port, host) {
    const names = new Set([...LOOPBACK_NAMES, ...(options.extraHosts || [])]);
    if (host && host !== '0.0.0.0' && host !== '::') names.add(host.includes(':') ? `[${host}]` : host);
    allowedHosts = new Set([...names].map((n) => `${n}:${port}`.toLowerCase()));
  }

  function hostAllowed(req) {
    if (!allowedHosts) return true;
    return allowedHosts.has(String(req.headers.host || '').toLowerCase());
  }

  function originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin || origin === 'null') return !origin;
    try {
      const u = new URL(origin);
      return (u.protocol === 'http:' || u.protocol === 'https:') && hostAllowed({ headers: { host: u.host } });
    } catch {
      return false;
    }
  }

  async function handler(req, res) {
    try {
      if (!hostAllowed(req)) {
        return sendJson(res, 403, { error: 'Forbidden host header.' });
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
      return await serveStatic(req, res, url.pathname);
    } catch (err) {
      const status = err.status || (err instanceof UserError ? 400 : err.name === 'GitError' ? 422 : 500);
      if (status >= 500) console.error(err);
      if (!res.headersSent) sendJson(res, status, { error: err.message || String(err) });
      else res.end();
    }
  }

  async function handleApi(req, res, url) {
    if (!originAllowed(req)) return sendJson(res, 403, { error: 'Forbidden origin.' });
    const route = `${req.method} ${url.pathname}`;
    const q = url.searchParams;

    // EventSource cannot send custom headers; it is read-only and, without
    // CORS headers, unreadable for other origins.
    if (route === 'GET /api/events') return openEvents(req, res);

    if (req.headers['x-gitthing'] !== '1') {
      return sendJson(res, 403, { error: 'Missing X-GitThing header.' });
    }

    switch (route) {
      case 'GET /api/info':
        return sendJson(res, 200, {
          name: 'GitThing',
          version: options.version || '0.0.0',
          initialRepo: options.initialRepo || null,
          platform: process.platform,
          pathSep: path.sep,
          envNote: ENV_NOTE,
          gitVersion: await gitVersion(),
          // The code on disk changed since the server started: it needs a restart.
          stale: (await codeStamp().catch(() => 0)) > (await startStamp),
        });
      case 'GET /api/state':
        return sendJson(res, 200, await repo.getState(q.get('repo')));
      case 'GET /api/branches':
        return sendJson(res, 200, await repo.getBranches(q.get('repo'), q.get('scope')));
      case 'GET /api/log':
        return sendJson(
          res,
          200,
          await repo.getLog(q.get('repo'), { limit: q.get('limit'), skip: q.get('skip'), all: q.get('all') === '1' }),
        );
      case 'GET /api/commit':
        return sendJson(res, 200, await repo.getCommit(q.get('repo'), q.get('hash'), { context: q.get('context') }));
      case 'GET /api/graph':
        return sendJson(res, 200, await repo.getGraph(q.get('repo'), { root: q.get('root') || undefined, all: q.get('all') === '1' }));
      case 'GET /api/stashes':
        return sendJson(res, 200, await repo.getStashes(q.get('repo')));
      case 'GET /api/stash':
        return sendJson(res, 200, await repo.getStash(q.get('repo'), q.get('oid'), { context: q.get('context') }));
      case 'GET /api/diff':
        return sendJson(
          res,
          200,
          await repo.getDiff(q.get('repo'), {
            path: q.get('path'),
            origPath: q.get('origPath') || undefined,
            mode: q.get('mode') || undefined,
            context: q.get('context'),
            ignoreWhitespace: q.get('ignoreWhitespace') === '1',
          }),
        );
      case 'GET /api/last-message':
        return sendJson(res, 200, await repo.getLastMessage(q.get('repo')));
      case 'GET /api/commands':
        return sendJson(res, 200, { entries: log.recent(Number(q.get('n')) || 200) });
      case 'GET /api/fs':
        return sendJson(res, 200, await listFolder(q.get('path') || ''));
      case 'POST /api/open': {
        const body = await readJson(req);
        return sendJson(res, 200, await repo.openFile(body.repo, body.path));
      }
      case 'POST /api/action': {
        const body = await readJson(req);
        const result = await repo.runAction(body.repo, body.action, body.params);
        return sendJson(res, result.ok ? 200 : 422, result);
      }
      default:
        return sendJson(res, 404, { error: `Unknown endpoint: ${route}` });
    }
  }

  let cachedGitVersion = null;
  async function gitVersion() {
    if (cachedGitVersion) return cachedGitVersion;
    const r = await runGit(['--version'], { cwd: process.cwd() });
    cachedGitVersion = r.ok ? r.stdout.trim() : null;
    return cachedGitVersion;
  }

  function openEvents(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write(`event: backlog\ndata: ${JSON.stringify(log.recent(300))}\n\n`);
    sseClients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    let base = PUBLIC_DIR;
    if (rel === '/') rel = '/index.html';
    if (rel.startsWith('/shared/')) {
      base = SHARED_DIR;
      rel = rel.slice('/shared'.length);
    }
    const file = path.resolve(base, '.' + rel);
    if (file !== base && !file.startsWith(base + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
    let data;
    try {
      data = await fs.readFile(file);
    } catch {
      return sendJson(res, 404, { error: 'Not found' });
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  function closeEvents() {
    for (const res of sseClients) res.end();
    sseClients.clear();
  }

  return { handler, setPort, log, repo, closeEvents };
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '');
    if (!type.startsWith('application/json')) {
      reject(new UserError('Expected application/json body.', 415));
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new UserError('Request body too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new UserError('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Start listening. With `port: 0` a free port is chosen. When `port` is
 * taken and `strictPort` is false, the next ports are tried.
 * @returns {Promise<{ server: http.Server, port: number, url: string, app: object, close: () => Promise<void> }>}
 */
export async function startServer({ port = 4711, host = '127.0.0.1', strictPort = false, ...appOptions } = {}) {
  const app = createApp(appOptions);
  const server = http.createServer(app.handler);
  server.keepAliveTimeout = 5000;

  const tryListen = (p) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, host);
    });

  let attempt = port;
  for (let i = 0; ; i++) {
    try {
      await tryListen(attempt);
      break;
    } catch (err) {
      if (err.code === 'EADDRINUSE' && !strictPort && port !== 0 && i < 20) {
        attempt++;
        continue;
      }
      throw err;
    }
  }

  const actualPort = server.address().port;
  app.setPort(actualPort, host);
  const displayHost = host === '0.0.0.0' || host === '::' || host === '127.0.0.1' ? '127.0.0.1' : host;
  const url = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${actualPort}/`;

  const close = () =>
    new Promise((resolve) => {
      app.closeEvents();
      server.close(() => resolve());
      server.closeAllConnections?.();
    });

  return { server, port: actualPort, url, app, close };
}
