#!/bin/sh
# #321: runs nginx and the reader of its errors side by side. nginx sends its errors by syslog to a local UDP port
# (nginx.conf.template); socat receives each one and hands it to error-log-filter.sh, which cuts the client's address and
# the request off it and writes the rest to the standard error. Nothing is written to a file. A send to UDP never waits
# for the reader: a slow or paused reader loses errors, kept meanwhile only in the socket's buffer, which the kernel
# bounds. If either process dies, the container exits with an error, so whoever runs it restarts it; it never stays
# running without serving, nor serving without its errors. The signals Docker sends (the stop signal, HUP to reload) are
# passed on to nginx.
set -eu

# The port is nginx.conf.template's. With fork, socat runs the filter once per datagram, that is, once per error: a
# datagram has no newline at its end, so a single reader of a stream could not tell one error from the next.
socat -u UDP4-RECVFROM:5140,bind=127.0.0.1,fork EXEC:/usr/local/bin/agora-error-log-filter.sh &
reader=$!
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
while kill -0 "$reader" 2>/dev/null && kill -0 "$nginx" 2>/dev/null; do
  sleep 1 &
  wait $! || true
done

if kill -0 "$nginx" 2>/dev/null; then
  echo "agora-entrypoint: the error reader stopped; stopping nginx" >&2
  kill -TERM "$nginx" 2>/dev/null || true
  wait "$nginx" || true
  exit 1
fi
kill -TERM "$reader" 2>/dev/null || true
if [ -n "$stopping" ]; then exit 0; fi
echo "agora-entrypoint: nginx stopped" >&2
exit 1
