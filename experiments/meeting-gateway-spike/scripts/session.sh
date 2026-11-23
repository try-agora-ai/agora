#!/bin/sh
# Spike #1229: one meeting in the background with a fresh guest profile; the log holds metric lines and states only.
# Usage: scripts/session.sh <meet-url> [--chromium] [--shots] [cli options...]
# --shots: one screenshot if the entry fails (refusal or changed page); use it only in a test meeting.
set -eu
url=$1
shift
if [ "${1:-}" = "--chromium" ]; then
  export AGORA_BROWSER_EXECUTABLE=/usr/bin/chromium
  shift
fi
if [ "${1:-}" = "--shots" ]; then
  export AGORA_SPIKE_SHOTS=/tmp/spike
  shift
fi
cd /app
mkdir -p /tmp/spike
# A unique file per run: two sessions started in the same second must not truncate each other's metrics.
log=$(mktemp "/tmp/spike/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX.log")
# A fresh guest profile per run, so two sessions never share or delete each other's browser data.
profile=$(mktemp -d /tmp/spike/profile-XXXXXX)
nohup node src/cli.mjs join "$url" --guest --profile "$profile" "$@" >"$log" 2>&1 &
echo "pid $! log $log"
