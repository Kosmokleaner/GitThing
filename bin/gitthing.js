#!/usr/bin/env node
// GitThing command line entry point.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const HELP = `GitThing ${pkg.version} - a simple local git client in your browser

Usage: gitthing [options] [repository]

  repository           Folder to open (default: the current folder, if it is a repository)

Options:
  -p, --port <n>       Port to listen on (default: 4711; the next free port is used if taken)
      --host <addr>    Address to bind (default: 127.0.0.1). Binding to anything other
                       than loopback exposes your repositories to your network.
      --no-open        Do not open a browser window
      --git <path>     git executable to use (default: git on your PATH)
  -h, --help           Show this help
  -v, --version        Show the version
`;

function parseArgs(argv) {
  const opts = { port: 4711, strictPort: false, host: '127.0.0.1', open: true, repo: null, git: 'git' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '-h' || a === '--help') {
      process.stdout.write(HELP);
      process.exit(0);
    } else if (a === '-v' || a === '--version') {
      process.stdout.write(pkg.version + '\n');
      process.exit(0);
    } else if (a === '-p' || a === '--port') {
      opts.port = Number(next());
      opts.strictPort = true;
      if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) fail('Invalid port');
    } else if (a === '--host') {
      opts.host = next();
    } else if (a === '--no-open') {
      opts.open = false;
    } else if (a === '--git') {
      opts.git = next();
    } else if (a.startsWith('-')) {
      fail(`Unknown option: ${a}\n\n${HELP}`);
    } else {
      opts.repo = path.resolve(a);
    }
  }
  return opts;
}

function fail(msg) {
  process.stderr.write(`gitthing: ${msg}\n`);
  process.exit(2);
}

function openBrowser(url) {
  const cmd =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', `"${url}"`]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd[0], cmd[1], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening the browser is a convenience only.
  }
}

const opts = parseArgs(process.argv.slice(2));
const initialRepo = opts.repo || (fs.existsSync(path.join(process.cwd(), '.git')) ? process.cwd() : null);

const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(opts.host);
if (!isLoopback) {
  process.stderr.write(
    `\nWARNING: listening on ${opts.host}. Anyone who can reach this address can run git\n` +
      'commands in your repositories. Only do this on a network you trust.\n\n',
  );
}

const { url, close } = await startServer({
  port: opts.port,
  strictPort: opts.strictPort,
  host: opts.host,
  initialRepo,
  version: pkg.version,
  gitBin: opts.git,
});

// The page asks the server for initialRepo, so the URL stays plain.
process.stdout.write(`GitThing ${pkg.version} running at ${url}\n`);
if (initialRepo) process.stdout.write(`Repository: ${initialRepo}\n`);
process.stdout.write('Press Ctrl+C to stop.\n');
if (opts.open) openBrowser(url);

const shutdown = async () => {
  process.stdout.write('\nStopping GitThing…\n');
  await close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
