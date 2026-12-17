#!/bin/bash
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$ROOT/tmp"
WORK=$(mktemp -d "$ROOT/tmp/kickoff-web.XXXXXX")
mkdir -p "$WORK/frontend"
for f in app components lib public tsconfig.json package.json next-env.d.ts next.config.mjs; do
  cp -R "$ROOT/frontend/$f" "$WORK/frontend/"
done
ln -s "$ROOT/frontend/node_modules" "$WORK/frontend/node_modules"
cd "$WORK/frontend"
PANNA_STATIC_DEMO=1 NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_KICKOFF_API_URL=/kickoff-api NEXT_PUBLIC_API_URL=/api ./node_modules/.bin/next build
echo "OUT_DIR=$WORK/frontend/out"
