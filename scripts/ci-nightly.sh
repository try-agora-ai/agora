#!/usr/bin/env bash
# Started by the timer in scripts/systemd/. It may come from a checkout that is behind, so it only takes the lock and
# puts the CI checkout at the ref; the suite that runs is the ref's own. AGORA_CI_NIGHTLY_REF tries another ref.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ -n "${AGORA_CI_LOCKED:-}" ] || exec "$here/ci-lock.sh" "$here/ci-nightly.sh" "$@"
repo=$(dirname "$here")
common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)
checkout="$(dirname "$(dirname "$common")")/agora-wt-ci"
ref="${AGORA_CI_NIGHTLY_REF:-origin/development}"
git -C "$repo" fetch -q origin development
sha=$(git -C "$repo" rev-parse "$ref")
[ -d "$checkout" ] || git -C "$repo" worktree add -q --detach "$checkout" "$sha"
git -C "$checkout" checkout -q --detach "$sha"
cd "$checkout"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck source=/dev/null
source "$NVM_DIR/nvm.sh" >/dev/null
nvm use >/dev/null
# `bun run` hands down the caller's .env, and a shared worktree's COMPOSE_FILE would aim this run at the main compose file.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME
exec node scripts/ci-nightly.mjs
