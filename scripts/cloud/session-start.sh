#!/usr/bin/env bash
# SessionStart hook (.claude/settings.json): prepares a Claude Code cloud session to run
# `bun run verify` without intervention. Guide: docs/cloud.md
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
# `services`: the image's Postgres, and Valkey from compose.yaml (the image's Redis if that fails).
# `compose`: both from the compose.yaml containers.
INFRA="${AGORA_CLOUD_INFRA:-services}"
LOG="${TMPDIR:-/tmp}/agora-cloud-session-start.log"
DB_USER=agora
DB_PASSWORD=agora # public development credential, the same one as in compose.yaml and CI
DB_NAME=agora_api
STARTED=$SECONDS
# Claude Code cancels the hook at 600 s and discards the output. Every external command runs with
# a timeout, and their sum stops here: that way there is always time left to print the failure.
DEADLINE=$((STARTED + 570))
# Bound retained history across sessions; keep one previous log so rotation does not hide a fallback's cause.
if [ -f "$LOG" ] && [ "$(wc -c <"$LOG")" -ge 1048576 ]; then
  mv -f "$LOG" "$LOG.previous"
fi
printf '\n[agora-cloud] Session started at %s\n' "$(date -u +%FT%TZ)" >>"$LOG"

fail() { # fail <what failed> <what the agent should do>
  echo "[agora-cloud] FAILED: $1"
  echo "[agora-cloud] What to do: $2"
  echo "[agora-cloud] The environment is NOT ready: tell the user before starting any task."
  echo "[agora-cloud] Full log: $LOG (previous rotation: $LOG.previous). After fixing, run again: bash scripts/cloud/session-start.sh"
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

# 1. Node 24 and Bun (installed by the environment's setup script; redone here if missing). Bun does not switch to
# the version of `packageManager` on its own, so a different version also reinstalls it.
BUN_WANTED="$(sed -n 's/.*"packageManager": *"bun@\([0-9][0-9.]*\).*/\1/p' package.json | head -n 1)"
if ! "$NODE_DIR/bin/node" --version 2>/dev/null | grep -q '^v24\.' ||
  [ "$("$NODE_DIR/bin/bun" --version 2>/dev/null || true)" != "$BUN_WANTED" ]; then
  timeout "$(limit 150)" bash scripts/cloud/setup.sh >>"$LOG" 2>&1 ||
    fail "Node 24 or Bun $BUN_WANTED is not in $NODE_DIR and scripts/cloud/setup.sh could not install it" \
      "run 'bash scripts/cloud/setup.sh' and read the error. If nodejs.org is blocked, use the alternative commented in the script and tell the user to review the environment's network (docs/cloud.md)."
fi
export PATH="$NODE_DIR/bin:$PATH"
# Applies to every command Claude runs later in this session.
if [ -n "${CLAUDE_ENV_FILE:-}" ] && ! grep -qsF "$NODE_DIR/bin" "$CLAUDE_ENV_FILE"; then
  echo "export PATH=\"$NODE_DIR/bin:\$PATH\"" >>"$CLAUDE_ENV_FILE"
fi

# 2. Dependencies.
CI=true timeout "$(limit 240)" bun install --frozen-lockfile >>"$LOG" 2>&1 ||
  fail "'bun install --frozen-lockfile' did not finish in 4 minutes or failed" \
    "run 'bun install --frozen-lockfile' and read the error. A network error means registry.npmjs.org is not allowed: the environment needs the Trusted network level."

# 3. Postgres and Valkey. The variables and the compose service keep the name "redis" until the rename (ADR-0017).
PG_PORT=5432
REDIS_PORT=6379
# Set when the tests will run on the image's Redis because Valkey could not be started.
REDIS_FALLBACK=""
# Probes and database commands: all with a timeout, so that a port that accepts the connection
# and does not answer becomes a message instead of hanging the hook.
psql_admin() { as_root timeout "$(limit 20)" runuser -u postgres -- psql -v ON_ERROR_STOP=1 -qtA -p "$PG_PORT" "$@"; }
psql_app() { PGPASSWORD="$DB_PASSWORD" PGCONNECT_TIMEOUT=3 timeout 5 psql -h localhost -p "$PG_PORT" -U "$DB_USER" -qtA "$@"; }
pg_up() { timeout 5 pg_isready -q -t 3 -p "$PG_PORT"; }
redis_up() { timeout 3 redis-cli -p "$REDIS_PORT" ping 2>/dev/null | grep -q PONG; }
redis_info() { timeout 3 redis-cli -p "$REDIS_PORT" info server 2>/dev/null | tr -d '\r' | awk -F: -v field="$1" '$1 == field {print $2}'; }
docker_up() { timeout 5 docker info; }

start_docker() { # returns 1 instead of failing: the caller decides what the lack of Docker means
  command -v docker >/dev/null || return 1
  docker_up >/dev/null 2>&1 && return 0
  as_root timeout "$(limit 20)" service docker start >>"$LOG" 2>&1 || (as_root nohup dockerd >>"$LOG" 2>&1 &)
  wait_for 30 docker_up
}

# The same image and health check as CI and `bun run infra:up`: the "redis" service of compose.yaml.
start_valkey() {
  start_docker || return 1
  REDIS_PORT="$REDIS_PORT" timeout "$(limit 120)" docker compose up -d --wait redis >>"$LOG" 2>&1 && return 0
  # A container that was created but could not publish the port would keep the port from the fallback.
  timeout "$(limit 20)" docker compose rm -sf redis >>"$LOG" 2>&1 || true
  return 1
}

start_image_redis() {
  as_root timeout "$(limit 20)" service redis-server start >>"$LOG" 2>&1 || true
  # The Ubuntu package's init script may reject the pidfile inside a container; in that case
  # start the same binary with the same configuration, as the 'redis' user.
  wait_for 5 redis_up || as_root timeout "$(limit 15)" runuser -u redis -- redis-server /etc/redis/redis.conf --daemonize yes >>"$LOG" 2>&1 || true
}

# ADR-0128: the Core's migrations create the pgvector extension, which compose.yaml's image has and the system
# package of the image's Postgres may not. Only the Core's tests need it, so a failed install warns and goes on.
ensure_pgvector() {
  local available
  available="$(psql_admin -c "SELECT 1 FROM pg_available_extensions WHERE name = 'vector'" 2>>"$LOG" || true)"
  [ "$available" = 1 ] && return 0
  local major
  major="$(psql_admin -c "SHOW server_version_num" 2>>"$LOG" | cut -c1-2)"
  as_root timeout "$(limit 120)" apt-get install -y -q "postgresql-$major-pgvector" >>"$LOG" 2>&1 ||
    echo "[agora-cloud] pgvector is not installed for Postgres $major: the Core's tests (cargo test -p agora-core) need it; install postgresql-$major-pgvector or use AGORA_CLOUD_INFRA=compose." >&2
}

start_services() {
  command -v pg_lsclusters >/dev/null && command -v redis-cli >/dev/null ||
    fail "Postgres or Redis is not installed in this image" \
      "run 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh' to start Postgres and Valkey through docker compose."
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
  ensure_pgvector

  REDIS_PORT="$(awk '$1 == "port" {print $2}' /etc/redis/redis.conf 2>/dev/null | tail -n 1)"
  REDIS_PORT="${REDIS_PORT:-6379}"
  if ! redis_up; then
    # Port already taken by something that is neither Valkey nor Redis: trying to start another one would only hide the cause.
    port_taken "$REDIS_PORT" && ! wait_for 5 redis_up &&
      fail "neither Valkey nor the image's Redis could start: port $REDIS_PORT is taken" "$(taken_help "$REDIS_PORT" "Valkey or Redis")"
    # ADR-0017: Valkey first; the image only ships Redis 7.0, which is the stand-in when Docker or Docker Hub is missing.
    start_valkey || start_image_redis
  fi
  wait_for 15 redis_up ||
    fail "neither Valkey (docker compose) nor the image's Redis started within 15 seconds (port $REDIS_PORT)" \
      "run 'docker compose up -d --wait redis' and read the error; or 'redis-server --daemonize yes --port $REDIS_PORT' and 'redis-cli -p $REDIS_PORT ping' (log in /var/log/redis). If that does not fix it, run 'AGORA_CLOUD_INFRA=compose bash scripts/cloud/session-start.sh'."
  # Whatever answers on the port is identified, also when it was already up before this run.
  [ "$(redis_info server_name)" = valkey ] || REDIS_FALLBACK=true
}

start_compose() {
  start_docker ||
    fail "Docker is not installed or did not start within 30 seconds" \
      "run 'docker info' and read the error. Without Docker, use the image's services: 'AGORA_CLOUD_INFRA=services bash scripts/cloud/session-start.sh'."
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
  -e "/^AGORA_CLOUD_REDIS_FALLBACK=/d" \
  .env
# The test that requires Valkey reads this declaration and checks it instead (packages/domain/src/platform/redis.int.test.ts).
# Rewritten on every run, so that it never outlives the session that needed it.
[ -z "$REDIS_FALLBACK" ] || echo "AGORA_CLOUD_REDIS_FALLBACK=true" >>.env

# 5. Checks through the same path the tests use: TCP on localhost, with user and password.
wait_for 20 psql_app -d "$DB_NAME" -c 'SELECT 1' ||
  fail "Postgres is up, but did not accept $DB_USER@localhost:$PG_PORT/$DB_NAME with a password" \
    "run 'PGPASSWORD=$DB_PASSWORD psql -h localhost -p $PG_PORT -U $DB_USER -d $DB_NAME -c \"select 1\"' and read the error (pg_hba.conf must accept password auth on 127.0.0.1 and ::1)."
PG_VERSION="$(psql_app -d postgres -c 'SHOW server_version' | awk '{print $1}')"
if [ "$(redis_info server_name)" = valkey ]; then
  KEY_VALUE="Valkey $(redis_info valkey_version)"
else
  KEY_VALUE="Redis $(redis_info redis_version) (STAND-IN for Valkey)"
fi

NOTE="Postgres is the image's service (CI uses Postgres 18) and Valkey is the 'redis' container of compose.yaml, already up: do not run 'bun run infra:up' or 'bun run dev' in this session."
[ -n "$REDIS_FALLBACK" ] && NOTE="Postgres and Redis are the image's services (CI uses Postgres 18 and Valkey 9.1): do not run 'bun run infra:up' or 'bun run dev' in this session."
[ "$INFRA" = compose ] && NOTE="Postgres and Valkey are the compose.yaml containers."
echo "[agora-cloud] Up in $((SECONDS - STARTED))s: Node $(node --version), Bun $(bun --version), Postgres $PG_VERSION at localhost:$PG_PORT (user $DB_USER, database $DB_NAME), $KEY_VALUE at localhost:$REDIS_PORT, .env written. Ready for 'bun run verify'. $NOTE"
if [ -n "$REDIS_FALLBACK" ]; then
  echo "[agora-cloud] WARNING: Valkey could not be started (Docker or Docker Hub unavailable; see $LOG and $LOG.previous), so this session runs on the image's $KEY_VALUE. CI and production run Valkey 9.1."
  echo "[agora-cloud] What this means: .env carries AGORA_CLOUD_REDIS_FALLBACK=true, and the test that requires Valkey checks that declaration instead. A command newer than Redis 7.0 fails here and passes in CI: do not change code to please this server, and tell the user that the tests ran on the stand-in."
fi
