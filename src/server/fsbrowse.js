// Minimal folder browser so you can pick a repository from the web UI
// (browsers cannot hand a full local path to a web page).

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_ENTRIES = 5000;

async function isDir(p) {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Drive letters on Windows, "/" elsewhere. */
export async function listRoots() {
  if (process.platform !== 'win32') return ['/'];
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
  const checks = await Promise.all(letters.map(async (l) => ((await isDir(`${l}:\\`)) ? `${l}:\\` : null)));
  return checks.filter(Boolean);
}

/**
 * List the sub-folders of `dir` (default: home directory).
 * @param {string} [dir]
 */
export async function listFolder(dir) {
  const target = path.resolve(dir && dir.trim() ? dir.trim() : os.homedir());
  let dirents;
  try {
    dirents = await fs.readdir(target, { withFileTypes: true });
  } catch (err) {
    const e = new Error(`Cannot read folder: ${target} (${err.code || err.message})`);
    e.status = err.code === 'ENOENT' ? 404 : 400;
    throw e;
  }

  const folders = [];
  for (const d of dirents.slice(0, MAX_ENTRIES)) {
    const full = path.join(target, d.name);
    if (d.isDirectory() || (d.isSymbolicLink() && (await isDir(full)))) {
      folders.push({ name: d.name, path: full });
    }
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  await Promise.all(
    folders.map(async (f) => {
      f.isRepo = await exists(path.join(f.path, '.git'));
    }),
  );

  const parent = path.dirname(target);
  return {
    path: target,
    parent: parent === target ? null : parent,
    sep: path.sep,
    isRepo: await exists(path.join(target, '.git')),
    folders,
    truncated: dirents.length > MAX_ENTRIES,
    home: os.homedir(),
    roots: await listRoots(),
  };
}
