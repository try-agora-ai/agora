#!/usr/bin/env bash
# Setup script do ambiente de nuvem do Claude Code (campo "Setup script" do ambiente).
# Cole este arquivo inteiro no campo: ele não depende de nenhum outro arquivo do repositório.
# Roda como root no Ubuntu 24.04, antes de o Claude Code iniciar, e o resultado fica em cache.
# Guia: docs/cloud.md
#
# O que faz: instala o Node.js 24 em /opt/node24 (a imagem só traz 20, 21 e 22) e o pnpm da
# versão do campo `packageManager`. Não usa nem grava segredo algum.
set -euo pipefail

NODE_MAJOR=24
NODE_DIR="${AGORA_NODE_DIR:-/opt/node24}"
# Usada quando não há package.json no diretório atual; mantenha igual ao `packageManager`.
PNPM_VERSION_DEFAULT=12.4.1

log() { echo "[agora-cloud:setup] $*"; }

pnpm_version() {
  local found=""
  if [ -f package.json ]; then
    found="$(sed -n 's/.*"packageManager": *"pnpm@\([0-9][0-9.]*\).*/\1/p' package.json | head -n 1)"
  fi
  echo "${found:-$PNPM_VERSION_DEFAULT}"
}

has_node() {
  [ -x "$NODE_DIR/bin/node" ] && "$NODE_DIR/bin/node" --version 2>/dev/null | grep -q "^v${NODE_MAJOR}\."
}

install_node() {
  local arch base tmp file
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) log "arquitetura não suportada: $(uname -m)" && return 1 ;;
  esac
  # nodejs.org está na lista de domínios liberados por padrão (nível Trusted).
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  tmp="$(mktemp -d)"
  curl -fsSL --retry 3 --connect-timeout 15 --max-time 60 "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  file="$(grep -oE "node-v${NODE_MAJOR}\.[0-9.]+-linux-${arch}\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)"
  [ -n "$file" ] || { log "não achei o pacote linux-${arch} em $base" && return 1; }
  curl -fsSL --retry 3 --connect-timeout 15 --max-time 180 "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c - >/dev/null)
  rm -rf "$NODE_DIR"
  mkdir -p "$NODE_DIR"
  tar -xzf "$tmp/$file" -C "$NODE_DIR" --strip-components=1
  rm -rf "$tmp"
}

if has_node; then
  log "Node $("$NODE_DIR/bin/node" --version) já está em $NODE_DIR"
else
  log "instalando o Node ${NODE_MAJOR} em $NODE_DIR (nodejs.org)"
  install_node
  # Alternativa se nodejs.org estiver bloqueado (rede Custom sem a lista padrão): o binário
  # também é publicado no npm. Troque a chamada `install_node` acima por esta linha, que usa
  # o npm do Node 22 da imagem e só precisa de registry.npmjs.org:
  #   npm install --global --prefix "$NODE_DIR" "node@${NODE_MAJOR}" "npm@11"
fi
export PATH="$NODE_DIR/bin:$PATH"

want="$(pnpm_version)"
if [ "$(pnpm --version 2>/dev/null || true)" = "$want" ] && [ "$(command -v pnpm)" = "$NODE_DIR/bin/pnpm" ]; then
  log "pnpm $want já está instalado"
else
  log "instalando o pnpm $want (registry.npmjs.org)"
  npm install --global --prefix "$NODE_DIR" --no-fund --no-audit --loglevel=error "pnpm@$want"
fi

log "pronto: Node $(node --version), pnpm $(pnpm --version) em $NODE_DIR/bin"
