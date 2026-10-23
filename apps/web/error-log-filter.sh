#!/bin/sh
# ADR-0014, #321: nginx appends the client's address, the server, the request line with its query, the Host and the
# Referer to every error it writes about a request, always in that order and starting at ", client: ", and no setting
# changes that format. nginx.conf.template writes its errors to $AGORA_ERROR_LOG, a regular file; this filter follows
# that file, cuts each line at ", client: " and writes what is left, nginx's own message, to the standard error. It
# reads the file itself, rather than through `tail -F` and a pipe, so it is a single process entrypoint.sh can watch.
set -eu

log=$AGORA_ERROR_LOG
# Only errors at crit and above reach the file, so it grows slowly; still, past this size the filter empties it so it
# never fills the container's disk. It does so right after reading to the end, so only an error nginx writes between
# that read and the truncation is lost: a window of a few instructions, once every few MB of errors.
limit=$((4 * 1024 * 1024))
read_bytes=0
pending=""
exec 3<"$log"
while :; do
  if IFS= read -r line <&3; then
    line="$pending$line"
    pending=""
    read_bytes=$((read_bytes + ${#line} + 1))
    printf '%s\n' "${line%%, client: *}" >&2
  else
    # The end of the file. A line nginx is still writing stays here until the rest of it arrives.
    pending="$pending$line"
    if [ "$read_bytes" -gt "$limit" ]; then
      : >"$log"
      exec 3<"$log"
      read_bytes=0
    fi
    sleep 1
  fi
done
