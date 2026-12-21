// The command that opens a file in the app the system uses for its type.
// Shared so that the server runs what the tooltip shows.
//
// This module must stay free of Node.js and DOM APIs.

import { formatCommand } from './format.js';

/** File types that run as a program or script when opened, instead of opening in an app. */
const RUNS_AS_PROGRAM = new Set([
  'app', 'bat', 'cmd', 'com', 'command', 'cpl', 'exe', 'hta', 'jar', 'js', 'jse', 'lnk',
  'msc', 'msi', 'pif', 'ps1', 'reg', 'scr', 'sh', 'vbe', 'vbs', 'wsf', 'wsh',
]);

/** True if opening this file would run it (GitThing asks first). */
export function runsAsProgram(file) {
  const m = /\.([^./\\]+)$/.exec(file);
  return !!m && RUNS_AS_PROGRAM.has(m[1].toLowerCase());
}

/**
 * How to open a file with the system's default app.
 * On Windows the path is passed in an environment variable, so no character
 * in a file name can change the command; `display` shows the same command
 * with the path written out.
 * @param {string} platform process.platform of the server
 * @param {string} absPath
 * @returns {{ file: string, args: string[], env: object | null, display: string }}
 */
export function openCommand(platform, absPath) {
  if (platform === 'win32') {
    // PowerShell treats the typographic single quotes like ' too; doubling escapes each.
    const literal = "'" + absPath.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q) + "'";
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Item -LiteralPath $env:GITTHING_OPEN'],
      env: { GITTHING_OPEN: absPath },
      display: `powershell -NoProfile -Command "Invoke-Item -LiteralPath ${literal}"`,
    };
  }
  const file = platform === 'darwin' ? 'open' : 'xdg-open';
  return { file, args: [absPath], env: null, display: formatCommand([file, absPath]) };
}
