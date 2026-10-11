#!/usr/bin/env bash
# Setup script do ambiente de nuvem do Claude Code (campo "Setup script" do ambiente).
# Cole este arquivo inteiro no campo: ele não depende de nenhum outro arquivo do repositório.
# Roda como root no Ubuntu 24.04, antes de o Claude Code iniciar, e o resultado fica em cache.
# Guia: docs/cloud.md
#
# O que faz: instala o Node.js 24 em /opt/node24 (a imagem só traz 20, 21 e 22) e o pnpm da
# versão do campo `packageManager`. Não usa nem grava segredo algum.
set -euo pipefail

# Para atualizar: troque a versão e os dois hashes pelos de https://nodejs.org/dist/v<versão>/SHASUMS256.txt.
NODE_VERSION=24.21.0
NODE_SHA256_X64=6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff
NODE_SHA256_ARM64=724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_DIR="${AGORA_NODE_DIR:-/opt/node24}"
# Usada quando não há package.json no diretório atual; mantenha igual ao `packageManager`.
PNPM_VERSION_DEFAULT=12.4.1
TMP=""
trap '[ -z "$TMP" ] || rm -rf "$TMP"' EXIT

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
  local arch sha file url
  case "$(uname -m)" in
    x86_64) arch=x64 sha="$NODE_SHA256_X64" ;;
    aarch64 | arm64) arch=arm64 sha="$NODE_SHA256_ARM64" ;;
    *) log "FALHOU: arquitetura não suportada: $(uname -m)" && return 1 ;;
  esac
  # nodejs.org está na lista de domínios liberados por padrão (nível Trusted).
  file="node-v${NODE_VERSION}-linux-${arch}.tar.gz"
  url="https://nodejs.org/dist/v${NODE_VERSION}/$file"
  TMP="$(mktemp -d)"
  # Pior caso de cerca de 100 s: nenhuma tentativa começa depois de 30 s e cada uma dura até 70 s.
  # O setup script inteiro precisa caber nos cerca de cinco minutos do cache do ambiente.
  if ! curl -fsSL --retry 2 --retry-max-time 30 --connect-timeout 10 --max-time 70 "$url" -o "$TMP/$file"; then
    log "FALHOU: não consegui baixar $url"
    log "Causas prováveis: nodejs.org fora da rede do ambiente (o nível Trusted libera) ou falha passageira de rede."
    log "O que fazer: tente de novo; se repetir, use a alternativa pelo npm comentada neste script (docs/cloud.md)."
    return 1
  fi
  if ! echo "$sha  $TMP/$file" | sha256sum -c - >/dev/null 2>&1; then
    log "FALHOU: o SHA-256 de $file não é o esperado ($sha); nada foi instalado."
    log "O que fazer: tente de novo; se repetir, o arquivo servido mudou: não use e avise quem mantém o script."
    return 1
  fi
  rm -rf "$NODE_DIR"
  mkdir -p "$NODE_DIR"
  tar -xzf "$TMP/$file" -C "$NODE_DIR" --strip-components=1
}

if has_node; then
  log "Node $("$NODE_DIR/bin/node" --version) já está em $NODE_DIR"
else
  log "instalando o Node ${NODE_VERSION} em $NODE_DIR (nodejs.org)"
  install_node
  # Alternativa se nodejs.org estiver bloqueado (rede Custom sem a lista padrão): o binário
  # também é publicado no npm. Troque a chamada `install_node` acima por esta linha, que usa
  # o npm do Node 22 da imagem e só precisa de registry.npmjs.org (a integridade passa a ser a
  # do npm, não o hash acima):
  #   npm install --global --prefix "$NODE_DIR" "node@${NODE_VERSION}" "npm@11"
fi
export PATH="$NODE_DIR/bin:$PATH"

want="$(pnpm_version)"
if [ "$(pnpm --version 2>/dev/null || true)" = "$want" ] && [ "$(command -v pnpm)" = "$NODE_DIR/bin/pnpm" ]; then
  log "pnpm $want já está instalado"
else
  log "instalando o pnpm $want (registry.npmjs.org)"
  if ! timeout 45 npm install --global --prefix "$NODE_DIR" --no-fund --no-audit --loglevel=error "pnpm@$want"; then
    log "FALHOU: 'npm install pnpm@$want' deu erro ou passou de 45 s."
    log "Causa provável: registry.npmjs.org fora da rede do ambiente (o nível Trusted libera) ou falha passageira."
    exit 1
  fi
fi

log "pronto: Node $(node --version), pnpm $(pnpm --version) em $NODE_DIR/bin"
