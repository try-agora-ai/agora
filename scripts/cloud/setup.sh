#!/usr/bin/env bash
# Setup script for the Claude Code cloud environment (the environment's "Setup script" field).
# Paste this whole file into the field: it does not depend on any other file in the repository.
# Runs as root on Ubuntu 24.04, before Claude Code starts, and the result is cached.
# Guide: docs/cloud.md
#
# What it does: installs Node.js 24 into /opt/node24 (the image only ships 20, 21 and 22) and the
# Bun version from the `packageManager` field. Bun installs the dependencies; Node runs everything (ADR-0019).
# It neither reads nor writes any secret.
set -euo pipefail

# To update: replace the version and both hashes with the ones from https://nodejs.org/dist/v<version>/SHASUMS256.txt.
NODE_VERSION=24.21.0
NODE_SHA256_X64=6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff
NODE_SHA256_ARM64=724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_DIR="${AGORA_NODE_DIR:-/opt/node24}"
# Used when there is no package.json in the current directory; keep it equal to `packageManager`.
BUN_VERSION_DEFAULT=1.4.3
TMP=""
trap '[ -z "$TMP" ] || rm -rf "$TMP"' EXIT

log() { echo "[agora-cloud:setup] $*"; }

bun_version() {
  local found=""
  if [ -f package.json ]; then
    found="$(sed -n 's/.*"packageManager": *"bun@\([0-9][0-9.]*\).*/\1/p' package.json | head -n 1)"
  fi
  echo "${found:-$BUN_VERSION_DEFAULT}"
}

has_node() {
  [ -x "$NODE_DIR/bin/node" ] && "$NODE_DIR/bin/node" --version 2>/dev/null | grep -q "^v${NODE_MAJOR}\."
}

install_node() {
  local arch sha file url
  case "$(uname -m)" in
    x86_64) arch=x64 sha="$NODE_SHA256_X64" ;;
    aarch64 | arm64) arch=arm64 sha="$NODE_SHA256_ARM64" ;;
    *) log "FAILED: unsupported architecture: $(uname -m)" && return 1 ;;
  esac
  # nodejs.org is on the list of domains allowed by default (Trusted level).
  file="node-v${NODE_VERSION}-linux-${arch}.tar.gz"
  url="https://nodejs.org/dist/v${NODE_VERSION}/$file"
  TMP="$(mktemp -d)"
  # Worst case of about 100 s: no attempt starts after 30 s and each one lasts up to 70 s.
  # The whole setup script has to fit in the roughly five minutes of the environment cache.
  if ! curl -fsSL --retry 2 --retry-max-time 30 --connect-timeout 10 --max-time 70 "$url" -o "$TMP/$file"; then
    log "FAILED: could not download $url"
    log "Likely causes: nodejs.org is outside the environment's network (the Trusted level allows it) or a transient network failure."
    log "What to do: try again; if it happens again, use the npm alternative commented in this script (docs/cloud.md)."
    return 1
  fi
  if ! echo "$sha  $TMP/$file" | sha256sum -c - >/dev/null 2>&1; then
    log "FAILED: the SHA-256 of $file is not the expected one ($sha); nothing was installed."
    log "What to do: try again; if it happens again, the served file has changed: do not use it and tell whoever maintains the script."
    return 1
  fi
  rm -rf "$NODE_DIR"
  mkdir -p "$NODE_DIR"
  tar -xzf "$TMP/$file" -C "$NODE_DIR" --strip-components=1
}

if has_node; then
  log "Node $("$NODE_DIR/bin/node" --version) is already in $NODE_DIR"
else
  log "installing Node ${NODE_VERSION} into $NODE_DIR (nodejs.org)"
  install_node
  # Alternative if nodejs.org is blocked (Custom network without the default list): the binary
  # is also published on npm. Replace the `install_node` call above with this line, which uses
  # the npm from the image's Node 22 and only needs registry.npmjs.org (integrity then comes
  # from npm, not from the hash above):
  #   npm install --global --prefix "$NODE_DIR" "node@${NODE_VERSION}" "npm@11"
fi
export PATH="$NODE_DIR/bin:$PATH"

want="$(bun_version)"
if [ "$(bun --version 2>/dev/null || true)" = "$want" ] && [ "$(command -v bun)" = "$NODE_DIR/bin/bun" ]; then
  log "Bun $want is already installed"
else
  # The npm package `bun` brings the binary for this platform as an optional dependency.
  log "installing Bun $want (registry.npmjs.org)"
  if ! timeout 45 npm install --global --prefix "$NODE_DIR" --no-fund --no-audit --loglevel=error "bun@$want"; then
    log "FAILED: 'npm install bun@$want' failed or took longer than 45 s."
    log "Likely cause: registry.npmjs.org is outside the environment's network (the Trusted level allows it) or a transient failure."
    exit 1
  fi
fi

log "done: Node $(node --version), Bun $(bun --version) in $NODE_DIR/bin"
