#!/bin/sh
# #321: runs nginx and the reader of its errors side by side. nginx sends its errors by syslog to a local UDP port
# (nginx.conf.template); a single socat receives them all and hands them, through a pipe, to error-log-filter.sh, which
# cuts the client's address and the request off each one and writes the rest to the standard error. Nothing is written to
# a file. A send to UDP never waits for the reader. When the standard error does not drain, the filter waits, then socat,
# and the errors wait in the socket's buffer, which the kernel bounds and drops beyond: they are lost, in no process or
# file. If nginx, socat or the filter dies, the container exits with an error, so whoever runs it restarts it; it never
# stays running without serving, nor serving without its errors. The signals Docker sends (the stop signal, HUP to
# reload) are passed on to nginx.
set -eu

# A named pipe rather than `socat | filter`, so the shell knows both processes and watches each. It holds no data on the
# disk.
errors=/tmp/agora-error-log
rm -f "$errors"
mkfifo -m 600 "$errors"
/usr/local/bin/agora-error-log-filter.sh <"$errors" >&2 &
filter=$!
# The port is nginx.conf.template's. A datagram has no newline at its end, so socat, with -x, writes each one as a line
# of hexadecimal bytes (error-log-filter.sh). -b 65536 makes each read a whole datagram: with the default 8192, a longer
# one would come in pieces, each taken for an error of its own. The data itself goes to /dev/null.
socat -u -x -b 65536 UDP4-RECV:5140,bind=127.0.0.1 OPEN:/dev/null 2>"$errors" &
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
while kill -0 "$reader" 2>/dev/null && kill -0 "$filter" 2>/dev/null && kill -0 "$nginx" 2>/dev/null; do
  sleep 1 &
  wait $! || true
done

if kill -0 "$nginx" 2>/dev/null; then
  echo "agora-entrypoint: the error reader stopped; stopping nginx" >&2
  kill -TERM "$nginx" 2>/dev/null || true
  wait "$nginx" || true
  exit 1
fi
kill -TERM "$reader" "$filter" 2>/dev/null || true
if [ -n "$stopping" ]; then exit 0; fi
echo "agora-entrypoint: nginx stopped" >&2
exit 1
