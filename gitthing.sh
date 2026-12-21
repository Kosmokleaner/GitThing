#!/bin/sh
# macOS / Linux launcher: ./gitthing.sh [repository]
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  echo "GitThing needs Node.js 18 or newer. Get it from https://nodejs.org/" >&2
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  echo "GitThing needs git. Get it from https://git-scm.com/downloads" >&2
  exit 1
fi
exec node "$DIR/bin/gitthing.js" "$@"
