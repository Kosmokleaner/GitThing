// Runs git as a child process (never through a shell) and records every
// invocation in an in-memory command log that the web UI can display.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { formatCommand } from '../shared/format.js';

const LOG_OUTPUT_LIMIT = 16 * 1024; // chars of stdout/stderr kept per log entry
const DEFAULT_MAX_OUTPUT = 32 * 1024 * 1024; // bytes collected from stdout

/** Ring buffer of executed commands that emits 'start' and 'end' events. */
export class CommandLog extends EventEmitter {
  constructor(limit = 500) {
    super();
    this.limit = limit;
    this.entries = [];
    this.nextId = 1;
  }

  start(fields) {
    const entry = { id: this.nextId++, time: new Date().toISOString(), status: 'running', ...fields };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
    this.emit('start', entry);
    return entry;
  }

  end(entry, fields) {
    Object.assign(entry, fields);
    this.emit('end', entry);
  }

  recent(n = 200) {
    return this.entries.slice(-n);
  }
}

/**
 * Settings GitThing applies to every git call. They live in the environment
 * so the displayed commands stay identical to what you would type yourself.
 *  - GIT_TERMINAL_PROMPT=0: fail instead of hanging on a username prompt.
 *  - GIT_LITERAL_PATHSPECS=1: file names like "a[1].txt" are not globs.
 *    Not for git stash (literalPathspecs: false): since about git 2.4x,
 *    "stash push --include-untracked" cleans up the untracked files with an
 *    internal pathspec that this setting breaks, so they stayed in the folder
 *    as well as in the stash. Stash commands mark file names with
 *    ":(literal)" themselves (see literalPathspec in actions.js).
 *  - core.quotepath=false, color.ui=never: plain UTF-8 output without colors.
 */
export function gitEnv(base = process.env, { readOnly = false, literalPathspecs = true } = {}) {
  const env = { ...base };
  env.GIT_TERMINAL_PROMPT = '0';
  if (literalPathspecs) env.GIT_LITERAL_PATHSPECS = '1';
  else delete env.GIT_LITERAL_PATHSPECS;
  if (readOnly) env.GIT_OPTIONAL_LOCKS = '0';
  const extra = [
    ['core.quotepath', 'false'],
    ['color.ui', 'never'],
  ];
  let count = Number.parseInt(env.GIT_CONFIG_COUNT || '0', 10) || 0;
  for (const [key, value] of extra) {
    env[`GIT_CONFIG_KEY_${count}`] = key;
    env[`GIT_CONFIG_VALUE_${count}`] = value;
    count++;
  }
  env.GIT_CONFIG_COUNT = String(count);
  return env;
}

export const ENV_NOTE =
  'GitThing runs git without a shell, with GIT_TERMINAL_PROMPT=0, GIT_LITERAL_PATHSPECS=1 (not for git stash), ' +
  'core.quotepath=false and color.ui=never set through the environment.';

function clip(s) {
  return s.length > LOG_OUTPUT_LIMIT ? s.slice(0, LOG_OUTPUT_LIMIT) + '\n… (output truncated in log)' : s;
}

/**
 * Create a git runner bound to a command log.
 * @param {{ log: CommandLog, gitBin?: string, env?: object }} options
 */
export function createGitRunner({ log, gitBin = 'git', env = process.env }) {
  /**
   * Run git and resolve with its result. Never rejects for a non-zero exit.
   * @param {string[]} args
   * @param {object} opts
   * @param {string} opts.cwd
   * @param {'read'|'write'} [opts.kind]
   * @param {number[]} [opts.allowExit]
   * @param {number} [opts.timeoutMs]
   * @param {number} [opts.maxOutput]
   * @param {string} [opts.stdin]
   * @param {boolean} [opts.literalPathspecs=true] false: run without GIT_LITERAL_PATHSPECS (see gitEnv).
   */
  return function runGit(args, opts) {
    const { cwd, kind = 'read', allowExit = [0], timeoutMs = 60_000, maxOutput = DEFAULT_MAX_OUTPUT, stdin, literalPathspecs = true } =
      opts;
    const entry = log
      ? log.start({ cwd, kind, argv: ['git', ...args], display: formatCommand(['git', ...args]) })
      : null;
    const started = Date.now();

    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(gitBin, args, {
          cwd,
          env: gitEnv(env, { readOnly: kind === 'read', literalPathspecs }),
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        finish(-1, Buffer.alloc(0), Buffer.from(String(err.message)), false, false);
        return;
      }

      const out = [];
      const err = [];
      let outBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        if (outBytes >= maxOutput) {
          truncated = true;
          return;
        }
        const room = maxOutput - outBytes;
        if (chunk.length > room) {
          out.push(chunk.subarray(0, room));
          outBytes += room;
          truncated = true;
        } else {
          out.push(chunk);
          outBytes += chunk.length;
        }
      });
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', (e) => {
        clearTimeout(timer);
        const msg =
          e.code === 'ENOENT'
            ? `Could not start "${gitBin}". Is git installed and on your PATH? (cwd: ${cwd})`
            : e.message;
        finish(-1, Buffer.alloc(0), Buffer.from(msg), false, false);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        finish(code ?? -1, Buffer.concat(out), Buffer.concat(err), truncated, timedOut);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(stdin ?? '');

      function finish(code, stdoutBuf, stderrBuf, isTruncated, isTimedOut) {
        if (settled) return;
        settled = true;
        const stdout = stdoutBuf.toString('utf8');
        let stderr = stderrBuf.toString('utf8');
        if (isTimedOut) stderr += `\nGitThing: command timed out after ${Math.round(timeoutMs / 1000)}s.`;
        const ok = !isTimedOut && allowExit.includes(code);
        const result = { ok, code, stdout, stderr, truncated: isTruncated, ms: Date.now() - started };
        if (entry) {
          log.end(entry, {
            status: ok ? 'ok' : 'error',
            code,
            ms: result.ms,
            stdout: clip(stdout),
            stderr: clip(stderr),
          });
        }
        resolve(result);
      }
    });
  };
}

/** Error carrying the failed git result, so the UI can show stderr. */
export class GitError extends Error {
  constructor(result, display) {
    const text = (result.stderr || result.stdout || '').trim().slice(0, 4000);
    super(text || `${display} failed with exit code ${result.code}`);
    this.name = 'GitError';
    this.result = result;
  }
}
