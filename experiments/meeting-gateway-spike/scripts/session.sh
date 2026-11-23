#!/bin/sh
# Spike #1229: one meeting in the background with a fresh guest profile; the log holds metric lines and states only.
# Usage: scripts/session.sh <meet-url> [--chromium] [cli options...]
set -eu
url=$1
shift
if [ "${1:-}" = "--chromium" ]; then
  export AGORA_BROWSER_EXECUTABLE=/usr/bin/chromium
  shift
fi
cd /app
mkdir -p /tmp/spike
# Screenshots stop at admission (src/meet.mjs), so nobody in the meeting is captured.
export AGORA_SPIKE_SHOTS="${AGORA_SPIKE_SHOTS:-/tmp/spike}"
log=/tmp/spike/$(date -u +%Y%m%dT%H%M%SZ).log
rm -rf .local/chrome-guest
nohup node src/cli.mjs join "$url" --guest "$@" >"$log" 2>&1 &
echo "pid $! log $log"
