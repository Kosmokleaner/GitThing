// Formatting helpers shared by the server (command log) and the browser
// (tooltips). This module must stay free of Node.js and DOM APIs.

const SAFE_ARG = /^[A-Za-z0-9_\-+=.,/:@%^~]+$/;

/**
 * Quote a single argument so it can be pasted into a shell.
 * Used for display only: GitThing never runs commands through a shell.
 *
 * Single quotes are preferred because they mean "literal" in bash, zsh and
 * PowerShell alike, so Windows paths keep their backslashes as-is. Text
 * containing a single quote falls back to POSIX double quotes.
 * @param {string} arg
 * @returns {string}
 */
export function quoteArg(arg) {
  const s = String(arg);
  if (s === '') return "''";
  if (SAFE_ARG.test(s)) return s;
  if (!s.includes("'")) return `'${s}'`;
  // Inside POSIX double quotes only $ ` " and \ (before those or at the end) are special.
  const escaped = s.replace(/\\(?=["\\$`]|$)/g, '\\\\').replace(/(["$`])/g, '\\$1');
  return `"${escaped}"`;
}

/**
 * Turn an argv array into a readable command line.
 * @param {string[]} argv e.g. ['git', 'add', '--', 'my file.txt']
 * @returns {string}
 */
export function formatCommand(argv) {
  return argv.map(quoteArg).join(' ');
}
