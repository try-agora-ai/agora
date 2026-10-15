#!/usr/bin/env bash
# Builds the `api` and `web` images and checks that they start with environment variables only,
# against a throwaway Postgres and Valkey on their own network. Runs in CI and on your machine.
set -euo pipefail
cd "$(dirname "$0")/.."

id="agora-smoke-$$"
cleanup() {
  docker rm -f "$id-web" "$id-api" "$id-postgres" "$id-redis" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker build -f apps/api/Dockerfile -t agora-api:smoke .
docker build -f apps/web/Dockerfile -t agora-web:smoke .

docker network create "$id" >/dev/null
docker run -d --name "$id-postgres" --network "$id" --network-alias postgres \
  -e POSTGRES_USER=agora -e POSTGRES_PASSWORD=agora -e POSTGRES_DB=agora_api postgres:18-alpine >/dev/null
docker run -d --name "$id-redis" --network "$id" --network-alias redis valkey/valkey:9.1-alpine >/dev/null

wait_for() { # wait_for <description> <command...>
  local what="$1"; shift
  for _ in $(seq 1 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "timed out waiting for: $what. Check the container logs with \`docker logs\`." >&2
  return 1
}
# The TCP port only opens after the entrypoint finishes preparing the database.
wait_for "postgres" docker exec "$id-postgres" pg_isready -h 127.0.0.1 -U agora -d agora_api

database_url="postgres://agora:agora@postgres:5432/agora_api"

echo "== api: refuses to start without a required variable"
if output=$(docker run --rm --network "$id" -e REDIS_URL=redis://redis:6379 agora-api:smoke 2>&1); then
  echo "the API started without API_DATABASE_URL; make it fail at startup when the variable is missing" >&2; exit 1
fi
echo "$output" | grep -q "API_DATABASE_URL" ||
  { echo "the startup error must name API_DATABASE_URL; got: $output" >&2; exit 1; }

echo "== api: migrations twice"
for _ in 1 2; do
  docker run --rm --network "$id" -e API_DATABASE_URL="$database_url" agora-api:smoke node dist/migrate.mjs
done

echo "== api and web up"
docker run -d --name "$id-api" --network "$id" --network-alias api -p 127.0.0.1::3000 \
  -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 \
  -e BETTER_AUTH_URL=http://localhost:8080/api/auth -e BETTER_AUTH_SECRET=smoke-test-secret-of-at-least-32-chars \
  -e GOOGLE_CLIENT_ID=smoke -e GOOGLE_CLIENT_SECRET=smoke -e MICROSOFT_CLIENT_ID=smoke -e MICROSOFT_CLIENT_SECRET=smoke \
  agora-api:smoke >/dev/null
docker run -d --name "$id-web" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://api:3000 agora-web:smoke >/dev/null
api="http://$(docker port "$id-api" 3000/tcp | head -n1)"
web="http://$(docker port "$id-web" 8080/tcp | head -n1)"

wait_for "GET /health on the api" curl -fsS "$api/health"
wait_for "home page on the web" curl -fsS "$web/"
curl -fsS "$api/health"; echo
curl -fsS "$web/" | grep -q '<div id="root">' ||
  { echo "the web did not serve the home page; check the web image build and its server config" >&2; exit 1; }
curl -fsS "$web/api/health" | grep -q '"status":"ok"' ||
  { echo "the web did not proxy /api to the API; check API_ORIGIN and the proxy config" >&2; exit 1; }

echo "== api: 503 with Redis down"
docker stop "$id-redis" >/dev/null
response=$(curl -s -w '\n%{http_code}' "$api/health")
echo "$response"
[ "$(echo "$response" | tail -n1)" = "503" ] && echo "$response" | grep -q '"redis":"down"' ||
  { echo "expected /health to return 503 naming Redis as down; fix the health check" >&2; exit 1; }

echo "api and web images start with environment variables only"
