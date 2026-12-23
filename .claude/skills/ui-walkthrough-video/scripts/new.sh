#!/bin/bash
# new.sh <folder>   Creates (or reuses) a video workspace. Never overwrites an existing one.
set -e
[ -n "$1" ] || { echo "usage: new.sh <folder>"; exit 1; }
here="$(cd "$(dirname "$0")/.." && pwd)"
if [ -e "$1/src/timeline.mjs" ]; then echo "Reusing $1"
elif [ -e "$1" ] && [ -n "$(/bin/ls -A "$1")" ]; then echo "$1 already holds other files, pick another folder"; exit 1
else mkdir -p "$1"; cp -R "$here/template/." "$1/"; mkdir -p "$1/storyboards" "$1/captures"; fi
cd "$1"; [ -d node_modules ] || npm install --no-audit --no-fund --loglevel=error
npx tsc -p . && echo "Ready: $(pwd)"
