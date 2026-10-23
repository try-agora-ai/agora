#!/bin/sh
# ADR-0014, #321: nginx appends the client's address, the server, the request line with its query, the Host and the
# Referer to every error it writes about a request, always in that order and starting at ", client: ", and no setting
# changes that format. nginx.conf.template sends its errors by syslog to a local UDP port, and socat runs this script
# once per datagram (entrypoint.sh), with the datagram on its standard input: the syslog header, nginx's message and
# what nginx appends to it. It writes nginx's message alone to the standard error. Nothing is written to a file.
set -eu

# A datagram does not end with a newline, so read returns false with the line filled in.
IFS= read -r line || true
# The syslog header, "<PRI>Mmm dd hh:mm:ss nginx: ": nginx.conf.template leaves out the hostname, and the tag is nginx's.
line=${line#*nginx: }
printf '%s\n' "${line%%, client: *}" >&2
