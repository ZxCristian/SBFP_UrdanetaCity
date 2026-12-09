#!/bin/sh
set -eu
# Run from the project root this script lives in, so it works whether the repo
# sits at /workspace (builder sandbox) or in a chat folder.
cd "$(dirname "$0")"
if curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8080/; then
  exit 0
fi
node scripts/preview.mjs stop || true
npm run dev >>/tmp/app-startup.log 2>&1 &
