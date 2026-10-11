#!/usr/bin/env bash
# SessionStart hook (.claude/settings.json): prepares a Claude Code cloud session to run
# `pnpm verify` without intervention. Guide: docs/cloud.md
#
# Only acts in a cloud session. Claude Code sets CLAUDE_CODE_REMOTE=true on the session VM and
# never on the machine of someone running locally; outside the cloud this script exits without touching anything.
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi
set -Eeuo pipefail

# With --hook, a failure exits with code 0: Claude only gets in its context the standard output
# of a SessionStart hook that ends successfully, and Claude is the one who has to read what to do.
HOOK_MODE=0
[ "${1:-}" = "--hook" ] && HOOK_MODE=1

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

NODE_DIR="${AGORA_NODE_DIR:-/opt/node24}"
# `services`: Postgres and Redis already installed in the image. `compose`: the compose.yaml containers.
INFRA="${AGORA_CLOUD_INFRA:-services}"
LOG="${TMPDIR:-/tmp}/agora-cloud-session-start.log"
DB_USER=agora
DB_PASSWORD=agora # public development credential, the same one as in compose.yaml and CI
DB_NAME=agora_api
STARTED=$SECONDS
# Claude Code cancels the hook at 600 s and discards the output. Every external command runs with
# a timeout, and their sum stops here: that way there is always time left to print the failure.
DEADLINE=$((STARTED + 570))
: >"$LOG"

fail() { # fail <what failed> <what the agent should do>
  echo "[agora-cloud] FAILED: $1"
  echo "[agora-cloud] What to do: $2"
  echo "[agora-cloud] The environment is NOT ready: tell the user before starting any task."
  echo "[agora-cloud] Full log: $LOG. After fixing, run again: bash scripts/cloud/session-start.sh"
  [ "$HOOK_MODE" = 1 ] && exit 0
  exit 1
}

limit() { # limit <seconds>: the requested time, capped by what is left of the hook
  local left=$((DEADLINE - SECONDS))
  [ "$left" -ge 1 ] || left=1
  echo $(($1 < left ? $1 : left))
}

wait_for() { # wait_for <seconds> <probe...>; the probe must carry its own timeout
  local until=$((SECONDS + $(limit "$1")))
  shift
  while :; do
    if "$@" >>"$LOG" 2>&1; then return 0; fi
    [ "$SECONDS" -lt "$until" ] || return 1
    sleep 1
  done
}

port_taken() { # does something accept a TCP connection on this localhost port?
  timeout 2 bash -c "exec 3<>/dev/tcp/127.0.0.1/$1" 2>/dev/null
}

taken_help() { # taken_help <port> <service>
  echo "port $1 is taken by another process, which accepts the connection and does not answer as $2. Find out which one with 'ss -ltnp | grep :$1', stop it and run this script again. If you cannot stop it, stop and tell the user."
}

# Any unforeseen error also becomes a message the agent can read.
trap 'fail "unexpected error at line $LINENO of scripts/cloud/session-start.sh" "read the log and run the script again with: bash -x scripts/cloud/session-start.sh"' ERR

as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi
}

# 1. Node 24 and pnpm (installed by the environment's setup script; redone here if missing).
if ! "$NODE_DIR/bin/node" --version 2>/dev/null | grep -q '^v24\.' || [ ! -x "$NODE_DIR/bin/pnpm" ]; then
  timeout "$(limit 150)" bash scripts/cloud/setup.sh >>"$LOG" 2>&1 ||
    fail "Node 24 is not in $NODE_DIR and scripts/cloud/setup.sh could not install it" \
      "run 'bash scripts/cloud/setup.sh' and read the error. If nodejs.org is blocked, use the alternative commented in the script and tell the user to review the environment's network (docs/cloud.md)."
fi
export PATH="$NODE_DIR/bin:$PATH"
# Applies to every command Claude runs later in this session.
if [ -n "${CLAUDE_ENV_FILE:-}" ] && ! grep -qsF "$NODE_DIR/bin" "$CLAUDE_ENV_FILE"; then
  echo "export PATH=\"$NODE_DIR/bin:\$PATH\"" >>"$CLAUDE_ENV_FILE"
fi

# 2. Dependencies.
CI=true timeout "$(limit 240)" pnpm install --frozen-lockfile >>"$LOG" 2>&1 ||
  fail "'pnpm install --frozen-lockfile' did not finish in 4 minutes or failed" \
    "run 'pnpm install --frozen-lockfile' and read the error. A network error means registry.npmjs.org is not allowed: the environment needs the Trusted network level."

# 3. Postgres and Redis.
PG_PORT=5432
REDIS_PORT=6379
# Probes and database commands: all with a timeout, so that a port that accepts the connection
# and does not answer becomes a message instead of hanging the hook.
psql_admin() { as_root timeout "$(limit 20)" runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qtA -p "$PG_PORT" "$@"; }
psql_app() { PGPASSWORD="$DB_PASSWORD" PGCONNECT_TIMEOUT=3 timeout 5 psql -h localhost -p "$PG_PORT" -U "$DB_USER" -qtA "$@"; }
pg_up() { timeout 5 pg_isready -q -t 3 -p "$PG_PORT"; }
redis_up() { timeout 3 redis-cli -p "$REDIS_PORT" ping 2>/dev/null | grep -q PONG; }

start_services() {
  command -v pg_lsclusters >/dev/null && command -v redis-cli >/dev/null ||
    fail "Postgres or Redis is not installed in this image" \
      "run 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh' to start both through docker compose."
  PG_PORT="$(pg_lsclusters -h | awk 'NR==1 {print $3}')"
  PG_PORT="${PG_PORT:-5432}"
  pg_up || as_root timeout "$(limit 30)" service postgresql start >>"$LOG" 2>&1 || true
  if ! wait_for 30 pg_up; then
    port_taken "$PG_PORT" && fail "the image's Postgres did not start: port $PG_PORT is taken" "$(taken_help "$PG_PORT" "Postgres")"
    fail "the image's Postgres did not start within 30 seconds (port $PG_PORT)" \
      "run 'service postgresql start' and 'pg_lsclusters' and read the log in /var/log/postgresql. If that does not fix it, run 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh'."
  fi
  # The user is a superuser, as in compose.yaml: the tests create and drop databases.
  psql_admin >>"$LOG" 2>&1 <<SQL || fail "could not create the user and the database in Postgres" "read $LOG; the command runs psql as the system user 'postgres'."
SELECT format('CREATE ROLE %I', '$DB_USER') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') \gexec
ALTER ROLE $DB_USER WITH LOGIN SUPERUSER PASSWORD '$DB_PASSWORD';
SELECT format('CREATE DATABASE %I OWNER %I', '$DB_NAME', '$DB_USER') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$DB_NAME') \gexec
SQL

  REDIS_PORT="$(awk '$1 == "port" {print $2}' /etc/redis/redis.conf 2>/dev/null | tail -n 1)"
  REDIS_PORT="${REDIS_PORT:-6379}"
  if ! redis_up; then
    # Port already taken by something that is not Redis: trying to start another one would only hide the cause.
    port_taken "$REDIS_PORT" && ! wait_for 5 redis_up &&
      fail "the image's Redis did not start: port $REDIS_PORT is taken" "$(taken_help "$REDIS_PORT" "Redis")"
    as_root timeout "$(limit 20)" service redis-server start >>"$LOG" 2>&1 || true
    # The Ubuntu package's init script may reject the pidfile inside a container; in that case
    # start the same binary with the same configuration, as the 'redis' user.
    wait_for 5 redis_up || as_root timeout "$(limit 15)" runuser -u redis -- redis-server /etc/redis/redis.conf --daemonize yes >>"$LOG" 2>&1 || true
  fi
  wait_for 15 redis_up ||
    fail "the image's Redis did not start within 15 seconds (port $REDIS_PORT)" \
      "run 'redis-server --daemonize yes --port $REDIS_PORT' and 'redis-cli -p $REDIS_PORT ping'; the log is in /var/log/redis. If that does not fix it, run 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh'."
}

start_compose() {
  docker_up() { timeout 5 docker info; }
  if ! docker_up >/dev/null 2>&1; then
    as_root timeout "$(limit 20)" service docker start >>"$LOG" 2>&1 || (as_root nohup dockerd >>"$LOG" 2>&1 &)
    wait_for 30 docker_up ||
      fail "Docker did not start within 30 seconds" \
        "run 'docker info' and read the error. Without Docker, use the image's services: 'AGORA_CLOUD_INFRA=services bash scripts/cloud/session-start.sh'."
  fi
  POSTGRES_PORT="$PG_PORT" REDIS_PORT="$REDIS_PORT" timeout "$(limit 150)" docker compose up -d --wait postgres redis >>"$LOG" 2>&1 ||
    fail "'docker compose up -d --wait postgres redis' did not finish in 150 seconds or failed" \
      "run 'docker compose up -d --wait postgres redis' and read the error. A failure to pull an image means the network has no Docker Hub (the Trusted level allows it). Alternative: 'AGORA_CLOUD_INFRA=services bash scripts/cloud/session-start.sh'."
}

case "$INFRA" in
  services) start_services ;;
  compose) start_compose ;;
  *) fail "AGORA_CLOUD_INFRA='$INFRA' does not exist" "use 'services' (default) or 'compose'." ;;
esac

# 4. .env with the real ports (the file is ignored by git; values other than the ports are kept).
[ -f .env ] || cp .env.example .env
sed -E -i \
  -e "s|^(POSTGRES_PORT=).*|\1$PG_PORT|" \
  -e "s|^(REDIS_PORT=).*|\1$REDIS_PORT|" \
  -e "s|(@localhost:)[0-9]+/|\1$PG_PORT/|" \
  -e "s|(redis://localhost:)[0-9]+|\1$REDIS_PORT|" \
  .env

# 5. Checks through the same path the tests use: TCP on localhost, with user and password.
wait_for 20 psql_app -d "$DB_NAME" -c 'SELECT 1' ||
  fail "Postgres is up, but did not accept $DB_USER@localhost:$PG_PORT/$DB_NAME with a password" \
    "run 'PGPASSWORD=$DB_PASSWORD psql -h localhost -p $PG_PORT -U $DB_USER -d $DB_NAME -c \"select 1\"' and read the error (pg_hba.conf must accept password auth on 127.0.0.1 and ::1)."
PG_VERSION="$(psql_app -d postgres -c 'SHOW server_version' | awk '{print $1}')"
REDIS_VERSION="$(timeout 3 redis-cli -p "$REDIS_PORT" info server 2>/dev/null | tr -d '\r' | awk -F: '$1 == "redis_version" {print $2}')"

NOTE="Postgres and Redis are the image's services (CI uses Postgres 18 and Redis 8): do not run 'pnpm infra:up' or 'pnpm dev' in this session."
[ "$INFRA" = compose ] && NOTE="Postgres and Redis are the compose.yaml containers."
echo "[agora-cloud] Up in $((SECONDS - STARTED))s: Node $(node --version), pnpm $(pnpm --version), Postgres $PG_VERSION at localhost:$PG_PORT (user $DB_USER, database $DB_NAME), Redis ${REDIS_VERSION:-?} at localhost:$REDIS_PORT, .env written. Ready for 'pnpm verify'. $NOTE"
