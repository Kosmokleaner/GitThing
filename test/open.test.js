import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openCommand, runsAsProgram } from '../src/shared/open.js';

test('openCommand uses the system opener for each platform', () => {
  assert.deepEqual(openCommand('darwin', '/Users/me/a b.txt'), {
    file: 'open',
    args: ['/Users/me/a b.txt'],
    env: null,
    display: "open '/Users/me/a b.txt'",
  });
  const linux = openCommand('linux', '/home/me/x.png');
  assert.equal(linux.file, 'xdg-open');
  assert.deepEqual(linux.args, ['/home/me/x.png']);
});

test('openCommand on Windows passes the path outside the command', () => {
  const c = openCommand('win32', "C:\\Repo\\it's ’quoted’ $HOME.txt");
  assert.equal(c.file, 'powershell.exe');
  // The command itself never contains the path, whatever characters it has.
  assert.equal(c.args.at(-1), 'Invoke-Item -LiteralPath $env:GITTHING_OPEN');
  assert.equal(c.env.GITTHING_OPEN, "C:\\Repo\\it's ’quoted’ $HOME.txt");
  // The displayed command escapes each kind of single quote by doubling it.
  assert.equal(c.display, `powershell -NoProfile -Command "Invoke-Item -LiteralPath 'C:\\Repo\\it''s ’’quoted’’ $HOME.txt'"`);
});

test('runsAsProgram flags files that run when opened', () => {
  for (const f of ['setup.EXE', 'tools/run.bat', 'build.ps1', 'x.js', 'a.b/install.sh']) assert.equal(runsAsProgram(f), true, f);
  for (const f of ['README.md', 'logo.png', 'exe', 'notes.txt', 'dir.exe/readme']) assert.equal(runsAsProgram(f), false, f);
});
