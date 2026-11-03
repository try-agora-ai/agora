#!/usr/bin/env bash
# One run at a time, on the one CI checkout: `ci:local`, `publish:pr` and the nightly run wait for each other. The lock
# dies with the process, so a killed run does not need cleaning up.
set -euo pipefail
state="${XDG_STATE_HOME:-$HOME/.local/state}/agora/ci"
mkdir -p "$state"
exec 9>"$state/ci.lock"
if ! flock -n 9; then
  echo "waiting for the CI lock: another run is on the CI checkout"
  flock 9
fi
export AGORA_CI_LOCKED=1
exec "$@"
