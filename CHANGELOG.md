# Changelog

All notable changes to GitThing are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Four themes to choose from in Settings: Win2k Light (the default),
  Win2k Dark, Modern Light and Modern Dark.
  - Win2k is new: 3D beveled buttons, gradient title bars over each pane
    (blue while the pane has the focus), sunken white lists and diffs,
    classic tabs, a group box around the commit form, yellow tooltips, a
    status bar and a welcome window on a blue desktop.
  - Win2k has a menu bar instead of a toolbar: Repository, Branch, Changes,
    Remote and View. It has every toolbar command plus stage all, unstage
    all, discard all, commit, amend and the view options, with the same
    tooltips. `Alt` + the underlined letter opens a menu, and the arrow keys
    move between and within menus. The window's title bar above it shows
    the repository and branch.
  - Modern is the previous look.
  - The automatic theme, which followed the system's light or dark mode, is
    gone; pick light or dark directly.
- An empty file section (e.g. no staged changes) shows only its header,
  without a "No files" box.
- The diff header no longer has Discard…, Stage, Unstage and Mark resolved
  buttons: the file's row has the same buttons, and its right-click menu.
- No menu item is drawn in red anymore (Windows 2000 never did): Discard,
  Discard all and the branches in Branch › Delete look like every other
  item. They still ask before doing anything that can't be undone.
- The README shows the logo at 64 px, pixel for pixel.
- File-row and section buttons (discard, stage, unstage, mark resolved) use
  the same small icons and size everywhere, and rows no longer shift when
  their buttons appear.
- Toolbar buttons have small icons.
- Shorter menu labels where the menu already names the thing: Repository ›
  Open…, Initialize…, Copy path, Close; Branch › New…, Delete; Changes ›
  Stage all, Discard all…; Remote › Manage….
- The Branch menu lists only local branches. Remote branches are under
  Branch › Remote ►, loaded when it opens, in a list that scrolls. Typing in
  the menu's filter box searches them too and lists the first 50 matches.
- The View menu no longer lists Changes and History; the tabs switch
  between them. The command log has no shortcut any more (it was Ctrl+`).
- The Win2k title bar reads "GitThing   repository: demo   branch: main".
- The browser tab icon is the logo's disk with the fox cut out, like
  GitHub's: the disk is white when the browser is in dark mode and
  near-black in light mode, and the tab's color shows through the fox
  (`public/img/favicon.svg`). Browsers without SVG tab icons keep the round
  logo.
- Menu items that turn something on or off (View › Command log, View › Show
  whitespace, Changes › Amend last commit) show a checkbox, empty or checked,
  so they read as settings rather than commands.
- The ¶, A− and A+ buttons above the diff are gone. Settings has the same
  options, and so does the View menu in the Win2k theme.
- File lists and the files of a commit list folders before files at every
  level, like a file explorer. Names sort case-insensitively, with numbers in
  numeric order.
- Tooltips name the control and say what it does first. The git command
  comes last, smaller and fainter. In menus, a tooltip leaves out the name
  when it would only repeat the item's own label.

### Added

- A simple commit graph in the History tab, to see how the current branch
  differs rather than the whole history.
  - On a feature branch: one lane with the branch's own commits (first
    parent only, so a merge is one row), down to the commit the branch was
    made at, and nothing below it. git's reflog remembers that commit
    ("branch: Created from …"); without it (expired, or rebased away) the
    graph starts where the branch splits from the default branch. Pushed
    commits are blue squares, the others orange circles: commits on the
    remote are always squares, so shape alone tells them apart. The legend
    is below the list.
  - "Since" above the graph picks the start: automatic, where the branch
    was made, where it splits from the default branch, a commit hash, or
    the whole history. Right-click a commit › Start the graph here does the
    same. The choice is remembered per repository and branch.
  - On the default branch: the commits to push (orange circles) and to pull
    (green squares) as two lanes that meet where they split. With nothing to push or pull,
    and with "All branches", the plain list as before.
- Stash: a Stash tab and Stash… menu items, on by default (Settings ›
  "Show the Stash tab" turns them off).
  - In the Changes tab, right-click files › Stash… sets just those files
    aside (all their changes, staged and unstaged; untracked files too).
    Stash all… in the section's right-click menu and in Changes › Stash all…
    sets everything aside, with or without untracked files. Both ask for an
    optional message.
  - Staged deletions and renamed files can't be stashed one by one (git
    would save the stash and then fail, leaving the changes in place too);
    the menu greys them out and the server refuses them before git runs.
  - The Stash tab lists the stashes with their diffs, including stashed
    untracked files, and applies, pops or drops them (Drop asks first).
    Before acting, the server checks that `stash@{n}` still names the stash
    shown, so a list that changed meanwhile can't hit the wrong one.
- Diffs highlight the changed words within a changed line, and the unchanged
  rest of that line is a little fainter. A removed line is paired with the
  added line in the same place; lines that were rewritten completely are
  shown as before. On by default; Settings can turn it off.
- Binary files show their size before and after, e.g. "Size: 885 bytes →
  4.6 KB (+3.8 KB)". The sizes come from one read-only
  `git cat-file --batch-check` (and the file on disk for changes not yet
  committed), which the command log lists.
- Right-click a file › Open: opens it in the app your system uses for its
  type (Windows: PowerShell's `Invoke-Item`; macOS: `open`; Linux:
  `xdg-open`). The tooltip and the command log show the command. Programs
  and scripts ask before they run.
- Repository › Open remote: opens the remote's web page in a new browser
  tab. The address comes from the remote's URL, so HTTPS and SSH remotes on
  github.com, a self-hosted GitHub, GitLab, Gitea or Bitbucket all work; a
  user name or token in the URL is left out. With several remotes and no
  `origin`, a submenu lists them.
- When GitThing's files were updated but its server still runs the old
  version, the page says to restart GitThing, instead of features quietly
  not working.
- Settings: the number fields (font sizes, tab size, diff context) have
  up/down buttons after the number; holding one keeps counting.
- Menus can have submenus. Repository › Recent lists the recent
  repositories (the open one with a check mark), and Branch › Delete lists
  the branches that can be deleted.
- A status bar along the bottom: Ready/Working…, branch with ↑/↓ counts,
  number of changed files, and the git version.
- Names and plain-language descriptions for every icon-only control: Refresh,
  Settings, the row and section buttons, the ↑/↓
  counts, the branch button, the log panel's ✕ and the toast ✕. Fetch, Pull
  and Push now say what they do.

### Fixed

- When the running server is older than the page (GitThing was updated but
  not restarted), the page says to restart GitThing. This now also covers
  actions the server doesn't know yet (e.g. stash) and servers too old to
  report it themselves, instead of a raw "Unknown action" error.
- Listing branches is much faster in repositories with many branches: with
  3,000 remote branches it took 12 seconds on Windows, now 0.2 seconds. Git's
  short branch names check every name for clashes with other refs; GitThing
  now strips the `refs/heads/` or `refs/remotes/` prefix instead.

## [0.1.0] - 2026-12-20

### Added

- First version: a local web UI to open and initialize repositories; see the
  current branch with its ahead/behind counts; stage, unstage, discard and
  commit (including amend); view unified diffs for unstaged, staged, untracked
  and conflicted files; switch, create and delete branches; add and remove
  remotes; fetch, pull and push; and browse the commit history.
- Command tooltips on every context-menu item and action button, and a live
  command log with output.
- Settings for UI and code font size, code font, tab size, whitespace
  display (tabs, spaces, CR/LF), line wrapping, diff context and theme.
- Highlighting of control characters, invisible and bidirectional Unicode
  characters, and invalid UTF-8 in diffs.
- Launchers for Windows (`GitThing.cmd`) and macOS/Linux (`gitthing.sh`).
