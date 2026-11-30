#!/usr/bin/env bash
# Builds the `api`, `web`, `run-worker`, `core`, `credentials`, `connectors`, `call-bridge` and `meeting-gateway` images and checks that they start with
# environment variables only, against a throwaway Postgres (with pgvector), Valkey, S3 server and Temporal development server on
# their own network. Runs in CI and on your machine.
#
# `scripts/smoke-images.sh [group]`: with no group, all of them in sequence. A group builds only the images its checks
# start, so CI runs the groups as parallel jobs (#1084). The API's image comes in every group: its migrations make the
# database the others use, and its Node runs the fake receivers.
set -euo pipefail
cd "$(dirname "$0")/.."

group="${1:-all}"
case "$group" in
  all | api-web | run-worker | core-connectors | credentials | call-bridge | meeting-gateway) ;;
  *) echo "usage: scripts/smoke-images.sh [api-web | run-worker | core-connectors | credentials | call-bridge | meeting-gateway]" >&2; exit 2 ;;
esac
wants() { [ "$group" = all ] || [ "$group" = "$1" ]; }

# #335: random, not the PID, which is 3 in every reviewer's sandbox: two smokes at once would share their containers.
id="agora-smoke-$(date +%s)-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
env_probe_dir=""
cleanup() {
  docker rm -f -v "$id-web" "$id-web-down" "$id-web-ok" "$id-web-dies" "$id-web-stops" "$id-web-filter-dies" "$id-web-slow" "$id-web-refused" "$id-fake-api" "$id-api" "$id-holder" "$id-otel-api" "$id-otlp" "$id-postgres" "$id-redis" "$id-worker" \
    "$id-temporal" "$id-openai" "$id-otlp-worker" "$id-core" "$id-core-refused" "$id-otlp-core" "$id-credentials" \
    "$id-otlp-credentials" "$id-oauth" "$id-s3" "$id-connectors" "$id-otlp-connectors" "$id-bridge-api" "$id-bridge" \
    "$id-gateway-api" "$id-gateway" \
    >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  docker image rm "agora-api:$id" "agora-web:$id" "agora-api-env:$id" "agora-run-worker:$id" "agora-core:$id" \
    "agora-credentials:$id" "agora-connectors:$id" "agora-call-bridge:$id" "agora-meeting-gateway:$id" >/dev/null 2>&1 || true
  if [ -n "$env_probe_dir" ]; then rm -rf -- "$env_probe_dir"; fi
}
trap cleanup EXIT

# fails if: nested environment files enter a build layer, or example files are excluded
# Synthetic files live in a unique directory; existing package environment files are never touched.
if wants api-web; then
env_probe_dir=$(mktemp -d apps/api/.image-env.XXXXXX)
printf '%s\n' 'AGORA_BUILD_CONTEXT_CANARY=synthetic' > "$env_probe_dir/.env"
printf '%s\n' 'AGORA_BUILD_CONTEXT_CANARY=synthetic' > "$env_probe_dir/.env.production"
printf '%s\n' 'AGORA_BUILD_CONTEXT_CANARY=example' > "$env_probe_dir/.env.example"
echo "== build context: excludes nested environment files and keeps examples"
docker build --target build -f apps/api/Dockerfile -t "agora-api-env:$id" .
if ! docker run --rm --entrypoint /bin/sh "agora-api-env:$id" -c \
  'test ! -e "$1/.env" && test ! -e "$1/.env.production" && test -f "$1/.env.example"' _ "/repo/$env_probe_dir"; then
  echo "the build context must exclude nested .env files and preserve .env.example" >&2; exit 1
fi
fi

docker build -f apps/api/Dockerfile -t "agora-api:$id" .
if wants api-web; then docker build -f apps/web/Dockerfile -t "agora-web:$id" .; fi
if wants run-worker; then docker build -f apps/run-worker/Dockerfile -t "agora-run-worker:$id" .; fi
if wants core-connectors; then
  docker build -f apps/connectors/Dockerfile -t "agora-connectors:$id" .
  # The Core is built from rust/ alone (#238).
  docker build -f rust/crates/core/Dockerfile -t "agora-core:$id" rust
fi
# The credentials vault too (#243).
if wants credentials; then docker build -f rust/crates/credentials/Dockerfile -t "agora-credentials:$id" rust; fi
# The call's voice bridge (#1216).
if wants call-bridge; then docker build -f apps/call-bridge/Dockerfile -t "agora-call-bridge:$id" .; fi
# The meeting gateway (#1243).
if wants meeting-gateway; then docker build -f apps/meeting-gateway/Dockerfile -t "agora-meeting-gateway:$id" .; fi

# A cold worker can recover before a warm worker's DNS cache expires (#552).
if wants api-web; then node scripts/smoke-web-dns.mjs "agora-web:$id" "agora-api:$id"; fi

# Resolve from the tracked Compose file so dependency updates also reach this smoke test.
infra_images=$(docker compose --file compose.yaml config --images)
postgres_image=$(echo "$infra_images" | grep '^pgvector/pgvector:')
valkey_image=$(echo "$infra_images" | grep '^valkey/valkey:')
temporal_image=$(echo "$infra_images" | grep '^temporalio/temporal:')
s3_image=$(echo "$infra_images" | grep '^versity/versitygw:')

docker network create "$id" >/dev/null
docker run -d --name "$id-postgres" --network "$id" --network-alias postgres \
  -e POSTGRES_USER=agora -e POSTGRES_PASSWORD=agora -e POSTGRES_DB=agora_api "$postgres_image" >/dev/null
docker run -d --name "$id-redis" --network "$id" --network-alias redis "$valkey_image" >/dev/null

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

# The run worker's runs and the Connectors' upserts are workflows. Once per script: in the whole run the Connectors use
# the server the run worker's section started.
start_temporal() {
  if docker container inspect "$id-temporal" >/dev/null 2>&1; then return 0; fi
  docker run -d --name "$id-temporal" --network "$id" --network-alias temporal "$temporal_image" \
    server start-dev --ip 0.0.0.0 >/dev/null
  wait_for "temporal" docker exec "$id-temporal" temporal operator cluster health --address 127.0.0.1:7233
}

# The group api-web checks the migrations themselves, below; the other groups with the API only need the database.
if [ "$group" = run-worker ] || [ "$group" = call-bridge ] || [ "$group" = meeting-gateway ]; then
  docker run --rm --network "$id" -e API_DATABASE_URL="$database_url" "agora-api:$id" node dist/migrate.mjs >/dev/null
fi

# == The API and the web: group api-web.
if wants api-web; then
echo "== api: refuses to start without a required variable"
if output=$(docker run --rm --network "$id" -e REDIS_URL=redis://redis:6379 "agora-api:$id" 2>&1); then
  echo "the API started without API_DATABASE_URL; make it fail at startup when the variable is missing" >&2; exit 1
fi
echo "$output" | grep -q "API_DATABASE_URL" ||
  { echo "the startup error must name API_DATABASE_URL; got: $output" >&2; exit 1; }

# fails if: the image creates a database that does not exist instead of refusing (#28)
echo "== api: migrations refuse a database that does not exist"
if docker run --rm --network "$id" -e API_DATABASE_URL="postgres://agora:agora@postgres:5432/agora_missing" \
  "agora-api:$id" node dist/migrate.mjs; then
  echo "the image's migrations ran against a missing database; they must refuse without --create-database" >&2; exit 1
fi
if [ -n "$(docker exec "$id-postgres" psql -U agora -d agora_api -tAc "select 1 from pg_database where datname = 'agora_missing'")" ]; then
  echo "the image's migrations created the missing database; only --create-database may create it" >&2; exit 1
fi

echo "== api: migrations twice"
for _ in 1 2; do
  docker run --rm --network "$id" -e API_DATABASE_URL="$database_url" "agora-api:$id" node dist/migrate.mjs
done

# fails if: pg goes back into the bundle (or leaves the image), and the database spans vanish without an error
echo "== api: exports a Postgres span to the OTLP endpoint"
# A receiver that prints a line for each trace export holding a Postgres span; it runs on the API image's Node.
docker run -d --name "$id-otlp" --network "$id" --network-alias otlp --entrypoint node "agora-api:$id" -e '
  require("node:http").createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/v1/traces" && Buffer.concat(chunks).includes("postgresql")) console.log("postgres span");
      res.writeHead(200).end();
    });
  }).listen(4318);' >/dev/null
docker run -d --name "$id-otel-api" --network "$id" -p 127.0.0.1::3000 \
  -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 \
  -e BETTER_AUTH_URL=http://localhost:8080/api/auth -e BETTER_AUTH_SECRET=smoke-test-secret-of-at-least-32-chars \
  -e GOOGLE_CLIENT_ID=smoke -e GOOGLE_CLIENT_SECRET=smoke -e MICROSOFT_CLIENT_ID=smoke -e MICROSOFT_CLIENT_SECRET=smoke \
  -e RESEND_API_KEY=smoke -e RESEND_FROM="Ágora <no-reply@smoke.test>" \
  -e OTEL_EXPORTER_OTLP_ENDPOINT=http://otlp:4318 -e OTEL_SERVICE_NAME=agora-api-smoke -e OTEL_BSP_SCHEDULE_DELAY=200 \
  "agora-api:$id" >/dev/null
otel_api="http://$(docker port "$id-otel-api" 3000/tcp | head -n1)"
wait_for "GET /health on the api with telemetry" curl -fsS "$otel_api/health"
wait_for "a Postgres span at the OTLP receiver; check the pg external in apps/api build and node_modules in the image" \
  sh -c "docker logs '$id-otlp' 2>&1 | grep -q 'postgres span'"
docker rm -f -v "$id-otel-api" "$id-otlp" >/dev/null

echo "== api and web up"
start_api() {
  docker run -d --name "$id-api" --network "$id" --network-alias api -p 127.0.0.1::3000 \
    -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 \
    -e BETTER_AUTH_URL=http://localhost:8080/api/auth -e BETTER_AUTH_SECRET=smoke-test-secret-of-at-least-32-chars \
    -e GOOGLE_CLIENT_ID=smoke -e GOOGLE_CLIENT_SECRET=smoke -e MICROSOFT_CLIENT_ID=smoke -e MICROSOFT_CLIENT_SECRET=smoke \
    -e RESEND_API_KEY=smoke -e RESEND_FROM="Ágora <no-reply@smoke.test>" \
    "agora-api:$id" >/dev/null
}
api_ip() { docker inspect -f "{{(index .NetworkSettings.Networks \"$id\").IPAddress}}" "$id-api"; }
start_api
# 127.0.0.11 is Docker's own DNS on a user-defined network.
docker run -d --name "$id-web" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://api:3000 -e NGINX_RESOLVER=127.0.0.11 "agora-web:$id" >/dev/null
api="http://$(docker port "$id-api" 3000/tcp | head -n1)"
web="http://$(docker port "$id-web" 8080/tcp | head -n1)"

wait_for "GET /health on the api" curl -fsS "$api/health"
wait_for "home page on the web" curl -fsS "$web/"
curl -fsS "$api/health"; echo
curl -fsS "$web/" | grep -q '<div id="root">' ||
  { echo "the web did not serve the home page; check the web image build and its server config" >&2; exit 1; }
curl -fsS "$web/api/health" | grep -q '"status":"ok"' ||
  { echo "the web did not proxy /api to the API; check API_ORIGIN and the proxy config" >&2; exit 1; }

# fails if: the proxy stops removing the /api prefix on the stream route, which then answers 404 instead of 401
echo "== web: /api prefix removed on the realtime route"
problem=$(curl -s "$web/api/realtime?room=room_smoke")
echo "$problem" | grep -q '"status":401' ||
  { echo "/api/realtime through the web must reach the API's /realtime and get its 401; got: $problem" >&2; exit 1; }

# fails if: the proxy refuses a body the Library takes (#326), lets one byte past the Library's limit reach the API,
# answers it with something the screen cannot read, writes the file's name in its logs, or raises the other routes'
# limit. Without a session the API answers 401 from the Library's route: the body went through the proxy. The sizes are
# of the whole body, the form around the file included, because that is what nginx measures.
upload() { # upload <path> <bytes>: POSTs a form of exactly <bytes> through the web; prints the body, bytes sent, status
  local opening closing
  opening=$'--smoke326\r\nContent-Disposition: form-data; name="file"; filename="Quarterly-plan-326.txt"\r\n'
  opening+=$'Content-Type: text/plain\r\n\r\n'
  closing=$'\r\n--smoke326--\r\n'
  { printf '%s' "$opening"; head -c $(($2 - ${#opening} - ${#closing})) /dev/zero | tr '\0' x; printf '%s' "$closing"; } |
    curl -s -w '\n%{size_upload}\n%{http_code}' -X POST "$web/api$1" \
      -H 'Content-Type: multipart/form-data; boundary=smoke326' --data-binary @-
}
expect_upload() { # expect_upload <path> <bytes> <status> <who answers: api or proxy>
  local answer status sent body
  answer=$(upload "$1" "$2")
  status=$(echo "$answer" | tail -n1)
  sent=$(echo "$answer" | tail -n2 | head -n1)
  body=$(echo "$answer" | sed '$d' | sed '$d')
  [ "$status" = "$3" ] || { echo "POST /api$1 with $2 bytes through the web: expected $3, got $status: $body" >&2; exit 1; }
  if [ "$4" = api ]; then
    [ "$sent" = "$2" ] || { echo "POST /api$1 sent $sent bytes instead of $2" >&2; exit 1; }
    echo "$body" | grep -q '"requestId"' || { echo "POST /api$1 with $2 bytes: the API did not answer: $body" >&2; exit 1; }
  elif [ "$3" = 413 ] && [ "$1" = /library/files ]; then
    echo "$body" | grep -q '"code":"payload_too_large"' && ! echo "$body" | grep -q '"requestId"' ||
      { echo "POST /api$1 with $2 bytes: the proxy must refuse with the problem, alone: $body" >&2; exit 1; }
  fi
}
echo "== web: the Library's upload limit"
mib=$((1024 * 1024))
expect_upload /library/files $((2 * mib)) 401 api
# The API's limit for a file (50 MB unless set) and the room it leaves for the form around it.
expect_upload /library/files $((50 * mib + 64 * 1024)) 401 api
expect_upload /library/files $((50 * mib + 64 * 1024 + 1)) 413 proxy
expect_upload /workspaces $((2 * mib)) 413 proxy
if docker logs "$id-web" 2>&1 | grep -q "Quarterly-plan-326"; then
  echo "the web's logs carry the name of an uploaded file" >&2; exit 1
fi
# fails if: the web takes a LIBRARY_UPLOAD_MAX_BYTES the API refuses, and so a sum that overflows and turns the limit
# off (client_max_body_size 0), refuses one the API takes, or keeps running after refusing: started as it is deployed,
# through entrypoint.sh, the container must end with an error. The API's ceiling is Number.MAX_SAFE_INTEGER.
echo "== web: the Library's upload limit follows LIBRARY_UPLOAD_MAX_BYTES"
web_config() { # web_config <LIBRARY_UPLOAD_MAX_BYTES>: prints the config nginx would run with, or the startup error
  # The base image's entrypoint, which entrypoint.sh runs: entrypoint.sh itself ends with 1 whenever nginx ends.
  docker run --rm --entrypoint /docker-entrypoint.sh -e API_ORIGIN=http://api:3000 -e NGINX_RESOLVER=127.0.0.11 \
    -e LIBRARY_UPLOAD_MAX_BYTES="$1" "agora-web:$id" nginx -T 2>&1
}
for refused in 50MB 18446744073709486080 9007199254740992; do
  docker run -d --name "$id-web-refused" -e API_ORIGIN=http://api:3000 -e NGINX_RESOLVER=127.0.0.11 \
    -e LIBRARY_UPLOAD_MAX_BYTES="$refused" "agora-web:$id" >/dev/null
  # docker wait prints the exit status. Waited on from outside, so a web that ignores its stop signal cannot hang this.
  status=$(timeout 60 docker wait "$id-web-refused") || status="still running after 60 s"
  output=$(docker logs "$id-web-refused" 2>&1)
  docker rm -f -v "$id-web-refused" >/dev/null
  if [ "$status" = 0 ] || [ "$status" = "still running after 60 s" ]; then
    echo "the web ran with LIBRARY_UPLOAD_MAX_BYTES=$refused, which the API refuses (status $status): $output" >&2
    exit 1
  fi
  echo "$output" | grep -q "LIBRARY_UPLOAD_MAX_BYTES" ||
    { echo "the web's startup error for $refused must name LIBRARY_UPLOAD_MAX_BYTES; got: $output" >&2; exit 1; }
done
output=$(web_config 9007199254740991) ||
  { echo "the web refused LIBRARY_UPLOAD_MAX_BYTES=9007199254740991, which the API takes: $output" >&2; exit 1; }
echo "$output" | grep -q "client_max_body_size 9007199254806527;" ||
  { echo "the web's limit for 9007199254740991 must be 9007199254806527 bytes; got: $output" >&2; exit 1; }
docker rm -f -v "$id-web" >/dev/null
docker run -d --name "$id-web" --network "$id" -p 127.0.0.1::8080 -e API_ORIGIN=http://api:3000 \
  -e NGINX_RESOLVER=127.0.0.11 -e LIBRARY_UPLOAD_MAX_BYTES=$((3 * mib)) "agora-web:$id" >/dev/null
web="http://$(docker port "$id-web" 8080/tcp | head -n1)"
wait_for "home page on the web with a limit of 3 MB" curl -fsS "$web/"
expect_upload /library/files $((3 * mib + 64 * 1024)) 401 api
expect_upload /library/files $((3 * mib + 64 * 1024 + 1)) 413 proxy

# fails if: nginx keeps the address it resolved at startup and loses the API after it is redeployed elsewhere
echo "== web: finds the API again after it comes back on another address"
old_ip=$(api_ip)
docker rm -f -v "$id-api" >/dev/null
# A container started in between takes the freed address, or the allocator moves past it: either way the new API
# gets a different one.
docker run -d --name "$id-holder" --network "$id" "$valkey_image" >/dev/null
start_api
new_ip=$(api_ip)
[ "$new_ip" != "$old_ip" ] || { echo "the API came back on the same address; the check proves nothing" >&2; exit 1; }
api="http://$(docker port "$id-api" 3000/tcp | head -n1)"
wait_for "GET /health on the new api" curl -fsS "$api/health"
node scripts/wait-web-api.mjs "$web" "$id-web"
curl -fsS "$web/api/health" | grep -q '"status":"ok"' ||
  { echo "the recovered proxy did not return the API's healthy JSON" >&2; exit 1; }
docker rm -f -v "$id-holder" >/dev/null

# fails if: a location loses security headers through nginx inheritance, or the API enables CORS/HSTS
expect_header() {
  local headers="$1" expected="$2"
  echo "$headers" | grep -Fxi -- "$expected" >/dev/null ||
    { echo "missing response header: $expected" >&2; return 1; }
}
check_security_headers() {
  local url="$1" headers
  headers=$(curl -fsSI -H 'Origin: https://other.example' "$url" | tr -d '\r')
  expect_header "$headers" "X-Content-Type-Options: nosniff"
  expect_header "$headers" "X-Frame-Options: DENY"
  expect_header "$headers" "Referrer-Policy: strict-origin-when-cross-origin"
  if echo "$headers" | grep -Eqi '^(Strict-Transport-Security|Access-Control-Allow-Origin):'; then
    echo "unexpected HSTS or CORS response header at $url" >&2; return 1
  fi
  if echo "$headers" | grep -Eqi '^Server: nginx/'; then
    echo "nginx exposes its version at $url" >&2; return 1
  fi
}

echo "== web and api: security headers"
asset=$(docker exec "$id-web" find /usr/share/nginx/html/assets -type f -name '*.js' -print -quit)
[ -n "$asset" ] || { echo "the web build contains no JavaScript asset" >&2; exit 1; }
asset=${asset#/usr/share/nginx/html}
for path in / "$asset"; do
  check_security_headers "$web$path"
  headers=$(curl -fsSI "$web$path" | tr -d '\r')
  expect_header "$headers" "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
done
check_security_headers "$api/health"
# fails if: the image takes a wildcard into img-src, or the one origin it is given does not reach the header
echo "== web: img-src takes the one origin of the attachments' storage"
# Read whole before grep: with pipefail, grep -q leaving at the first match makes nginx -T fail on a closed pipe (#1177).
configuration=$(docker run --rm --entrypoint /docker-entrypoint.sh -e API_ORIGIN=http://api:3000 \
  -e NGINX_RESOLVER=127.0.0.11 -e ATTACHMENT_IMAGE_ORIGIN=https://storage.example.com "agora-web:$id" nginx -T 2>&1) ||
  { echo "$configuration" >&2; echo "the web did not start with ATTACHMENT_IMAGE_ORIGIN" >&2; exit 1; }
grep -qF 'set $attachment_image_src " https://storage.example.com";' <<<"$configuration" ||
  { echo "the web did not take ATTACHMENT_IMAGE_ORIGIN into its configuration" >&2; exit 1; }
if docker run --rm --entrypoint /docker-entrypoint.sh -e API_ORIGIN=http://api:3000 -e NGINX_RESOLVER=127.0.0.11 \
  -e ATTACHMENT_IMAGE_ORIGIN='https://*.example.com' "agora-web:$id" nginx -t >/dev/null 2>&1; then
  echo "the web started with a wildcard in ATTACHMENT_IMAGE_ORIGIN" >&2
  exit 1
fi
# fails if: nginx adds its own security headers on top of the ones the API sends through the proxy
proxied=$(curl -fsSI "$web/api/health" | tr -d '\r')
for name in X-Content-Type-Options X-Frame-Options Referrer-Policy; do
  [ "$(echo "$proxied" | grep -ci "^$name:")" = 1 ] ||
    { echo "/api/health through the web must carry $name exactly once" >&2; exit 1; }
done

# fails if: nginx serves the JavaScript, the CSS, the SVG or the home page without gzip (#454), compresses them on every
# request instead of sending the files compressed in the image's build, leaves out Vary, so a cache hands the gzip body
# to a client that cannot read it, or loses the immutable cache of /assets/ or the no-cache of the home page
echo "== web: JavaScript, CSS, SVG and the home page compressed in the build, with their cache headers"
expect_gzip() { # expect_gzip <path> <file in the image> <Cache-Control>
  local headers plain
  headers=$(curl -fsS -o /dev/null -D - -H 'Accept-Encoding: gzip' "$web$1" | tr -d '\r')
  expect_header "$headers" "Content-Encoding: gzip"
  expect_header "$headers" "Vary: Accept-Encoding"
  expect_header "$headers" "Cache-Control: $3"
  # Only gzip_static answers with the length of the file compressed in the build; nginx's own gzip streams it chunked.
  expect_header "$headers" "Content-Length: $(docker exec "$id-web" stat -c %s "$2.gz")" ||
    { echo "$1 is not the file compressed in the image's build ($2.gz)" >&2; return 1; }
  cmp -s <(curl -fsS -H 'Accept-Encoding: gzip' "$web$1" | gunzip) <(docker exec "$id-web" cat "$2") ||
    { echo "$1 compressed does not decompress to $2" >&2; return 1; }
  # A client without gzip still gets the file as it is.
  plain=$(curl -fsS -o /dev/null -D - "$web$1" | tr -d '\r')
  if echo "$plain" | grep -qi '^Content-Encoding:'; then
    echo "$1 is compressed for a client that does not accept gzip" >&2; return 1
  fi
  expect_header "$plain" "Cache-Control: $3"
}
html=/usr/share/nginx/html
for type in js css svg; do
  file=$(docker exec "$id-web" find "$html/assets" -type f -name "*.$type" -print -quit)
  [ -n "$file" ] || { echo "the web build contains no .$type asset" >&2; exit 1; }
  expect_gzip "${file#"$html"}" "$file" "public, max-age=31536000, immutable"
done
expect_gzip / "$html/index.html" "no-cache"
# #679: the sign-in and invite pages preload the entry's image; a Room's link gets the page without it.
expect_gzip /sign-in "$html/index.html" "no-cache"
expect_gzip /invite "$html/index.html" "no-cache"
expect_gzip /rooms/room_smoke "$html/app.html" "no-cache"
if docker exec "$id-web" grep -q 'agora-landscape' "$html/app.html"; then
  echo "app.html, served to a Room's link, still preloads the entry's image" >&2; exit 1
fi
# fails if: the API's JSON, which has no file to send compressed, goes through the web uncompressed
headers=$(curl -fsS -o /dev/null -D - -H 'Accept-Encoding: gzip' "$web/api/health" | tr -d '\r')
expect_header "$headers" "Content-Encoding: gzip"
expect_header "$headers" "Vary: Accept-Encoding"

# fails if: the proxy logs a callback's code or state, the Referer or the Authorization header, in its access log or in
# the error line nginx writes when the API is down; or its access line loses the status, the path without the query,
# the upstream's answer or the request ids (#321)
echo "== web: no OAuth code, state, Referer or Authorization in the proxy's logs, answered, refused or with the API down"
# A second web whose API address refuses connections: Valkey's host, on a port nothing listens on.
docker run -d --name "$id-web-down" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://redis:3000 -e NGINX_RESOLVER=127.0.0.11 "agora-web:$id" >/dev/null
web_down="http://$(docker port "$id-web-down" 8080/tcp | head -n1)"
wait_for "home page on the web whose API is down" curl -fsS "$web_down/"
canaries='AGORA_CODE_CANARY_321|AGORA_STATE_CANARY_321|AGORA_REFERER_CANARY_321|AGORA_BEARER_CANARY_321|AGORA_BASIC_CANARY_321'
basic=$(printf 'AGORA_BASIC_CANARY_321:secret' | base64)
send_canaries() { # send_canaries <url> <authorization>: prints the status, then the API's x-request-id when there is one
  curl -s -o /dev/null -D - -w '%{http_code}\n' -H "Authorization: $2" \
    -H 'Referer: http://web.test/connections?code=AGORA_REFERER_CANARY_321' "$1" | tr -d '\r' |
    awk 'tolower($1) == "x-request-id:" { id = $2 } /^[0-9]{3}$/ { status = $1 } END { print status; print id }'
}
query='code=AGORA_CODE_CANARY_321&state=AGORA_STATE_CANARY_321'
callbacks="/api/auth/callback/google /api/library/connections/callback"
answered=() # <path> <status> <API's request id>, one per request answered through the web
for path in $callbacks /api/health /library; do
  for authorization in "Bearer AGORA_BEARER_CANARY_321" "Basic $basic"; do
    answer=$(send_canaries "$web$path?$query" "$authorization")
    status=$(echo "$answer" | head -n1)
    case "$path:$status" in
      /api/health:200 | /library:200 | /api/auth/callback/google:302 | /api/library/connections/callback:401) ;;
      *) echo "unexpected status $status for $path through the web" >&2; exit 1 ;;
    esac
    answered+=("$path $status $(echo "$answer" | sed -n 2p)")
  done
done
# The routes whose query carries a code, a state or a sign-in token: the OAuth callbacks and the email link.
secret_routes="$callbacks /api/auth/magic-link/verify"
for path in $secret_routes; do
  status=$(send_canaries "$web_down$path?$query" "Basic $basic" | head -n1)
  [ "$status" = 502 ] || { echo "the web whose API is down answered $path with $status, not 502" >&2; exit 1; }
done
# fails if: the proxy logs a callback's query only when the API accepts it
# A stand-in for the API that accepts every request as a callback would: 302 to the web, with its own request id.
# On /realtime it sends one event and keeps the stream open without a second one, for the check below.
docker run -d --name "$id-fake-api" --network "$id" --network-alias fake-api --entrypoint node "agora-api:$id" -e '
  require("node:http").createServer((req, res) => {
    if (req.url.startsWith("/realtime")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: room.event\ndata: smoke-event-454\n\n");
      return;
    }
    res.writeHead(302, { location: "http://web.test/connections", "x-request-id": "req_smoke_accepted" }).end();
  }).listen(3000);' >/dev/null
docker run -d --name "$id-web-ok" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://fake-api:3000 -e NGINX_RESOLVER=127.0.0.11 "agora-web:$id" >/dev/null
web_ok="http://$(docker port "$id-web-ok" 8080/tcp | head -n1)"
wait_for "a callback accepted through the web" \
  sh -c "curl -s -o /dev/null -w '%{http_code}' '$web_ok/api/library/connections/callback' | grep -qx 302"

# fails if: the web forwards an internal route of the API other than the media server's and (ADR-0150) the payment
# provider's webhooks (#1272). The fake API answers 302 to everything, so a 404 here came from the proxy.
echo "== web: only the media and payment webhooks pass under /api/internal/"
for path in /api/internal/call-bridge/calls /api/internal/meeting-gateway/work /api/internal/calendar/invites \
  /api/%69nternal/call-bridge/calls /api//internal/meeting-gateway/work /api/internal/call-media/webhooks/x \
  /api/internal/payments/webhooks/x; do
  status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$web_ok$path")
  [ "$status" = 404 ] || { echo "$path through the web must stop at the proxy with 404; got $status" >&2; exit 1; }
done
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$web_ok/api/internal/call-media/webhooks")
[ "$status" = 302 ] ||
  { echo "the media webhook through the web must reach the API; got $status" >&2; exit 1; }
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$web_ok/api/internal/payments/webhooks")
[ "$status" = 302 ] ||
  { echo "the payment webhook through the web must reach the API; got $status" >&2; exit 1; }

# fails if: the proxy compresses or buffers the realtime stream, so an event waits for the next one, which may take
# minutes, before it reaches the browser (#454)
echo "== web: the realtime stream passes each event at once, uncompressed"
# A small event can pass even with nginx buffering on; resolve the SSE location and its includes (#491, #458).
# nginx writes diagnostics to stderr; merging them can insert text inside the configuration dump.
docker exec "$id-web-ok" nginx -T | node scripts/check-sse-proxy.mjs
# The stream never ends: curl gives up after 5 s (status 28) and prints what arrived by then.
stream=$(curl -sN -m 5 -D - -H 'Accept-Encoding: gzip' "$web_ok/api/realtime?room=room_smoke" | tr -d '\r' || true)
echo "$stream" | grep -qx 'data: smoke-event-454' ||
  { echo "the realtime stream through the web held its only event back for 5 s; got: $stream" >&2; exit 1; }
if echo "$stream" | grep -qi '^Content-Encoding:'; then
  echo "the realtime stream through the web is compressed: $stream" >&2; exit 1
fi
# Every file written in the container from here on is checked below: none may hold a request's secrets (#321).
# BusyBox's find compares whole seconds: after a second's wait, any later write is in a second past the marker's.
marker=$(docker exec "$id-web-ok" mktemp)
sleep 1
files_since_marker() { # files_since_marker <container>: the regular files written after the marker, the marker aside
  docker exec -u 0 "$1" find / -xdev -type f -newer "$marker" ! -path "$marker"
}
for path in $secret_routes; do
  for authorization in "Bearer AGORA_BEARER_CANARY_321" "Basic $basic"; do
    answer=$(send_canaries "$web_ok$path?$query" "$authorization")
    [ "$(echo "$answer" | head -n1)" = 302 ] && [ "$(echo "$answer" | sed -n 2p)" = req_smoke_accepted ] ||
      { echo "the web whose API accepts every callback answered $path with: $answer" >&2; exit 1; }
  done
done

# fails if: a route stops writing its errors, so an operational failure (here nginx cannot write a request body to its
# temporary directory) leaves no trace; or an error line keeps what nginx appends to it: the client's address, the
# server, the request line with its query, the Host and the Referer (ADR-0014)
echo "== web: an operational error reaches the standard error with neither the client's address nor the request"
docker exec -u 0 "$id-web-ok" chmod 000 /tmp/client_temp
post_large() { # post_large <url>: 32 KiB, more than nginx keeps in memory, with the Authorization and Referer canaries
  head -c 32768 /dev/zero | curl -s -m 5 -o /dev/null -w '%{http_code}' --data-binary @- -H "Authorization: Basic $basic" \
    -H 'Referer: http://web.test/connections?code=AGORA_REFERER_CANARY_321' "$1" || true # a timeout prints 000
}
denied=0
for path in /api/library/files /api/auth/sign-in/google $secret_routes; do
  status=$(post_large "$web_ok$path?$query")
  [ "$status" = 500 ] || { echo "a 32 KiB body to $path with no temporary directory got $status, not 500" >&2; exit 1; }
  denied=$((denied + 1))
  wait_for "the permission error for $path on the standard error of the web" sh -c \
    "[ \$(docker logs '$id-web-ok' 2>&1 >/dev/null | grep -cF 'Permission denied') -ge $denied ]"
done
errors=$(docker logs "$id-web-ok" 2>&1 >/dev/null | grep -F 'Permission denied')
if [ "$(echo "$errors" | grep -cE '\[crit\] .*\(13: Permission denied\)$')" != "$denied" ]; then
  echo "each permission error must end at nginx's message, with nothing appended after it:" >&2
  echo "$errors" >&2; exit 1
fi
# fails if: the raw error, with the code, the state, the Referer and the client's address, is kept in a file in the
# container, even one the filter reads and empties (#321)
no_secrets_in_files() { # no_secrets_in_files <container> <when>
  local kept written
  # -xdev keeps to the container's own filesystem: /proc, /sys and /dev are other mounts.
  kept=$(docker exec -u 0 "$1" find / -xdev -type f -exec grep -lE "$canaries|$basic" {} + || true) # grep exits 1 on no match
  [ -z "$kept" ] || { echo "a file in the web container keeps a request's code, state, Referer or Authorization $2:" >&2
    echo "$kept" >&2; exit 1; }
  # The client's address and the rest of the raw error line have no canary: no file may be written at all.
  written=$(files_since_marker "$1")
  [ -z "$written" ] || { echo "the web container wrote files $2:" >&2; echo "$written" >&2; exit 1; }
}
no_secrets_in_files "$id-web-ok" "after answering and failing requests"

for container in "$id-web" "$id-web-down" "$id-web-ok"; do
  for path in $callbacks; do
    wait_for "a line of $container for $path" sh -c "docker logs '$container' 2>&1 | grep -qF '$path'"
  done
  if docker logs "$container" 2>&1 | grep -Eq "$canaries|$basic"; then
    echo "the proxy's logs ($container) carry a code, a state, the Referer or the Authorization header:" >&2
    docker logs "$container" 2>&1 | grep -E "$canaries|$basic" >&2
    exit 1
  fi
  if docker logs "$container" 2>&1 >/dev/null | grep -Eq '(client|server|request|host|referrer|upstream): '; then
    echo "the proxy's errors ($container) carry the client's address or the request:" >&2
    docker logs "$container" 2>&1 >/dev/null | grep -E '(client|server|request|host|referrer|upstream): ' >&2
    exit 1
  fi
done
# What is left is enough to follow a request: the path without the query, the status, nginx's request id and, when the
# API answers with one, its own request id, which leads to the API's line. The login's callback answers with the
# identity library's response, which has no x-request-id.
for line in "${answered[@]}"; do
  read -r path status request <<<"$line"
  if [ -z "$request" ] && [ "$path" != /library ] && [ "$path" != /api/auth/callback/google ]; then
    echo "the API's answer to $path through the web has no x-request-id" >&2; exit 1
  fi
  docker logs "$id-web" 2>/dev/null | grep -F "\"api_request_id\":\"$request\"" | grep -F "\"path\":\"$path\"" |
    grep -F "\"status\":$status," | grep -Eq '"request_id":"[0-9a-f]{32}"' ||
    { echo "the proxy's access line for $path must carry its status $status and the request ids" >&2; exit 1; }
done
# With the API down, the failure stays visible on the access line: the upstream's status and address, and nginx's id.
for path in $secret_routes; do
  docker logs "$id-web-down" 2>/dev/null | grep -F "\"path\":\"$path\"" | grep -F '"status":502' |
    grep -F '"upstream_status":"502"' | grep -F '"upstream_addr":"' | grep -Eq '"request_id":"[0-9a-f]{32}"' ||
    { echo "the proxy's access line for $path with the API down must carry 502, the upstream's status and address" >&2; exit 1; }
  # Accepted, the line leads to the API's; failed inside nginx, it still says 500 with no upstream.
  docker logs "$id-web-ok" 2>/dev/null | grep -F "\"path\":\"$path\"" | grep -F '"status":302,' |
    grep -F '"api_request_id":"req_smoke_accepted"' | grep -Eq '"request_id":"[0-9a-f]{32}"' ||
    { echo "the proxy's access line for $path accepted by the API must carry 302 and the request ids" >&2; exit 1; }
  docker logs "$id-web-ok" 2>/dev/null | grep -F "\"path\":\"$path\"" | grep -F '"status":500,' |
    grep -F '"upstream_status":""' | grep -Eq '"request_id":"[0-9a-f]{32}"' ||
    { echo "the proxy's access line for $path failed inside nginx must carry 500 and nginx's request id" >&2; exit 1; }
done

# fails if: nginx waits on the error reader, so a paused reader stops the whole proxy; the errors pile up in a file while
# it is paused; the reader stops receiving after a pause or a reload; a reload leaves nginx stuck; or the reader, its
# filter or nginx dies and the container stays running, without its errors or without serving (#321)
echo "== web: the error reader paused, the proxy reloaded, the reader, its filter and nginx killed"
permission_errors() { docker logs "$1" 2>&1 >/dev/null | grep -cF 'Permission denied' || true; }
reader=$(docker exec "$id-web-ok" pgrep -o -x socat || true)
[ -n "$reader" ] || { echo "no error reader (socat) in the web container" >&2; exit 1; }
docker exec "$id-web-ok" kill -STOP "$reader"
# 400 errors are more than a pipe or a socket's buffer holds: a proxy that waits on the reader blocks before the end.
for _ in $(seq 1 400); do
  status=$(post_large "$web_ok/api/library/files")
  [ "$status" = 500 ] || { echo "with the error reader paused, a 32 KiB body got $status, not 500" >&2; exit 1; }
done
[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$web_ok/")" = 200 ] ||
  { echo "with the error reader paused, the web stopped serving its home page" >&2; exit 1; }
# Nothing grows without a bound: what the reader has not taken waits in the socket's buffer, which the kernel limits, and
# what does not fit is dropped.
no_secrets_in_files "$id-web-ok" "while the error reader was paused"
docker exec "$id-web-ok" kill -CONT "$reader"
# The errors sent while it was paused reach the standard error up to what the socket's buffer held; the rest is lost, by
# design. Whatever comes after the pause arrives.
paused=$(permission_errors "$id-web-ok")
[ "$paused" -le $((denied + 400)) ] || { echo "the web wrote $paused permission errors, more than $((denied + 400))" >&2; exit 1; }
status=$(post_large "$web_ok/api/library/files")
[ "$status" = 500 ] || { echo "after the pause, a 32 KiB body got $status, not 500" >&2; exit 1; }
wait_for "the permission error written after the pause" sh -c \
  "[ \$(docker logs '$id-web-ok' 2>&1 >/dev/null | grep -cF 'Permission denied') -gt $paused ]"
# Docker sends the signal to the container's first process, which must pass it on to nginx.
docker kill -s HUP "$id-web-ok" >/dev/null
wait_for "nginx reloaded after HUP" sh -c "docker logs '$id-web-ok' 2>&1 | grep -qF 'reconfiguring'"
before_reload=$(permission_errors "$id-web-ok")
status=$(post_large "$web_ok/api/library/files")
[ "$status" = 500 ] || { echo "after HUP, a 32 KiB body got $status, not 500" >&2; exit 1; }
wait_for "the permission error written after HUP" sh -c \
  "[ \$(docker logs '$id-web-ok' 2>&1 >/dev/null | grep -cF 'Permission denied') -gt $before_reload ]"
errors=$(docker logs "$id-web-ok" 2>&1 >/dev/null | grep -F 'Permission denied')
[ "$(echo "$errors" | grep -cvE '\[crit\] .*\(13: Permission denied\)$')" = 0 ] ||
  { echo "after the pause and the reload, an error line kept more than nginx's message:" >&2; echo "$errors" >&2; exit 1; }
no_secrets_in_files "$id-web-ok" "after the pause and the reload"
expect_exit_with_error() { # expect_exit_with_error <container> <what killed it>
  local code
  code=$(timeout 20 docker wait "$1") ||
    { echo "the web container kept running after $2; it must exit for whoever runs it to restart it" >&2; exit 1; }
  [ "$code" != 0 ] || { echo "the web container exited with 0 after $2, not with an error" >&2; exit 1; }
}
docker exec "$id-web-ok" kill "$reader"
expect_exit_with_error "$id-web-ok" "its error reader died"
docker run -d --name "$id-web-dies" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://fake-api:3000 -e NGINX_RESOLVER=127.0.0.11 "agora-web:$id" >/dev/null
web_dies="http://$(docker port "$id-web-dies" 8080/tcp | head -n1)"
wait_for "home page on the web whose nginx will be killed" curl -fsS "$web_dies/"
docker exec "$id-web-dies" sh -c 'kill -KILL "$(cat /tmp/nginx.pid)"'
expect_exit_with_error "$id-web-dies" "nginx died"
docker run -d --name "$id-web-filter-dies" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://fake-api:3000 -e NGINX_RESOLVER=127.0.0.11 "agora-web:$id" >/dev/null
wait_for "home page on the web whose error filter will be killed" \
  curl -fsS "http://$(docker port "$id-web-filter-dies" 8080/tcp | head -n1)/"
docker exec "$id-web-filter-dies" sh -c 'kill "$(pgrep -x awk)"'
expect_exit_with_error "$id-web-filter-dies" "its error filter died"
# fails if: the first process does not pass docker stop's signal on to nginx, which Docker then kills after the timeout
docker run -d --name "$id-web-stops" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://fake-api:3000 -e NGINX_RESOLVER=127.0.0.11 "agora-web:$id" >/dev/null
wait_for "home page on the web that will be stopped" curl -fsS "http://$(docker port "$id-web-stops" 8080/tcp | head -n1)/"
docker stop -t 20 "$id-web-stops" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$id-web-stops")
[ "$code" = 0 ] || { echo "docker stop ended the web container with $code; nginx must get the signal and exit 0" >&2; exit 1; }

# fails if: while the standard error does not drain, the error reader holds each error in a process of its own, with
# nothing to bound how many; the proxy stops serving meanwhile; or the errors stop arriving once it drains (#321)
echo "== web: a stalled standard error keeps the error reader's processes bounded and the proxy serving"
# The container's standard error goes through a pipe whose reader, cat, is paused below: a log collector that stops
# reading.
docker run -d --name "$id-web-slow" --network "$id" -p 127.0.0.1::8080 \
  -e API_ORIGIN=http://fake-api:3000 -e NGINX_RESOLVER=127.0.0.11 --entrypoint /bin/sh "agora-web:$id" -c '
  mkfifo /tmp/stderr
  cat /tmp/stderr >&2 &
  exec /usr/local/bin/agora-entrypoint.sh nginx -g "daemon off;" 2>/tmp/stderr' >/dev/null
web_slow="http://$(docker port "$id-web-slow" 8080/tcp | head -n1)"
wait_for "home page on the web whose standard error will stall" curl -fsS "$web_slow/"
docker exec -u 0 "$id-web-slow" chmod 000 /tmp/client_temp
processes() { docker exec "$1" sh -c 'ls -d /proc/[0-9]* | wc -l'; }
idle=$(processes "$id-web-slow")
stderr_reader=$(docker exec "$id-web-slow" pgrep -x cat)
docker exec "$id-web-slow" kill -STOP "$stderr_reader"
# 800 errors are more than the pipe holds, so the reader of nginx's errors is left waiting on the standard error.
for _ in $(seq 1 800); do
  status=$(post_large "$web_slow/api/library/files")
  [ "$status" = 500 ] || { echo "with the standard error stalled, a 32 KiB body got $status, not 500" >&2; exit 1; }
done
[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$web_slow/")" = 200 ] ||
  { echo "with the standard error stalled, the web stopped serving its home page" >&2; exit 1; }
# The same processes as when idle; only a sleep of the entrypoint's loop may come or go.
stalled=$(processes "$id-web-slow")
[ "$stalled" -le $((idle + 1)) ] ||
  { echo "with the standard error stalled, the web went from $idle processes to $stalled" >&2; exit 1; }
docker exec "$id-web-slow" kill -CONT "$stderr_reader"
wait_for "the errors held while the standard error stalled" sh -c \
  "[ \$(docker logs '$id-web-slow' 2>&1 >/dev/null | grep -cF 'Permission denied') -gt 0 ]"
drained=$(permission_errors "$id-web-slow")
status=$(post_large "$web_slow/api/library/files")
[ "$status" = 500 ] || { echo "after the standard error drained, a 32 KiB body got $status, not 500" >&2; exit 1; }
wait_for "the permission error written after the standard error drained" sh -c \
  "[ \$(docker logs '$id-web-slow' 2>&1 >/dev/null | grep -cF 'Permission denied') -gt $drained ]"
errors=$(docker logs "$id-web-slow" 2>&1 >/dev/null | grep -F 'Permission denied')
[ "$(echo "$errors" | grep -cvE '\[crit\] .*\(13: Permission denied\)$')" = 0 ] ||
  { echo "after the standard error stalled, an error line kept more than nginx's message:" >&2; echo "$errors" >&2; exit 1; }
docker rm -f -v "$id-web-down" "$id-web-ok" "$id-web-dies" "$id-web-stops" "$id-web-filter-dies" "$id-web-slow" "$id-fake-api" >/dev/null
fi

# == The run worker: group run-worker.
if wants run-worker; then
echo "== run-worker: refuses to start without a required variable"
if output=$(docker run --rm --network "$id" -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 \
  "agora-run-worker:$id" 2>&1); then
  echo "the run worker started without OPENAI_API_KEY; make it fail at startup when the variable is missing" >&2; exit 1
fi
echo "$output" | grep -q "OPENAI_API_KEY" ||
  { echo "the startup error must name OPENAI_API_KEY; got: $output" >&2; exit 1; }

# fails if: the worker image lacks the system CA certificates, so Temporal's native client cannot open TLS to Temporal
# Cloud (#189). Nothing listens on the address: with the certificates the connection is refused; without them the
# client gives up before connecting, with NativeCertsNotFound.
echo "== run-worker: the native Temporal client finds the CA certificates for TLS"
output=$(docker run --rm --entrypoint node "agora-run-worker:$id" -e '
  import("@temporalio/worker")
    .then(({ NativeConnection }) =>
      NativeConnection.connect({ address: "127.0.0.1:1", tls: true, connectTimeout: "2s" }))
    .then(() => console.log("connected"), (error) => console.log(String(error)))' 2>&1)
if echo "$output" | grep -q "NativeCertsNotFound"; then
  echo "the run worker image has no CA certificates; install ca-certificates in apps/run-worker/Dockerfile" >&2; exit 1
fi
echo "$output" | grep -q "TransportError" ||
  { echo "the TLS probe must fail on the refused connection; got: $output" >&2; exit 1; }

# fails if: the worker image does not start on node:24-slim, cannot load Temporal's native binary or the bundled
# workflows, or does not take a run from queued to done against Temporal's development server (#18); or, with the
# telemetry on, does not export the workflow's span (the interceptor bundled with the workflows, and its sink) and the
# model's span (#173)
echo "== run-worker: up, and a run's workflow concluded against Temporal's development server"
start_temporal
# The model is faked: the image speaks to it as to OpenAI, through OPENAI_BASE_URL.
docker run -d --name "$id-openai" --network "$id" --network-alias openai \
  -v "$PWD/scripts/smoke-fake-openai.mjs:/smoke/fake-openai.mjs:ro" --entrypoint node \
  "$(grep -m1 '^FROM node:24-slim' apps/run-worker/Dockerfile | awk '{print $2}')" /smoke/fake-openai.mjs >/dev/null
# A receiver that prints a line for each trace export holding the run's workflow span or the model's span.
docker run -d --name "$id-otlp-worker" --network "$id" --network-alias otlp-worker --entrypoint node \
  "agora-run-worker:$id" -e '
  require("node:http").createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (req.url === "/v1/traces" && body.includes("RunWorkflow:agentRunWorkflow")) console.log("workflow span");
      if (req.url === "/v1/traces" && body.includes("chat gpt-6-luna")) console.log("model span");
      res.writeHead(200).end();
    });
  }).listen(4318);' >/dev/null
docker run -d --name "$id-worker" --network "$id" \
  -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 -e TEMPORAL_ADDRESS=temporal:7233 \
  -e OPENAI_API_KEY=smoke-key-not-real -e OPENAI_BASE_URL=http://openai:8080/v1 -e SIGN_UP=invite \
  -e OTEL_EXPORTER_OTLP_ENDPOINT=http://otlp-worker:4318 -e OTEL_SERVICE_NAME=agora-run-worker-smoke \
  -e OTEL_BSP_SCHEDULE_DELAY=200 "agora-run-worker:$id" >/dev/null
wait_for "the run worker" sh -c "docker logs '$id-worker' 2>&1 | grep -q 'run worker started'"

# A workspace with an agent in its Room, a message that mentions it and its run, queued: what the API writes before it
# launches.
ids=(
  0199e5c2-0000-7000-8000-000000000001 # person
  0199e5c2-0000-7000-8000-000000000002 # workspace
  0199e5c2-0000-7000-8000-000000000003 # Room
  0199e5c2-0000-7000-8000-000000000004 # agent
  0199e5c2-0000-7000-8000-000000000005 # agent version
  0199e5c2-0000-7000-8000-000000000006 # run
)
docker exec -i "$id-postgres" psql -v ON_ERROR_STOP=1 -q -U agora -d agora_api >/dev/null <<SQL
begin;
insert into "user" (id, name, email) values ('${ids[0]}', 'Smoke', 'smoke@example.com');
insert into workspace (id, name, slug) values ('${ids[1]}', 'Smoke', 'smoke');
insert into workspace_member (id, workspace_id, user_id, role) values (gen_random_uuid(), '${ids[1]}', '${ids[0]}', 'owner');
insert into room (id, workspace_id, name, created_by, created_at, last_seq) values ('${ids[2]}', '${ids[1]}', 'General', '${ids[0]}', now(), 1);
insert into agent (id, workspace_id, name, current_version_id, created_by, created_at, status)
  values ('${ids[3]}', '${ids[1]}', 'Atlas', '${ids[4]}', '${ids[0]}', now(), 'active');
insert into agent_version (id, workspace_id, agent_id, number, name, description, instructions, model, created_by, created_at)
  values ('${ids[4]}', '${ids[1]}', '${ids[3]}', 1, 'Atlas', '', 'Answer with one word.', 'gpt-6-luna', '${ids[0]}', now());
insert into room_agent (id, workspace_id, room_id, agent_id, added_by, created_at, status)
  values (gen_random_uuid(), '${ids[1]}', '${ids[2]}', '${ids[3]}', '${ids[0]}', now(), 'active');
insert into room_event (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
  values (gen_random_uuid(), '${ids[1]}', '${ids[2]}', 1, gen_random_uuid(), 'message.posted', 'user', '${ids[0]}', '{"text": "@Atlas ping"}', now());
insert into run (id, workspace_id, room_id, agent_id, agent_version_id, trigger_seq, requested_by, status, created_at)
  values ('${ids[5]}', '${ids[1]}', '${ids[2]}', '${ids[3]}', '${ids[4]}', 1, '${ids[0]}', 'queued', now());
commit;
SQL
request="{\"runId\":\"${ids[5]}\",\"roomId\":\"${ids[2]}\",\"agentId\":\"${ids[3]}\",\"workspaceId\":\"${ids[1]}\",\"requestedBy\":\"${ids[0]}\",\"role\":\"owner\"}"
result=$(docker exec "$id-temporal" temporal workflow execute --address 127.0.0.1:7233 --type agentRunWorkflow \
  --task-queue agent-runs --workflow-id "run_${ids[5]}" --input "$request" --output json 2>&1) ||
  { echo "the run's workflow did not conclude; got: $result" >&2; docker logs "$id-worker" >&2; exit 1; }
echo "$result" | grep -q '"outcome": *"posted"' ||
  { echo "the run's workflow did not post the model's reply; got: $result" >&2; exit 1; }
# #19: the reply enters the Room's log as one message of the agent, pointing at the request.
reply=$(docker exec "$id-postgres" psql -U agora -d agora_api -tA -c \
  "select author_type || ':' || (payload->>'text') || ':' || (payload->>'replyToSeq') from room_event where type = 'message.posted' and author_type = 'agent'")
echo "$reply" | grep -q '^agent:.*pong.*:1$' ||
  { echo "the Room's log must have the agent's reply to seq 1; got: $reply" >&2; exit 1; }
states=$(docker exec "$id-postgres" psql -U agora -d agora_api -tA -c \
  "select string_agg(payload->>'status', ',' order by seq) from room_event where type = 'run.state_changed'")
[ "$states" = "working,done" ] ||
  { echo "the Room's log must have the run working, then done; got: $states" >&2; exit 1; }
wait_for "the run's workflow span at the OTLP receiver; check workflowInterceptorModules in bundle-workflows.ts" \
  sh -c "docker logs '$id-otlp-worker' 2>&1 | grep -q 'workflow span'"
wait_for "the model's span at the OTLP receiver; check the --import of dist/instrument.mjs in the worker's image" \
  sh -c "docker logs '$id-otlp-worker' 2>&1 | grep -q 'model span'"
docker rm -f -v "$id-otlp-worker" >/dev/null
fi

# == The Core and the Connectors, which index into it: group core-connectors.
if wants core-connectors; then
start_temporal
echo "== core: refuses to start without a required variable"
if output=$(docker run --rm --network "$id" -e CORE_CALLER_TOKENS=api=smoke-token-of-the-api-service-0000000000 "agora-core:$id" 2>&1); then
  echo "the Core started without CORE_DATABASE_URL; make it fail at startup when the variable is missing" >&2; exit 1
fi
echo "$output" | grep -q "CORE_DATABASE_URL is missing" ||
  { echo "the startup error must name CORE_DATABASE_URL; got: $output" >&2; exit 1; }

# fails if: the Core image cannot apply its migrations (pgvector among them), answer with its token or refuse a search
# without a filter; or, with the telemetry on, does not export the search's span (#238)
echo "== core: up twice on the same database, answers its caller and exports its spans"
docker exec "$id-postgres" psql -U agora -d agora_api -qc "create database agora_core"
core_token=smoke-token-of-the-api-service-0000000000
connectors_core_token=smoke-token-of-the-connectors-at-core-00
# The Core's table of chunks, empty when the migrations were not applied.
chunk_table() {
  docker exec "$id-postgres" psql -U agora -d agora_core -tAc "select coalesce(to_regclass('chunk')::text, '')"
}
# fails if: without the OpenAI key and without the fake chosen, the Core starts with the fake embedder and writes
# vectors of the wrong model (#504)
echo "== core: refuses to start without the OpenAI key unless the fake embedder is chosen, before any migration"
# Detached, so a Core that starts instead of refusing fails this step rather than holding the smoke forever.
docker run -d --name "$id-core-refused" --network "$id" \
  -e CORE_DATABASE_URL=postgres://agora:agora@postgres:5432/agora_core \
  -e CORE_CALLER_TOKENS="api=$core_token" "agora-core:$id" >/dev/null
wait_for "the Core without CORE_OPENAI_API_KEY and without CORE_EMBEDDER=fake to exit, not to start" \
  sh -c "[ \"\$(docker inspect -f '{{.State.Running}}' '$id-core-refused')\" = false ]"
output=$(docker logs "$id-core-refused" 2>&1)
[ "$(docker inspect -f '{{.State.ExitCode}}' "$id-core-refused")" != 0 ] ||
  { echo "the Core without CORE_OPENAI_API_KEY exited with 0; got: $output" >&2; exit 1; }
docker rm -f -v "$id-core-refused" >/dev/null
echo "$output" | grep -q "CORE_OPENAI_API_KEY is missing" ||
  { echo "the startup error must name CORE_OPENAI_API_KEY; got: $output" >&2; exit 1; }
created=$(chunk_table)
[ -z "$created" ] || { echo "the refused Core applied its migrations" >&2; exit 1; }
start_core() { # start_core [extra docker run options...]
  docker run -d --name "$id-core" --network "$id" --network-alias core -p 127.0.0.1::3100 \
    -e CORE_DATABASE_URL=postgres://agora:agora@postgres:5432/agora_core \
    -e CORE_CALLER_TOKENS="api=$core_token,connectors=$connectors_core_token" -e CORE_EMBEDDER=fake "$@" \
    "agora-core:$id" >/dev/null
}
start_core
core="http://$(docker port "$id-core" 3100/tcp | head -n1)"
wait_for "GET /health on the core" curl -fsS "$core/health"
# #504: the startup log names the embedder.
listening=$(docker logs "$id-core" 2>&1 | grep '"core listening"' || true)
echo "$listening" | grep -q '"embedder":"fake-v1"' ||
  { echo "the Core's startup log must name the fake embedder; got: $listening" >&2; exit 1; }
[ "$(chunk_table)" = "chunk" ] || { echo "the Core with the fake did not apply its migrations" >&2; exit 1; }
docker rm -f -v "$id-core" >/dev/null
# The same database again: the migrations are already there, and the Core starts all the same.
docker run -d --name "$id-otlp-core" --network "$id" --network-alias otlp-core --entrypoint node "agora-api:$id" -e '
  require("node:http").createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/v1/traces" && Buffer.concat(chunks).includes("core.search")) console.log("search span");
      res.writeHead(200).end();
    });
  }).listen(4318);' >/dev/null
# A low ceiling of text, so a small file sent to the Connectors below is cut by it (#246).
start_core -e OTEL_EXPORTER_OTLP_ENDPOINT=http://otlp-core:4318 -e OTEL_SERVICE_NAME=agora-core-smoke \
  -e CORE_MAX_DOCUMENT_TEXT_BYTES=4096
core="http://$(docker port "$id-core" 3100/tcp | head -n1)"
wait_for "GET /health on the core, started a second time" curl -fsS "$core/health"
workspace=workspace_0199e5c2-0000-7000-8000-000000000002
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$core/v1/data-sources" -H "content-type: application/json" \
  -d "{\"workspace_id\":\"$workspace\",\"external_id\":\"smoke\",\"name\":\"Smoke\",\"kind\":\"notion\"}")
[ "$status" = "401" ] || { echo "the Core answered a caller without a token with $status, not 401" >&2; exit 1; }
source=$(curl -fsS -X POST "$core/v1/data-sources" -H "authorization: Bearer $core_token" \
  -H "content-type: application/json" \
  -d "{\"workspace_id\":\"$workspace\",\"external_id\":\"smoke\",\"name\":\"Smoke\",\"kind\":\"notion\"}")
echo "$source" | grep -q '"data_source_id":"datasource_' ||
  { echo "the Core did not create the data source; got: $source" >&2; exit 1; }
refused=$(curl -s -X POST "$core/v1/search" -H "authorization: Bearer $core_token" -H "content-type: application/json" \
  -d '{"query":"anything","top_k":3}')
echo "$refused" | grep -q '"code":"filter_missing"' ||
  { echo "the Core must refuse a search without a filter with filter_missing; got: $refused" >&2; exit 1; }
data_source=$(echo "$source" | sed -E 's/.*"data_source_id":"([^"]+)".*/\1/')
curl -fsS -X POST "$core/v1/search" -H "authorization: Bearer $core_token" -H "content-type: application/json" \
  -d "{\"query\":\"anything\",\"top_k\":3,\"filter\":{\"workspace_id\":\"$workspace\",\"slices\":[{\"data_source_id\":\"$data_source\"}]}}" \
  | grep -q '"chunks":\[\]' || { echo "the Core's search inside the filter did not answer" >&2; exit 1; }
wait_for "the search's span at the OTLP receiver; check the telemetry of rust/crates/core" \
  sh -c "docker logs '$id-otlp-core' 2>&1 | grep -q 'search span'"

# fails if: the image of the Connectors lacks Dust's MIT notice, which the code derived from Dust's connector cites (#251)
echo "== connectors: the image carries the MIT notice of the code derived from Dust"
docker run --rm --entrypoint sh "agora-connectors:$id" -c 'grep -q "Permission is hereby granted" LICENSE-DUST' ||
  { echo "LICENSE-DUST is missing next to dist/ in the Connectors' image; copy it in apps/connectors/Dockerfile" >&2; exit 1; }

# fails if: the Connectors start on the API's database, or without their own (ADR-0004)
echo "== connectors: refuses to start without its own database, even with the API's"
if output=$(docker run --rm --network "$id" -e API_DATABASE_URL="$database_url" "agora-connectors:$id" 2>&1); then
  echo "the Connectors started without CONNECTORS_DATABASE_URL; make it fail at startup when the variable is missing" >&2
  exit 1
fi
echo "$output" | grep -q "CONNECTORS_DATABASE_URL is required" ||
  { echo "the startup error must name CONNECTORS_DATABASE_URL; got: $output" >&2; exit 1; }

# fails if: the image cannot apply its migrations twice, load Temporal's native binary and the bundled workflows, refuse
# a caller without the API's token, or take a document from the queue to the real Core, where a search finds it; or,
# with the telemetry on, does not export the upsert's workflow span (#244)
echo "== connectors: up twice on its own database; a document on the queue reaches the Core and a search finds it"
docker run -d --name "$id-s3" --network "$id" --network-alias s3 \
  -e ROOT_ACCESS_KEY_ID=smoke -e ROOT_SECRET_ACCESS_KEY=smoke-secret-of-the-s3-server --entrypoint /bin/sh \
  "$s3_image" -c "mkdir -p /data/agora-connectors && exec versitygw --port :7070 posix /data" >/dev/null
docker exec "$id-postgres" psql -U agora -d agora_api -qc "create database agora_connectors"
connectors_token=smoke-token-the-api-uses-on-connectors-0
start_connectors() { # start_connectors [extra docker run options...]
  docker run -d --name "$id-connectors" --network "$id" -p 127.0.0.1::3300 \
    -e CONNECTORS_DATABASE_URL=postgres://agora:agora@postgres:5432/agora_connectors \
    -e CONNECTORS_API_TOKEN="$connectors_token" \
    -e CONNECTORS_CORE_URL=http://core:3100 -e CONNECTORS_CORE_TOKEN="$connectors_core_token" \
    -e CONNECTORS_S3_ENDPOINT=http://s3:7070 -e CONNECTORS_S3_BUCKET=agora-connectors \
    -e CONNECTORS_S3_ACCESS_KEY_ID=smoke -e CONNECTORS_S3_SECRET_ACCESS_KEY=smoke-secret-of-the-s3-server \
    -e CONNECTORS_S3_FORCE_PATH_STYLE=true -e TEMPORAL_ADDRESS=temporal:7233 "$@" "agora-connectors:$id" >/dev/null
}
start_connectors
wait_for "the Connectors" sh -c "docker logs '$id-connectors' 2>&1 | grep -q 'connectors started'"
docker rm -f -v "$id-connectors" >/dev/null
# A receiver that prints a line for each trace export holding the upsert's workflow span.
docker run -d --name "$id-otlp-connectors" --network "$id" --network-alias otlp-connectors --entrypoint node \
  "agora-api:$id" -e '
  require("node:http").createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/v1/traces" && Buffer.concat(chunks).includes("RunWorkflow:upsertDocumentWorkflow")) {
        console.log("workflow span");
      }
      res.writeHead(200).end();
    });
  }).listen(4318);' >/dev/null
# The same database again: the migrations are already there, and the service starts all the same.
start_connectors -e OTEL_EXPORTER_OTLP_ENDPOINT=http://otlp-connectors:4318 \
  -e OTEL_SERVICE_NAME=agora-connectors-smoke -e OTEL_BSP_SCHEDULE_DELAY=200
connectors="http://$(docker port "$id-connectors" 3300/tcp | head -n1)"
wait_for "GET /health on the Connectors, started a second time" curl -fsS "$connectors/health"
document="{\"workspace_id\":\"$workspace\",\"data_source_id\":\"$data_source\",\"document_id\":\"smoke-page\",\"kind\":\"page\",\"title\":\"Smoke\",\"parents\":[\"smoke-page\"],\"sections\":[{\"level\":0,\"content\":\"The smoke canary walks at midnight.\"}],\"updated_at_ms\":1760000000000}"
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$connectors/v1/upserts" -H "content-type: application/json" \
  -d "$document")
[ "$status" = "401" ] || { echo "the Connectors answered a caller without the token with $status, not 401" >&2; exit 1; }
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$connectors/v1/upserts" \
  -H "authorization: Bearer $connectors_token" -H "content-type: application/json" -d "$document")
[ "$status" = "202" ] || { echo "the Connectors did not queue the document; got $status" >&2; exit 1; }
latest="$connectors/v1/upserts/latest?workspace_id=$workspace&data_source_id=$data_source&document_id=smoke-page"
wait_for "the upsert indexed; check the Connectors' logs (the Core, the S3 server, Temporal)" \
  sh -c "curl -fsS -H 'authorization: Bearer $connectors_token' '$latest' | grep -q '\"status\":\"indexed\"'"
found=$(curl -fsS -X POST "$core/v1/search" -H "authorization: Bearer $core_token" -H "content-type: application/json" \
  -d "{\"query\":\"canary midnight\",\"top_k\":3,\"filter\":{\"workspace_id\":\"$workspace\",\"slices\":[{\"data_source_id\":\"$data_source\"}]}}")
echo "$found" | grep -q '"document_id":"smoke-page"' ||
  { echo "the Core's search did not find the document the queue took to it; got: $found" >&2; exit 1; }

# fails if: a file sent to the Connectors does not reach the Core's data source of its Connection, where a search
# inside that data source finds it, or a text past the Core's ceiling is not listed as indexed and cut (#246)
echo "== connectors: a file sent is indexed and found in its data source; one past the ceiling is cut; a PDF is extracted"
connection=connection_0199e5c2-0000-7000-8000-0000000000c1
# #298: who sent the file, as the API names the person it authenticated.
uploader=user_0199e5c2-0000-7000-8000-0000000000d1
send_file() { # send_file <name> <kind>, the file's text on the standard input
  curl -fsS -X POST "$connectors/v1/files" -H "authorization: Bearer $connectors_token" -F "file=@-" \
    -F "metadata={\"workspace_id\":\"$workspace\",\"connection_id\":\"$connection\",\"data_source_id\":\"$data_source\",\"name\":\"$1\",\"kind\":\"$2\",\"uploaded_by\":\"$uploader\"}"
}
file_id_of() { sed -E 's/.*"file_id":"([^"]+)".*/\1/'; }
plan=$(printf '# Plan\nThe lighthouse keeper counts herons at dawn.\n' | send_file Plan.md md | file_id_of)
long=$(head -c 5000 /dev/zero | tr '\0' 'a' | send_file Long.txt txt | file_id_of)
files="$connectors/v1/files?workspace_id=$workspace&connection_id=$connection"
wait_for "the Markdown file indexed; check the Connectors' logs" \
  sh -c "curl -fsS -H 'authorization: Bearer $connectors_token' '$files' | grep -Eq '\"file_id\":\"$plan\"[^}]*\"status\":\"indexed\"'"
wait_for "the text past the Core's ceiling indexed and cut, with the 4096 bytes the Core kept" \
  sh -c "curl -fsS -H 'authorization: Bearer $connectors_token' '$files' | grep -Eq '\"file_id\":\"$long\"[^}]*\"status\":\"truncated\",\"text_bytes\":4096'"
found=$(curl -fsS -X POST "$core/v1/search" -H "authorization: Bearer $core_token" -H "content-type: application/json" \
  -d "{\"query\":\"lighthouse herons\",\"top_k\":3,\"filter\":{\"workspace_id\":\"$workspace\",\"slices\":[{\"data_source_id\":\"$data_source\"}]}}")
echo "$found" | grep -q "\"document_id\":\"$plan\"" ||
  { echo "the Core's search in the data source did not find the file sent; got: $found" >&2; exit 1; }
# fails if: the Connectors cannot reach the Core's extraction from their image, a PDF's text is not found, or a PDF
# without text is not listed as failed with its reason (#249)
fixtures=rust/crates/core/tests/fixtures
pdf=$(send_file Plan.pdf pdf <"$fixtures/plan.pdf" | file_id_of)
scan=$(send_file Scan.pdf pdf <"$fixtures/image-only.pdf")
echo "$scan" | grep -q '"status":"failed","text_bytes":null,"failure_code":"no_extractable_text"' ||
  { echo "a PDF without text was not listed as failed with no_extractable_text; got: $scan" >&2; exit 1; }
wait_for "the PDF indexed; check the Connectors' and the Core's logs" \
  sh -c "curl -fsS -H 'authorization: Bearer $connectors_token' '$files' | grep -Eq '\"file_id\":\"$pdf\"[^}]*\"status\":\"indexed\"'"
found=$(curl -fsS -X POST "$core/v1/search" -H "authorization: Bearer $core_token" -H "content-type: application/json" \
  -d "{\"query\":\"kiwi harvest Ostrava warehouse\",\"top_k\":3,\"filter\":{\"workspace_id\":\"$workspace\",\"slices\":[{\"data_source_id\":\"$data_source\"}]}}")
echo "$found" | grep -q "\"document_id\":\"$pdf\"" ||
  { echo "the Core's search did not find the PDF sent by a phrase of it; got: $found" >&2; exit 1; }
# fails if: a file removed through the Connectors is still found by the real Core's search, or a Connection removed
# leaves its data source's documents in it (#316)
echo "== connectors: a removed file leaves the Core's search, and a removed Connection takes its data source out"
search_core() { # search_core <query>: the Core's search in the data source of the Connection
  curl -fsS -X POST "$core/v1/search" -H "authorization: Bearer $core_token" -H "content-type: application/json" \
    -d "{\"query\":\"$1\",\"top_k\":3,\"filter\":{\"workspace_id\":\"$workspace\",\"slices\":[{\"data_source_id\":\"$data_source\"}]}}"
}
removed=$(curl -fsS -X POST "$connectors/v1/files/$plan/remove" -H "authorization: Bearer $connectors_token" \
  -H "content-type: application/json" -d "{\"workspace_id\":\"$workspace\"}")
echo "$removed" | grep -q '"removed":true' || { echo "the Connectors did not remove the file; got: $removed" >&2; exit 1; }
found=$(search_core "lighthouse herons")
if echo "$found" | grep -q "\"document_id\":\"$plan\""; then
  echo "the Core's search still finds the file removed; got: $found" >&2; exit 1
fi
removed=$(curl -fsS -X POST "$connectors/v1/connections/remove" -H "authorization: Bearer $connectors_token" \
  -H "content-type: application/json" \
  -d "{\"workspace_id\":\"$workspace\",\"connection_id\":\"$connection\",\"data_source_id\":\"$data_source\"}")
echo "$removed" | grep -q '"removed":true' ||
  { echo "the Connectors did not remove the Connection; got: $removed" >&2; exit 1; }
for query in "kiwi harvest Ostrava warehouse" "canary midnight"; do
  found=$(search_core "$query")
  echo "$found" | grep -q '"chunks":\[\]' ||
    { echo "the Core's search still finds a document of the removed data source for \"$query\"; got: $found" >&2; exit 1; }
done
wait_for "the upsert's workflow span at the OTLP receiver; check workflowInterceptorModules in apps/connectors" \
  sh -c "docker logs '$id-otlp-connectors' 2>&1 | grep -q 'workflow span'"
docker rm -f -v "$id-connectors" "$id-otlp-connectors" "$id-s3" "$id-core" "$id-otlp-core" >/dev/null
fi

# == The credentials vault: group credentials.
if wants credentials; then
echo "== credentials: refuses to start without its key"
credentials_database=postgres://agora:agora@postgres:5432/agora_credentials
if output=$(docker run --rm --network "$id" -e CREDENTIALS_DATABASE_URL="$credentials_database" \
  -e CREDENTIALS_CALLER_TOKENS=api=smoke-token-of-the-api-service-0000000000 "agora-credentials:$id" 2>&1); then
  echo "the vault started without CREDENTIALS_ENCRYPTION_KEY; make it fail at startup when the key is missing" >&2; exit 1
fi
echo "$output" | grep -q "CREDENTIALS_ENCRYPTION_KEY is missing" ||
  { echo "the startup error must name CREDENTIALS_ENCRYPTION_KEY; got: $output" >&2; exit 1; }

# fails if: the vault's image cannot apply its migrations, store a credential with the API's token, refuse that token
# a reading of the access token while the Connectors' token gets it; or, with the telemetry on, does not export the
# request's span (#243)
echo "== credentials: up twice on the same database, tokens by service and its spans exported"
docker exec "$id-postgres" psql -U agora -d agora_api -qc "create database agora_credentials"
credentials_api=smoke-token-of-the-api-service-0000000000
credentials_connectors=smoke-token-of-the-connectors-service-000
start_credentials() { # start_credentials [extra docker run options...]
  docker run -d --name "$id-credentials" --network "$id" -p 127.0.0.1::3200 \
    -e CREDENTIALS_DATABASE_URL="$credentials_database" \
    -e CREDENTIALS_ENCRYPTION_KEY=00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff \
    -e CREDENTIALS_CALLER_TOKENS="api=$credentials_api,connectors=$credentials_connectors" "$@" \
    "agora-credentials:$id" >/dev/null
}
start_credentials
credentials="http://$(docker port "$id-credentials" 3200/tcp | head -n1)"
wait_for "GET /health on the vault" curl -fsS "$credentials/health"
docker rm -f -v "$id-credentials" >/dev/null
docker run -d --name "$id-otlp-credentials" --network "$id" --network-alias otlp-credentials --entrypoint node \
  "agora-api:$id" -e '
  require("node:http").createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/v1/traces" && Buffer.concat(chunks).includes("POST /v1/credentials")) console.log("store span");
      res.writeHead(200).end();
    });
  }).listen(4318);' >/dev/null
start_credentials -e OTEL_EXPORTER_OTLP_ENDPOINT=http://otlp-credentials:4318 -e OTEL_SERVICE_NAME=agora-credentials-smoke
credentials="http://$(docker port "$id-credentials" 3200/tcp | head -n1)"
wait_for "GET /health on the vault, started a second time" curl -fsS "$credentials/health"
credential_body='{"workspace_id":"workspace_0199e5c2-0000-7000-8000-000000000002","connection_id":"connection_0199e5c2-0000-7000-8000-000000000007","provider":"notion","tokens":{"access_token":"smoke-access-token","refresh_token":null,"access_token_expires_at_ms":null},"account":{"id":"smoke","name":null,"email":null}}'
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$credentials/v1/credentials" -H "content-type: application/json" \
  -d "$credential_body")
[ "$status" = "401" ] || { echo "the vault answered a caller without a token with $status, not 401" >&2; exit 1; }
stored=$(curl -fsS -X POST "$credentials/v1/credentials" -H "authorization: Bearer $credentials_api" \
  -H "content-type: application/json" -d "$credential_body")
echo "$stored" | grep -q '"credential_id":"credential_' ||
  { echo "the vault did not store the credential; got: $stored" >&2; exit 1; }
credential_id=$(echo "$stored" | sed -E 's/.*"credential_id":"([^"]+)".*/\1/')
one="{\"workspace_id\":\"workspace_0199e5c2-0000-7000-8000-000000000002\",\"credential_id\":\"$credential_id\"}"
refused=$(curl -s -X POST "$credentials/v1/credentials/access-token" -H "authorization: Bearer $credentials_api" \
  -H "content-type: application/json" -d "$one")
echo "$refused" | grep -q '"code":"forbidden"' ||
  { echo "the vault must refuse the API's token a reading of the access token; got: $refused" >&2; exit 1; }
curl -fsS -X POST "$credentials/v1/credentials/access-token" -H "authorization: Bearer $credentials_connectors" \
  -H "content-type: application/json" -d "$one" | grep -q '"access_token":"smoke-access-token"' ||
  { echo "the vault did not give the Connectors the access token" >&2; exit 1; }
sealed=$(docker exec "$id-postgres" psql -U agora -d agora_credentials -tAc \
  "select count(*) from credential where position('smoke-access-token'::bytea in encrypted_access_token) > 0")
[ "$sealed" = "0" ] || { echo "the vault stored the access token in plain text" >&2; exit 1; }
wait_for "the store's span at the OTLP receiver; check the telemetry of rust/crates/credentials" \
  sh -c "docker logs '$id-otlp-credentials' 2>&1 | grep -q 'store span'"
docker rm -f -v "$id-credentials" "$id-otlp-credentials" >/dev/null

# fails if: the vault's image cannot build Google's address with drive.readonly, offline and consent, exchange a code at
# the provider for a credential with the account that authorized, or hand its access token to the Connectors (#247)
echo "== credentials: the OAuth flow of Google against a fake provider"
docker run -d --name "$id-oauth" --network "$id" --network-alias oauth \
  -v "$PWD/scripts/smoke-fake-oauth.mjs:/smoke/fake-oauth.mjs:ro" --entrypoint node \
  "$(grep -m1 '^FROM node:24-slim' apps/run-worker/Dockerfile | awk '{print $2}')" /smoke/fake-oauth.mjs >/dev/null
# #1138: the vault answers 502 when the provider is not listening yet, as on a fast runner.
wait_for "the fake OAuth provider" sh -c "docker logs '$id-oauth' 2>&1 | grep -q 'fake OAuth listening'"
start_credentials -e CREDENTIALS_GOOGLE_CLIENT_ID=smoke-client -e CREDENTIALS_GOOGLE_CLIENT_SECRET=smoke-client-secret \
  -e CREDENTIALS_GOOGLE_TOKEN_URL=http://oauth:8090/google/token \
  -e CREDENTIALS_GOOGLE_ACCOUNT_URL=http://oauth:8090/google/about
credentials="http://$(docker port "$id-credentials" 3200/tcp | head -n1)"
wait_for "GET /health on the vault, with Google's client" curl -fsS "$credentials/health"
redirect=http://web.test/api/library/connections/callback
address=$(curl -fsS -X POST "$credentials/v1/oauth/authorization-url" -H "authorization: Bearer $credentials_api" \
  -H "content-type: application/json" -d "{\"provider\":\"google_drive\",\"state\":\"smoke-state\",\"redirect_uri\":\"$redirect\"}")
for wanted in 'drive.readonly' 'access_type=offline' 'prompt=consent' 'state=smoke-state' 'client_id=smoke-client'; do
  echo "$address" | grep -q "$wanted" ||
    { echo "Google's authorization address lacks $wanted; got: $address" >&2; exit 1; }
done
connected=$(curl -fsS -X POST "$credentials/v1/oauth/connect" -H "authorization: Bearer $credentials_api" \
  -H "content-type: application/json" \
  -d "{\"workspace_id\":\"workspace_0199e5c2-0000-7000-8000-000000000002\",\"connection_id\":\"connection_0199e5c2-0000-7000-8000-000000000009\",\"provider\":\"google_drive\",\"code\":\"smoke-code\",\"redirect_uri\":\"$redirect\"}")
echo "$connected" | grep -q '"email":"agora-admin@smoke.test"' ||
  { echo "the vault did not exchange the code for a credential with the account; got: $connected" >&2; exit 1; }
oauth_credential=$(echo "$connected" | sed -E 's/.*"credential_id":"([^"]+)".*/\1/')
curl -fsS -X POST "$credentials/v1/credentials/access-token" -H "authorization: Bearer $credentials_connectors" \
  -H "content-type: application/json" \
  -d "{\"workspace_id\":\"workspace_0199e5c2-0000-7000-8000-000000000002\",\"credential_id\":\"$oauth_credential\"}" |
  grep -q '"access_token":"smoke-access-1"' ||
  { echo "the vault did not give the Connectors the access token of the exchanged code" >&2; exit 1; }
if docker logs "$id-credentials" 2>&1 | grep -Eq 'smoke-code|smoke-access|smoke-refresh|smoke-client-secret|smoke-state'; then
  echo "the vault's log carries the code, a token, the client secret or the state" >&2; exit 1
fi
docker rm -f -v "$id-credentials" "$id-oauth" >/dev/null
fi

# == The call's voice bridge, against the API's own image: group call-bridge.
if wants call-bridge; then
bridge_token=smoke-token-of-the-call-bridge-of-32-chars
echo "== call-bridge: refuses to start without its token"
if output=$(docker run --rm --network "$id" -e CALL_BRIDGE_API_URL=http://bridge-api:3000 -e OPENAI_API_KEY=smoke \
  "agora-call-bridge:$id" 2>&1); then
  echo "the call bridge started without CALL_BRIDGE_TOKEN; make it fail at startup when the variable is missing" >&2
  exit 1
fi
echo "$output" | grep -q "CALL_BRIDGE_TOKEN" ||
  { echo "the call bridge's startup error must name CALL_BRIDGE_TOKEN; got: $output" >&2; exit 1; }

# fails if: the LiveKit client's native binary is missing from the image (the bridge would not start), or the bridge
# does not reach the API's internal routes with its token
echo "== call-bridge: up, and asks the API for its calls with its token"
docker run -d --name "$id-bridge-api" --network "$id" --network-alias bridge-api \
  -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 \
  -e BETTER_AUTH_URL=http://localhost:8080/api/auth -e BETTER_AUTH_SECRET=smoke-test-secret-of-at-least-32-chars \
  -e GOOGLE_CLIENT_ID=smoke -e GOOGLE_CLIENT_SECRET=smoke -e MICROSOFT_CLIENT_ID=smoke -e MICROSOFT_CLIENT_SECRET=smoke \
  -e RESEND_API_KEY=smoke -e RESEND_FROM="Ágora <no-reply@smoke.test>" \
  -e LIVEKIT_URL=wss://media.smoke.test -e LIVEKIT_API_KEY=smoke -e LIVEKIT_API_SECRET=smoke-livekit-secret \
  -e CALL_BRIDGE_TOKEN="$bridge_token" "agora-api:$id" >/dev/null
wait_for "the API of the call bridge" docker exec "$id-bridge-api" node -e \
  'fetch("http://127.0.0.1:3000/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))'
start_bridge() { # start_bridge <token>
  docker run -d --name "$id-bridge" --network "$id" -e CALL_BRIDGE_API_URL=http://bridge-api:3000 \
    -e CALL_BRIDGE_TOKEN="$1" -e OPENAI_API_KEY=smoke -e CALL_BRIDGE_POLL_MS=250 "agora-call-bridge:$id" >/dev/null
}
start_bridge smoke-wrong-token-of-the-call-bridge-000000
wait_for "the call bridge refused by the API with a wrong token" \
  sh -c "docker logs '$id-bridge' 2>&1 | grep -q 'call bridge could not list calls.*\"status\":401'"
docker rm -f -v "$id-bridge" >/dev/null
start_bridge "$bridge_token"
wait_for "the call bridge" sh -c "docker logs '$id-bridge' 2>&1 | grep -q 'call bridge started'"
# A few looks at the API, at 250 ms each: none refused.
sleep 2
if docker logs "$id-bridge" 2>&1 | grep -q "could not list calls"; then
  echo "the call bridge could not list the calls with the API's token: $(docker logs "$id-bridge" 2>&1 | tail -n5)" >&2
  exit 1
fi
docker rm -f -v "$id-bridge" "$id-bridge-api" >/dev/null
fi

# == The meeting gateway, against the API's own image: group meeting-gateway.
if wants meeting-gateway; then
gateway_token=smoke-token-of-the-meeting-gateway-of-32-chars
echo "== meeting-gateway: refuses to start without its token"
if output=$(docker run --rm --network "$id" -e MEETING_GATEWAY_API_URL=http://gateway-api:3000 \
  "agora-meeting-gateway:$id" 2>&1); then
  echo "the meeting gateway started without MEETING_GATEWAY_TOKEN; make it fail at startup when it is missing" >&2
  exit 1
fi
echo "$output" | grep -q "MEETING_GATEWAY_TOKEN" ||
  { echo "the meeting gateway's startup error must name MEETING_GATEWAY_TOKEN; got: $output" >&2; exit 1; }

# fails if: the image has no Chrome to open the meeting with, or the vendored library cannot find playwright-core
echo "== meeting-gateway: Chrome and the vendored library's playwright-core are in the image"
docker run --rm --entrypoint google-chrome "agora-meeting-gateway:$id" --version
docker run --rm --entrypoint node "agora-meeting-gateway:$id" -e \
  'require.resolve("playwright-core", { paths: [require("node:path").dirname(require.resolve("@vibeconferencing/calls"))] })'

# fails if: the LiveKit client's native binary or the vendored library is missing from the image (the gateway would
# not start), or the gateway does not reach the API's internal routes with its token
echo "== meeting-gateway: up, and asks the API for a meeting with its token"
docker run -d --name "$id-gateway-api" --network "$id" --network-alias gateway-api \
  -e API_DATABASE_URL="$database_url" -e REDIS_URL=redis://redis:6379 \
  -e BETTER_AUTH_URL=http://localhost:8080/api/auth -e BETTER_AUTH_SECRET=smoke-test-secret-of-at-least-32-chars \
  -e GOOGLE_CLIENT_ID=smoke -e GOOGLE_CLIENT_SECRET=smoke -e MICROSOFT_CLIENT_ID=smoke -e MICROSOFT_CLIENT_SECRET=smoke \
  -e RESEND_API_KEY=smoke -e RESEND_FROM="Ágora <no-reply@smoke.test>" \
  -e LIVEKIT_URL=wss://media.smoke.test -e LIVEKIT_API_KEY=smoke -e LIVEKIT_API_SECRET=smoke-livekit-secret \
  -e MEETING_GATEWAY_TOKEN="$gateway_token" "agora-api:$id" >/dev/null
wait_for "the API of the meeting gateway" docker exec "$id-gateway-api" node -e \
  'fetch("http://127.0.0.1:3000/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))'
start_gateway() { # start_gateway <token>
  docker run -d --name "$id-gateway" --network "$id" -e MEETING_GATEWAY_API_URL=http://gateway-api:3000 \
    -e MEETING_GATEWAY_TOKEN="$1" -e MEETING_GATEWAY_POLL_MS=250 "agora-meeting-gateway:$id" >/dev/null
}
start_gateway smoke-wrong-token-of-the-meeting-gateway-000
wait_for "the meeting gateway refused by the API with a wrong token" \
  sh -c "docker logs '$id-gateway' 2>&1 | grep -q 'meeting not claimed.*\"status\":401'"
docker rm -f -v "$id-gateway" >/dev/null
start_gateway "$gateway_token"
wait_for "the meeting gateway" sh -c "docker logs '$id-gateway' 2>&1 | grep -q 'meeting gateway started'"
# A few looks at the API, at 250 ms each: none refused.
sleep 2
if docker logs "$id-gateway" 2>&1 | grep -q "meeting not claimed"; then
  echo "the meeting gateway could not ask for a meeting with the API's token: $(docker logs "$id-gateway" 2>&1 | tail -n5)" >&2
  exit 1
fi
docker rm -f -v "$id-gateway" "$id-gateway-api" >/dev/null
fi

# Last: it stops Valkey, which the API started above needs.
if wants api-web; then
echo "== api: 503 with Redis down"
docker stop "$id-redis" >/dev/null
response=$(curl -s -w '\n%{http_code}' "$api/health")
echo "$response"
[ "$(echo "$response" | tail -n1)" = "503" ] && echo "$response" | grep -q '"redis":"down"' ||
  { echo "expected /health to return 503 naming Redis as down; fix the health check" >&2; exit 1; }
fi

if [ "$group" = all ]; then
  echo "api, web, run-worker, core, credentials, connectors, call-bridge and meeting-gateway images start with environment variables only"
else
  echo "the images of the group $group start with environment variables only"
fi
