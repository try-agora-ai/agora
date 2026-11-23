#!/bin/sh
# Spike #1229: fetches @vibeconferencing/calls (MIT) at the commit the POC vendored and applies the POC fix,
# so the monorepo does not carry a copy of the library.
set -eu
COMMIT=5f03e0e78d3ff5707b60a1a4729790d0ffbfe57f
SHA256=6e59a47983e1f7abe307b1706fae536a98a652a006c4c42ebee9578eb1e584a4
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL -o "$work/calls.tgz" "https://codeload.github.com/wanderingstan/vibeconf-app/tar.gz/$COMMIT"
echo "$SHA256  $work/calls.tgz" | sha256sum -c -
tar xzf "$work/calls.tgz" -C "$work"
rm -rf "$here/vendor/vibeconferencing-calls"
mkdir -p "$here/vendor"
cp -R "$work/vibeconf-app-$COMMIT/packages/calls" "$here/vendor/vibeconferencing-calls"
patch -p1 -d "$here/vendor/vibeconferencing-calls" < "$here/vendor.patch"
echo "vendor/vibeconferencing-calls ready at $COMMIT"
