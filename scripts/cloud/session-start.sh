#!/usr/bin/env bash
# Hook SessionStart (.claude/settings.json): prepara uma sessão do Claude Code na nuvem para
# rodar `pnpm verify` sem intervenção. Guia: docs/cloud.md
#
# Só age em sessão na nuvem. O Claude Code define CLAUDE_CODE_REMOTE=true na VM da sessão e
# nunca na máquina de quem roda localmente; fora da nuvem este script sai sem tocar em nada.
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi
set -Eeuo pipefail

# Com --hook, uma falha sai com código 0: o Claude só recebe no contexto a saída padrão de um
# hook SessionStart que termina com sucesso, e é ele quem precisa ler o que fazer.
HOOK_MODE=0
[ "${1:-}" = "--hook" ] && HOOK_MODE=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

NODE_DIR="${AGORA_NODE_DIR:-/opt/node24}"
# `services`: Postgres e Redis já instalados na imagem. `compose`: os contêineres do compose.yaml.
INFRA="${AGORA_CLOUD_INFRA:-services}"
LOG="${TMPDIR:-/tmp}/agora-cloud-session-start.log"
DB_USER=agora
DB_PASSWORD=agora # credencial pública de desenvolvimento, a mesma do compose.yaml e do CI
DB_NAME=agora_api
STARTED=$SECONDS
# O Claude Code cancela o hook em 600 s e descarta a saída. Todo comando externo roda com tempo
# limite, e a soma para aqui: assim sempre sobra tempo para imprimir a falha.
DEADLINE=$((STARTED + 570))
: >"$LOG"

fail() { # fail <o que falhou> <o que o agente deve fazer>
  echo "[agora-cloud] FALHOU: $1"
  echo "[agora-cloud] O que fazer: $2"
  echo "[agora-cloud] O ambiente NÃO está pronto: avise o usuário antes de começar qualquer tarefa."
  echo "[agora-cloud] Log completo: $LOG. Depois de corrigir, rode de novo: bash scripts/cloud/session-start.sh"
  [ "$HOOK_MODE" = 1 ] && exit 0
  exit 1
}

limit() { # limit <segundos>: o tempo pedido, cortado pelo que ainda resta do hook
  local left=$((DEADLINE - SECONDS))
  [ "$left" -ge 1 ] || left=1
  echo $(($1 < left ? $1 : left))
}

wait_for() { # wait_for <segundos> <sonda...>; a sonda tem de trazer o próprio tempo limite
  local until=$((SECONDS + $(limit "$1")))
  shift
  while :; do
    if "$@" >>"$LOG" 2>&1; then return 0; fi
    [ "$SECONDS" -lt "$until" ] || return 1
    sleep 1
  done
}

port_taken() { # algo aceita conexão TCP nesta porta de localhost?
  timeout 2 bash -c "exec 3<>/dev/tcp/127.0.0.1/$1" 2>/dev/null
}

taken_help() { # taken_help <porta> <serviço>
  echo "a porta $1 está ocupada por outro processo, que aceita a conexão e não responde como $2. Descubra qual com 'ss -ltnp | grep :$1', encerre-o e rode este script de novo. Se não puder encerrar, pare e avise o usuário."
}

# Qualquer erro não previsto também vira uma mensagem que o agente consegue ler.
trap 'fail "erro inesperado na linha $LINENO de scripts/cloud/session-start.sh" "leia o log e rode o script de novo com: bash -x scripts/cloud/session-start.sh"' ERR

as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi
}

# 1. Node 24 e pnpm (instalados pelo setup script do ambiente; refeitos aqui se faltarem).
if ! "$NODE_DIR/bin/node" --version 2>/dev/null | grep -q '^v24\.' || [ ! -x "$NODE_DIR/bin/pnpm" ]; then
  timeout "$(limit 150)" bash scripts/cloud/setup.sh >>"$LOG" 2>&1 ||
    fail "o Node 24 não está em $NODE_DIR e scripts/cloud/setup.sh não conseguiu instalar" \
      "rode 'bash scripts/cloud/setup.sh' e leia o erro. Se nodejs.org estiver bloqueado, use a alternativa comentada no script e avise o usuário para rever a rede do ambiente (docs/cloud.md)."
fi
export PATH="$NODE_DIR/bin:$PATH"
# Vale para todo comando que o Claude rodar depois nesta sessão.
if [ -n "${CLAUDE_ENV_FILE:-}" ] && ! grep -qsF "$NODE_DIR/bin" "$CLAUDE_ENV_FILE"; then
  echo "export PATH=\"$NODE_DIR/bin:\$PATH\"" >>"$CLAUDE_ENV_FILE"
fi

# 2. Dependências.
CI=true timeout "$(limit 240)" pnpm install --frozen-lockfile >>"$LOG" 2>&1 ||
  fail "'pnpm install --frozen-lockfile' não terminou em 4 minutos ou deu erro" \
    "rode 'pnpm install --frozen-lockfile' e leia o erro. Erro de rede indica que registry.npmjs.org não está liberado: o ambiente precisa do nível de rede Trusted."

# 3. Postgres e Redis.
PG_PORT=5432
REDIS_PORT=6379
# Sondas e comandos de banco: todos com tempo limite, para uma porta que aceita a conexão e não
# responde virar mensagem em vez de travar o hook.
psql_admin() { as_root timeout "$(limit 20)" runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qtA -p "$PG_PORT" "$@"; }
psql_app() { PGPASSWORD="$DB_PASSWORD" PGCONNECT_TIMEOUT=3 timeout 5 psql -h localhost -p "$PG_PORT" -U "$DB_USER" -qtA "$@"; }
pg_up() { timeout 5 pg_isready -q -t 3 -p "$PG_PORT"; }
redis_up() { timeout 3 redis-cli -p "$REDIS_PORT" ping 2>/dev/null | grep -q PONG; }

start_services() {
  command -v pg_lsclusters >/dev/null && command -v redis-cli >/dev/null ||
    fail "Postgres ou Redis não estão instalados nesta imagem" \
      "rode 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh' para subir os dois por docker compose."
  PG_PORT="$(pg_lsclusters -h | awk 'NR==1 {print $3}')"
  PG_PORT="${PG_PORT:-5432}"
  pg_up || as_root timeout "$(limit 30)" service postgresql start >>"$LOG" 2>&1 || true
  if ! wait_for 30 pg_up; then
    port_taken "$PG_PORT" && fail "o Postgres da imagem não subiu: a porta $PG_PORT está ocupada" "$(taken_help "$PG_PORT" "o Postgres")"
    fail "o Postgres da imagem não subiu em 30 segundos (porta $PG_PORT)" \
      "rode 'service postgresql start' e 'pg_lsclusters' e leia o log em /var/log/postgresql. Se não resolver, rode 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh'."
  fi
  # O usuário é superusuário, como no compose.yaml: os testes criam e apagam bancos.
  psql_admin >>"$LOG" 2>&1 <<SQL || fail "não consegui criar o usuário e o banco no Postgres" "leia $LOG; o comando roda psql como o usuário 'postgres' do sistema."
SELECT format('CREATE ROLE %I', '$DB_USER') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') \gexec
ALTER ROLE $DB_USER WITH LOGIN SUPERUSER PASSWORD '$DB_PASSWORD';
SELECT format('CREATE DATABASE %I OWNER %I', '$DB_NAME', '$DB_USER') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$DB_NAME') \gexec
SQL

  REDIS_PORT="$(awk '$1 == "port" {print $2}' /etc/redis/redis.conf 2>/dev/null | tail -n 1)"
  REDIS_PORT="${REDIS_PORT:-6379}"
  if ! redis_up; then
    # Porta já ocupada por algo que não é o Redis: tentar subir outro só esconderia a causa.
    port_taken "$REDIS_PORT" && ! wait_for 5 redis_up &&
      fail "o Redis da imagem não subiu: a porta $REDIS_PORT está ocupada" "$(taken_help "$REDIS_PORT" "o Redis")"
    as_root timeout "$(limit 20)" service redis-server start >>"$LOG" 2>&1 || true
    # O script de init do pacote do Ubuntu pode recusar o pidfile dentro de contêiner; nesse caso
    # sobe o mesmo binário com a mesma configuração, como o usuário 'redis'.
    wait_for 5 redis_up || as_root timeout "$(limit 15)" runuser -u redis -- redis-server /etc/redis/redis.conf --daemonize yes >>"$LOG" 2>&1 || true
  fi
  wait_for 15 redis_up ||
    fail "o Redis da imagem não subiu em 15 segundos (porta $REDIS_PORT)" \
      "rode 'redis-server --daemonize yes --port $REDIS_PORT' e 'redis-cli -p $REDIS_PORT ping'; o log fica em /var/log/redis. Se não resolver, rode 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh'."
}

start_compose() {
  docker_up() { timeout 5 docker info; }
  if ! docker_up >/dev/null 2>&1; then
    as_root timeout "$(limit 20)" service docker start >>"$LOG" 2>&1 || (as_root nohup dockerd >>"$LOG" 2>&1 &)
    wait_for 30 docker_up ||
      fail "o Docker não subiu em 30 segundos" \
        "rode 'docker info' e leia o erro. Sem Docker, use os serviços da imagem: 'AGORA_CLOUD_INFRA=services bash scripts/cloud/session-start.sh'."
  fi
  POSTGRES_PORT="$PG_PORT" REDIS_PORT="$REDIS_PORT" timeout "$(limit 150)" docker compose up -d --wait postgres redis >>"$LOG" 2>&1 ||
    fail "'docker compose up -d --wait postgres redis' não terminou em 150 segundos ou deu erro" \
      "rode 'docker compose up -d --wait postgres redis' e leia o erro. Falha ao baixar imagem indica rede sem o Docker Hub (nível Trusted libera). Alternativa: 'AGORA_CLOUD_INFRA=services bash scripts/cloud/session-start.sh'."
}

case "$INFRA" in
  services) start_services ;;
  compose) start_compose ;;
  *) fail "AGORA_CLOUD_INFRA='$INFRA' não existe" "use 'services' (padrão) ou 'compose'." ;;
esac

# 4. .env com as portas reais (o arquivo é ignorado pelo git; valores fora das portas são mantidos).
[ -f .env ] || cp .env.example .env
sed -E -i \
  -e "s|^(POSTGRES_PORT=).*|\1$PG_PORT|" \
  -e "s|^(REDIS_PORT=).*|\1$REDIS_PORT|" \
  -e "s|(@localhost:)[0-9]+/|\1$PG_PORT/|" \
  -e "s|(redis://localhost:)[0-9]+|\1$REDIS_PORT|" \
  .env

# 5. Confere pelo mesmo caminho que os testes usam: TCP em localhost, com usuário e senha.
wait_for 20 psql_app -d "$DB_NAME" -c 'SELECT 1' ||
  fail "o Postgres está no ar, mas não aceitou $DB_USER@localhost:$PG_PORT/$DB_NAME com senha" \
    "rode 'PGPASSWORD=$DB_PASSWORD psql -h localhost -p $PG_PORT -U $DB_USER -d $DB_NAME -c \"select 1\"' e leia o erro (pg_hba.conf precisa aceitar senha em 127.0.0.1 e ::1)."
PG_VERSION="$(psql_app -d postgres -c 'SHOW server_version' | awk '{print $1}')"
REDIS_VERSION="$(timeout 3 redis-cli -p "$REDIS_PORT" info server 2>/dev/null | tr -d '\r' | awk -F: '$1 == "redis_version" {print $2}')"

NOTE="Postgres e Redis são os serviços da imagem (o CI usa Postgres 18 e Redis 8): não rode 'pnpm infra:up' nem 'pnpm dev' nesta sessão."
[ "$INFRA" = compose ] && NOTE="Postgres e Redis são os contêineres do compose.yaml."
echo "[agora-cloud] No ar em $((SECONDS - STARTED))s: Node $(node --version), pnpm $(pnpm --version), Postgres $PG_VERSION em localhost:$PG_PORT (usuário $DB_USER, banco $DB_NAME), Redis ${REDIS_VERSION:-?} em localhost:$REDIS_PORT, .env escrito. Pronto para 'pnpm verify'. $NOTE"
