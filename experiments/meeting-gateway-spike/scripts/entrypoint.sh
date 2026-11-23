#!/bin/sh
# Spike #1229: a virtual display for the headed browser and, when AGORA_SPIKE_MEET_URL is set, one meeting.
# The meeting starts from a service variable, not `railway ssh`, which needs an SSH key on the Railway account.
# Its output (metric lines and states only, AGORA_SPIKE_SERVER=1) goes to `railway logs`.
# AGORA_SPIKE_BROWSER=chromium swaps Chrome for Chromium. When the meeting ends the container stays idle, so a
# restart never joins the same meeting twice; changing or deleting the variable redeploys and ends it.
set -eu
Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp &
xvfb=$!
session=""
# tini signals only this shell; the meeting must get SIGTERM to leave the call cleanly.
trap 'test -n "$session" && kill -TERM "$session" 2>/dev/null; kill -TERM "$xvfb" 2>/dev/null; wait; exit 0' TERM INT
echo "meeting-gateway-spike ready (display $DISPLAY)"
if [ -n "${AGORA_SPIKE_MEET_URL:-}" ]; then
  if [ "${AGORA_SPIKE_BROWSER:-chrome}" = "chromium" ]; then export AGORA_BROWSER_EXECUTABLE=/usr/bin/chromium; fi
  sleep 2
  echo "session start browser=${AGORA_SPIKE_BROWSER:-chrome}"
  profile=$(mktemp -d /tmp/spike-profile-XXXXXX)
  cd /app
  node src/cli.mjs join "$AGORA_SPIKE_MEET_URL" --guest --profile "$profile" &
  session=$!
  wait "$session" || echo "session exit $?"
  session=""
  echo "session end"
fi
wait "$xvfb"
