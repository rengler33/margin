#!/usr/bin/env bash
# End-to-end smoke test of the real app on Linux, in a headless session.
# Needs a debug build (`cargo build -p margin` with `pnpm dev` running, or
# `pnpm tauri build --debug --no-bundle`), plus git and node.
#
#   scripts/e2e.sh [screenshot-dir]
set -euo pipefail
cd "$(dirname "$0")/.."

out=$(realpath -m "${1:-$(mktemp -d)}")
work=$(mktemp -d)
mkdir -p "$out" "$work/example"
printf '# Example\n\nA test project.\n\n![dot](pixel.png)\n' > "$work/example/README.md"
printf -- '---\nname: guide\n# a YAML comment, not a heading\n---\n\n# Guide\n\nStart with [the readme](README.md).\n\n```mermaid\ngraph TD\n  A[Read] --> B[Review]\n```\n\n| Step | Who |\n|------|-----|\n| Read it | You |\n| Review it | Claude first |\n' > "$work/example/guide.md"
# A 1×1 PNG, to check that images inside the project load.
base64 -d > "$work/example/pixel.png" <<'PNG'
iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==
PNG
git -C "$work/example" init -q -b main
git -C "$work/example" add -A
git -C "$work/example" -c user.name=Test -c user.email=test@example.com commit -q -m init

# A stand-in for Claude Code, first on the path: it answers the thread it is
# sent through the `margin` command, as the real one is told to.
mkdir -p "$work/bin"
cat > "$work/bin/claude" <<'CLAUDE'
#!/bin/sh
id=$(printf '%s\n' "$2" | sed -n 's/^Margin thread \([0-9][0-9]*\) on .*/\1/p' | head -n 1)
echo '{"type":"system","subtype":"init","session_id":"e2e-session"}'
margin thread reply "$id" "The Example project." || exit 1
echo '{"type":"result","subtype":"success","is_error":false,"result":"Done."}'
CLAUDE
chmod +x "$work/bin/claude"
export PATH="$work/bin:$PATH"

port=9223
export WEBKIT_INSPECTOR_HTTP_SERVER="127.0.0.1:$port"
export MARGIN_DATA_DIR="$work/data"
# Move to Trash goes here, on the same disk as the project, not in yours.
export XDG_DATA_HOME="$work/share"
export E2E_REPORT="$out/report.json"
export STEPS="node scripts/e2e/smoke.mjs $port '$work/example' > '$out/smoke.log' 2>&1 || true"

scripts/headless-shot.sh "$out/app.png" "$work/example" >/dev/null
cat "$out/smoke.log"

# The repository must hold nothing but what a user would expect: the edited
# README, and the file the test made and moved to the top (notes.md).
if [[ -n "$(git -C "$work/example" status --short --untracked-files=all | grep -v -e '^ M README.md$' -e '^?? notes.md$' || true)" ]]; then
  echo "FAIL the project folder contains files Margin should not have written"
  git -C "$work/example" status --short
  exit 1
fi
echo "ok   the project folder holds only the edited markdown file"
grep -q '^FAIL' "$out/smoke.log" && exit 1
echo "screenshots and report: $out"
