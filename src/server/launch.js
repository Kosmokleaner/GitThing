// Opens files in the system's default app, and records it in the command log
// like a git command.

import { spawn } from 'node:child_process';
import { openCommand } from '../shared/open.js';

/** An opener still running after this long has started the app; GitThing stops waiting. */
const WAIT_MS = 10_000;

/**
 * @param {{ log?: import('./git.js').CommandLog, platform?: string }} deps
 * @returns {(cwd: string, absPath: string) => Promise<{ ok: boolean, code: number | null, stderr: string }>}
 */
export function createLauncher({ log, platform = process.platform } = {}) {
  return function openPath(cwd, absPath) {
    const cmd = openCommand(platform, absPath);
    const entry = log ? log.start({ cwd, kind: 'open', argv: [cmd.file, ...cmd.args], display: cmd.display }) : null;
    const started = Date.now();
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const done = (ok, code, stderr) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (entry) log.end(entry, { status: ok ? 'ok' : 'error', code, ms: Date.now() - started, stdout: '', stderr });
        resolve({ ok, code, stderr });
      };
      let child;
      try {
        child = spawn(cmd.file, cmd.args, {
          cwd,
          env: cmd.env ? { ...process.env, ...cmd.env } : process.env,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          detached: platform !== 'win32',
        });
      } catch (err) {
        done(false, -1, String(err.message));
        return;
      }
      const err = [];
      timer = setTimeout(() => {
        child.unref();
        child.stderr.destroy();
        done(true, null, '');
      }, WAIT_MS);
      child.stderr.on('data', (c) => err.push(c));
      child.on('error', (e) =>
        done(
          false,
          -1,
          e.code === 'ENOENT'
            ? `Could not start "${cmd.file}".${cmd.file === 'xdg-open' ? ' Is xdg-utils installed?' : ''}`
            : e.message,
        ),
      );
      child.on('close', (code) => done(code === 0, code, Buffer.concat(err).toString('utf8').trim()));
    });
  };
}
