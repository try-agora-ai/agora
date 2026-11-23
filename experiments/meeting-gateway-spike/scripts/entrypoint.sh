#!/bin/sh
# Spike #1229: a virtual display for the headed browser, then idle. Sessions start through `railway ssh` (scripts/session.sh).
set -eu
Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp &
echo "meeting-gateway-spike ready (display $DISPLAY)"
wait
