<p align="center">
  <img src="public/img/logo-64.png" alt="GitThing logo" width="64" height="64">
</p>

# GitThing

<img width="1067" height="538" alt="image" src="https://github.com/user-attachments/assets/94414308-a755-4604-8539-682e9018fb17" />
This shows the Win2k theme, there are 2 themes, each in dark and bright.

---

A simple git client that runs locally and opens in your browser. It browses and
changes the repositories on your own machine and shows the exact git command
behind every action.

- **No dependencies, no build step.** You need Node.js and git, nothing else.
  Unzip or clone the folder and run it.
- **Runs on any OS**: Windows, macOS and Linux, in Chrome, Edge or Safari.
- **Shows what it runs.** Hover over any context-menu item or button to see
  the git command it triggers, and open the command log to watch every
  command live, with its output.

## Features

- Open an existing repository with a folder picker, or initialize a new one
  (optionally with an initial branch name).
- See the current branch, how far it is ahead of or behind its upstream, and
  any merge or rebase in progress.
- Lists of staged changes, unstaged changes, untracked files and merge
  conflicts, with Modified / Added / Deleted / Renamed / Untracked status.
- Stage, unstage and discard: per file, for several selected files, or all at once.
- Unified diffs with line numbers for unstaged, staged and untracked files.
- Commit, amend the last commit, and draft messages that survive a page reload.
- Branches: switch, create (also from any commit), delete, and check out
  remote branches as tracking branches. The Branch menu lists local
  branches; remote ones load only when you open Branch › Remote ► or search
  them in the menu's filter box, so repositories with thousands of branches
  stay quick.
- Remotes: add and remove them. Fetch, pull and push (the first push of a
  branch sets its upstream automatically). Repository › Open remote opens
  the remote's web page (GitHub, also self-hosted, GitLab, Gitea, Bitbucket).
- Right-click a file › Open opens it in your system's default app for its
  type. Programs and scripts (`.exe`, `.bat`, `.ps1`, `.sh`, …) ask before
  they run.
- History: a commit list (current branch or all branches) with branch and tag
  labels, and the full commit details and diff.
- Commit graph, kept simple: on a feature branch, History shows only the
  branch's own commits, down to the commit it was made at (from git's
  reflog, or where it splits from the default branch). Commits already on
  the remote are squares, the others circles, so the graph reads without
  telling the colors apart; a legend sits below it. The "Since" button, or
  right-click a commit › Start the graph here, picks another start; it's
  remembered per branch. On the default branch, History shows the commits
  to push and to pull as two lanes down to where they split.
- Stash (can be turned off in Settings): right-click files in the
  Changes tab › Stash… sets just those files aside, untracked ones
  included; Stash all… (section right-click menu, or Changes › Stash all…)
  sets everything aside. The Stash tab lists the stashes with their diffs
  and applies, pops or drops them (right-click a stash). Staged deletions
  and renames can only be stashed with Stash all….
- Command log panel: every git command with its time, duration, exit code,
  stdout and stderr.
- Diffs highlight the changed words within a changed line and show the
  rest of the line a little fainter (can be turned off in Settings). Binary
  files show their size before and after.
- Settings: UI and code font size, code font, tab size, show tabs (→),
  spaces (·) and line endings (CR / LF), line wrapping, diff context lines,
  ignoring whitespace changes, highlighting changed words, commit hashes in
  History (off by default), the Stash tab (on by default), and the theme:
  Win2k Light (default), Win2k Dark, Modern Light or Modern Dark.
- ASCII and Unicode everywhere: file names, branch names, commit messages and
  file content. Control characters, invisible characters (such as zero-width
  spaces), bidirectional-override characters and invalid UTF-8 are always
  highlighted in diffs.

Not yet: side-by-side diffs, staging single hunks or lines, merge, rebase
and tags. See the [roadmap](#roadmap).

## Requirements

- [Node.js](https://nodejs.org/) 18.17 or newer
- [git](https://git-scm.com/downloads) 2.23 or newer (2.31+ recommended)

## Getting started

Run GitThing straight from its folder. `npm install` is not needed.

**Windows**: double-click `GitThing.cmd`, or run it in a terminal:

```powershell
.\GitThing.cmd C:\path\to\your\repo
```

**macOS / Linux**:

```sh
./gitthing.sh ~/path/to/your/repo
```

**Any OS**, with Node.js directly:

```sh
node bin/gitthing.js [repository]
# or
npm start
```

GitThing starts a small server on `http://127.0.0.1:4711/` and opens your
browser. Press `Ctrl+C` in the terminal to stop it.

To get a `gitthing` command you can run anywhere, link it once with
`npm link`, run from the GitThing folder.

### Command line options

| Option | Description |
| --- | --- |
| `[repository]` | Folder to open. Defaults to the current folder if it is a repository, otherwise the last repository you opened. |
| `-p, --port <n>` | Port to use (default `4711`). Without this option the next free port is used when 4711 is taken. |
| `--host <addr>` | Address to bind (default `127.0.0.1`). See [Security](#security) before changing this. |
| `--no-open` | Do not open a browser window. |
| `--git <path>` | git executable to use (default: `git` from your `PATH`). |
| `-h, --help` / `-v, --version` | Help and version. |

## Using GitThing

| What | How |
| --- | --- |
| See a file's diff | Click the file |
| Stage / unstage | Hover a file and click **+** / **−**, double-click it, or press `Enter` / `Space` |
| Select several files | `Ctrl`-click (`⌘`-click on macOS) or `Shift`-click |
| More actions | Right-click a file, a section header, a commit or a log entry |
| Discard changes | **↶**, the context menu, or `Delete` (always asks first) |
| Commit | Type a message and press **Commit** or `Ctrl+Enter` (`⌘+Enter`) |
| Switch or create branches | **Branch** menu (Win2k), or click the branch name in the top bar (Modern) |
| Fetch, pull, push | **Remote** menu (Win2k), or the buttons in the top bar (Modern) |
| Open a menu from the keyboard | `Alt` + the underlined letter, e.g. `Alt+B` for Branch (Win2k; on macOS only outside text fields) |
| Show the command log | **View › Command log**, or the **Command log** button |
| Show whitespace | **View › Show whitespace** (Win2k), or Settings (tabs, spaces, CR / LF) |
| Code font size | **View › Larger / Smaller code font** (Win2k), or Settings |

GitThing refreshes when you switch back to its browser tab, so changes made in
your editor or a terminal show up on their own.

### The commands you see

Commands are shown in shell syntax, so you can copy them into a terminal.
Single quotes mean "take this literally" in bash, zsh and PowerShell alike.
GitThing itself never uses a shell: it passes the arguments directly to git,
so file names with spaces, quotes or Unicode are always safe.

GitThing also sets a few options through the environment, so the commands it
shows stay exactly what you would type:

| Setting | Why |
| --- | --- |
| `GIT_TERMINAL_PROMPT=0` | git fails instead of waiting for a username or password on a terminal nobody sees. Use a credential helper or SSH keys for remotes that need a login. |
| `GIT_LITERAL_PATHSPECS=1` | A file named `a[1].txt` means exactly that file, not a pattern. Not for `git stash`, where newer git versions then leave untracked files behind; stash commands write such a name as `:(literal)a[1].txt` instead. |
| `core.quotepath=false`, `color.ui=never` | Plain UTF-8 output without color codes. |
| `GIT_OPTIONAL_LOCKS=0` (read-only commands) | Refreshing never competes with your other git tools for the index lock. |

## Security

GitThing can run git commands on your machine, so the server is locked down:

- It listens on `127.0.0.1` only, unless you pass `--host`.
- It rejects requests whose `Host` header is not its own address, which
  blocks DNS-rebinding attacks.
- Every API call must carry an `X-GitThing` header. A web page from another
  site cannot add that header without the server's permission, which it never
  gives, so other sites cannot trigger actions (CSRF).
- It rejects requests from a different `Origin`.
- It refuses branch names, refs and URLs that start with `-` (they could be
  read as options), passes file paths after `--`, and never runs a shell.

If you bind to another address with `--host`, anyone who can reach that
address can use your repositories. Only do that on a network you trust.

## Browser support

GitThing only uses standard web platform features (ES modules, `<dialog>`,
Server-Sent Events and CSS `tab-size`), and avoids anything specific to one
browser. It targets current Chrome and Edge and Safari 15.4 or newer; Firefox
should work too. So far it has been tested in Chromium-based browsers, so
please report anything that looks wrong in Safari or Firefox.

## Development

```text
bin/gitthing.js         command line entry point
src/server/             Node.js server: HTTP API, git runner, repository service
src/shared/             modules used by both the server and the browser:
  actions.js            every write command (the tooltips and the server use the same code)
  queries.js            every read-only command
  parse.js, diff.js     parsers for git's porcelain and diff output
  format.js             shell-style quoting for display
public/                 the web UI (plain HTML, CSS and JavaScript modules)
  css/modern.css        the Modern theme (light and dark)
  css/win2k.css         the Win2k theme (light and dark)
  js/theme-boot.js      picks the theme's stylesheet before the page is drawn
assets/                 original artwork (the full-size logo); not served
test/                   tests (node:test), including end-to-end tests with real git
scripts/test.js         test runner
```

Run the tests:

```sh
npm test
```

The tests create temporary repositories and run git with an isolated
configuration, so your own git settings do not affect them. They need git 2.32
or newer.

Principles:

- **No runtime dependencies.** Only Node.js built-ins and plain browser APIs.
- **One source of truth for commands.** Every git command is built in
  `src/shared/`, and the same code renders the tooltips and runs the command.
- **Show, don't hide.** Every command appears in the command log.

To work on the UI, run `npm run dev` (it starts the server without opening a
browser) and reload the page after changing files. Static files are served
with `Cache-Control: no-cache`.

## Roadmap

- Side-by-side diffs, and word-level highlighting
- Staging single hunks or lines
- Merge and rebase support, plus resolving conflicts in the UI
- Tags
- Watching the file system for changes
- A file tree for browsing files at any commit

Please run `npm test` before opening a pull request.

## License

[MIT](LICENSE)
