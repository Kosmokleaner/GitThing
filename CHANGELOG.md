# Changelog

All notable changes to GitThing are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- File lists and the files of a commit list folders before files at every
  level, like a file explorer. Names sort case-insensitively, with numbers in
  numeric order.
- Tooltips name the control and say what it does first. The git command
  comes last, smaller and fainter.

### Added

- Names and plain-language descriptions for every icon-only control: Refresh,
  Settings, ¶ (whitespace), A−/A+, the row and section buttons, the ↑/↓
  counts, the branch button, the log panel's ✕ and the toast ✕. Fetch, Pull
  and Push now say what they do.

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
