#!/bin/sh
# ADR-0014, #321: nginx appends the client's address, the server, the request line with its query, the Host and the
# Referer to every error it writes about a request, always in that order and starting at ", client: ", and no setting
# changes that format. nginx.conf.template sends its errors to this FIFO instead of the standard error; this filter
# cuts each line at ", client: " and writes what is left, nginx's own message, to the standard error. It runs from
# the image's entrypoint, before nginx starts, and keeps the FIFO open for reading and writing, so it never sees an
# end of file between two nginx processes.
set -eu

fifo=/tmp/agora-error-log
rm -f "$fifo"
mkfifo -m 600 "$fifo"
(
  while IFS= read -r line; do
    printf '%s\n' "${line%%, client: *}" >&2
  done
) <>"$fifo" >/dev/null &
