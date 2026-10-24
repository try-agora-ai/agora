#!/bin/sh
# ADR-0014, #321: nginx appends the client's address, the server, the request line with its query, the Host and the
# Referer to every error it writes about a request, always in that order and starting at ", client: ", and no setting
# changes that format. nginx.conf.template sends its errors by syslog to a local UDP port, where socat receives them and
# writes each datagram, as one line of hexadecimal bytes after a line that starts with "> ", to this script's standard
# input (entrypoint.sh): a datagram has no newline at its end, so only the dump tells one error from the next. For each
# one, this script writes nginx's message alone to the standard output, which entrypoint.sh sends to the standard error.
# It writes socat's own diagnostics as they are and drops anything else. Nothing is written to a file.
exec awk '
BEGIN { for (i = 1; i < 256; i++) byte[sprintf("%02x", i)] = sprintf("%c", i) }
/^> / { next }
/^ [0-9a-f][0-9a-f]( [0-9a-f][0-9a-f])*$/ {
  n = split($0, hex, " ")
  line = ""
  # The first line of the datagram only.
  for (i = 1; i <= n && hex[i] != "0a"; i++) line = line byte[hex[i]]
  # The syslog header, "<PRI>Mmm dd hh:mm:ss nginx: ": nginx.conf.template leaves out the hostname and keeps the default tag.
  i = index(line, "nginx: ")
  if (i) line = substr(line, i + 7)
  i = index(line, ", client: ")
  if (i) line = substr(line, 1, i - 1)
  print line
  fflush()
  next
}
/^[0-9][0-9][0-9][0-9]\/[0-9][0-9]\/[0-9][0-9] [0-9:.]+ socat\[[0-9]+\] [A-Z] / { print; fflush() }
'
