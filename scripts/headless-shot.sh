#!/usr/bin/env bash
# Run Margin in a throwaway headless GNOME session and screenshot it.
#
# Linux only, for checking the real shell (WebKitGTK, watcher, IPC) without
# opening a window on your desktop. Needs gnome-shell and dbus-run-session.
#
#   scripts/headless-shot.sh out.png [path-to-open]
#
# Environment:
#   MARGIN_BIN   binary to run            (default: target/debug/margin)
#   SETTLE       seconds to wait for it   (default: 6)
#   STEPS        shell snippet to run once the app is up, e.g. to edit a file
#                on disk; a second screenshot (out-after.png) follows it
#   MARGIN_DATA_DIR  where the app keeps its database (default: a temp dir)
set -euo pipefail

if [[ -z "${MARGIN_HEADLESS_INNER:-}" ]]; then
  out=$(realpath -m "${1:?usage: headless-shot.sh out.png [path-to-open]}")
  export MARGIN_HEADLESS_INNER=1 OUT="$out" OPEN="${2:-}"
  export MARGIN_BIN="${MARGIN_BIN:-$(dirname "$0")/../target/debug/margin}"
  export MARGIN_DATA_DIR="${MARGIN_DATA_DIR:-$(mktemp -d)}"
  log=$(mktemp)
  # The session is chatty on stderr; keep it unless something goes wrong.
  if ! timeout 120 dbus-run-session -- "$0" >"$log" 2>&1; then
    cat "$log" >&2
    exit 1
  fi
  grep '^margin:' "$log" || true
  echo "$out"
  exit 0
fi

shot() {
  gdbus call --session --dest org.gnome.Shell.Screenshot \
    --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.Screenshot false false "$1" >/dev/null
}

display="margin-headless-$$"
gnome-shell --headless --unsafe-mode --no-x11 --virtual-monitor 1440x900 \
  --wayland-display "$display" &
shell=$!
sleep 4

WAYLAND_DISPLAY="$display" GDK_BACKEND=wayland "$MARGIN_BIN" ${OPEN:+"$OPEN"} &
app=$!
trap 'kill $app $shell 2>/dev/null || true' EXIT

sleep "${SETTLE:-6}"
shot "$OUT"
if [[ -n "${STEPS:-}" ]]; then
  bash -c "$STEPS"
  sleep 3
  shot "${OUT%.png}-after.png"
fi
