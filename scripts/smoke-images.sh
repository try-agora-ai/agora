#!/usr/bin/env bash
# Constrói as imagens de `api` e `web` e confere que sobem só com variáveis de ambiente,
# contra um Postgres e um Redis descartáveis numa rede própria. Roda no CI e na sua máquina.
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
docker run -d --name "$id-redis" --network "$id" --network-alias redis redis:8-alpine >/dev/null

wait_for() { # wait_for <descrição> <comando...>
  local what="$1"; shift
  for _ in $(seq 1 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "tempo esgotado esperando: $what" >&2
  return 1
}
# A porta TCP só abre depois que o entrypoint termina de preparar o banco.
wait_for "postgres" docker exec "$id-postgres" pg_isready -h 127.0.0.1 -U agora -d agora_api

database_url="postgres://agora:agora@postgres:5432/agora_api"

echo "== api: recusa subir sem variável obrigatória"
if output=$(docker run --rm --network "$id" -e REDIS_URL=redis://redis:6379 agora-api:smoke 2>&1); then
  echo "a API subiu sem API_DATABASE_URL" >&2; exit 1
fi
echo "$output" | grep -q "API_DATABASE_URL" || { echo "a mensagem não cita API_DATABASE_URL: $output" >&2; exit 1; }

echo "== api: migrations duas vezes"
for _ in 1 2; do
  docker run --rm --network "$id" -e API_DATABASE_URL="$database_url" agora-api:smoke node dist/migrate.mjs
done

echo "== api e web no ar"
docker run -d --name "$id-api" --network "$id" --network-alias api -p 127.0.0.1::3000 \
  -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 agora-api:smoke >/dev/null
docker run -d --name "$id-web" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://api:3000 agora-web:smoke >/dev/null
api="http://$(docker port "$id-api" 3000/tcp | head -n1)"
web="http://$(docker port "$id-web" 8080/tcp | head -n1)"

wait_for "GET /health na api" curl -fsS "$api/health"
wait_for "página inicial na web" curl -fsS "$web/"
curl -fsS "$api/health"; echo
curl -fsS "$web/" | grep -q '<div id="root">' || { echo "a web não serviu a página inicial" >&2; exit 1; }
curl -fsS "$web/api/health" | grep -q '"status":"ok"' || { echo "a web não encaminhou /api para a API" >&2; exit 1; }

echo "== api: 503 com o Redis fora"
docker stop "$id-redis" >/dev/null
status=$(curl -s -o /tmp/"$id"-health.json -w '%{http_code}' "$api/health")
cat /tmp/"$id"-health.json; echo; 
grep -q '"redis":"down"' /tmp/"$id"-health.json && [ "$status" = "503" ] || { echo "esperava 503 apontando o Redis, veio $status" >&2; exit 1; }
rm -f /tmp/"$id"-health.json

echo "imagens de api e web sobem só com variáveis de ambiente"
