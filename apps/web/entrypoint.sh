#!/bin/sh
# #321: runs nginx and error-log-filter.sh, which cuts the client's address and the request off nginx's errors, side by
# side. nginx writes its errors to a regular file, and a write to a regular file never waits for a reader: a slow or
# paused filter only falls behind, and what nginx wrote meanwhile waits in the file. If either process dies, the
# container exits with an error, so whoever runs it restarts it; it never stays running without serving, nor serving
# without its errors. The signals Docker sends (the stop signal, HUP to reload) are passed on to nginx.
set -eu

# nginx.conf.template reads the path from here, through the image's envsubst.
export AGORA_ERROR_LOG=/tmp/nginx-error.log
# A restarted container keeps its /tmp, and the filter already wrote the previous run's errors.
: >"$AGORA_ERROR_LOG"

/usr/local/bin/agora-error-log-filter.sh &
filter=$!
/docker-entrypoint.sh "$@" &
nginx=$!

stopping=""
forward() {
  case "$1" in INT | QUIT | TERM) stopping=1 ;; esac
  kill -"$1" "$nginx" 2>/dev/null || true
}
for signal in HUP INT QUIT TERM USR1 USR2 WINCH; do
  trap "forward $signal" "$signal"
done

# Checked every second rather than with `wait -n`: when nginx's master dies, its workers become this shell's children
# and BusyBox's `wait -n` keeps waiting on them. Waiting on the sleep also reaps a child that exited, so `kill -0`
# fails on it, and a trapped signal interrupts the wait.
while kill -0 "$filter" 2>/dev/null && kill -0 "$nginx" 2>/dev/null; do
  sleep 1 &
  wait $! || true
done

if kill -0 "$nginx" 2>/dev/null; then
  echo "agora-entrypoint: the error log filter stopped; stopping nginx" >&2
  kill -TERM "$nginx" 2>/dev/null || true
  wait "$nginx" || true
  exit 1
fi
kill -TERM "$filter" 2>/dev/null || true
if [ -n "$stopping" ]; then exit 0; fi
echo "agora-entrypoint: nginx stopped" >&2
exit 1
