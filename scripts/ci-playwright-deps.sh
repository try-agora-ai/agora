#!/usr/bin/env bash
# #1180: the end-to-end journeys install Playwright's system packages (the fonts the pages render with, and the newer
# libraries apt brings with them) from .deb files a push to development cached, not from the apt mirror on every run:
# the mirror timed out once and failed a shard, and was slow enough once to push another past its budget (#1177).
#
#   ci-playwright-deps.sh key <playwright version>   prints the cache key
#   ci-playwright-deps.sh install                    installs the packages, from the cache when it fits
#
# The directory of the .deb files is PLAYWRIGHT_DEPS_DIR, by default ~/.cache/agora/playwright-deps; the apt
# configuration that keeps the downloads there is PLAYWRIGHT_DEPS_APT_CONF, which the tests point elsewhere.
set -euo pipefail

dir="${PLAYWRIGHT_DEPS_DIR:-$HOME/.cache/agora/playwright-deps}"
conf="${PLAYWRIGHT_DEPS_APT_CONF:-/etc/apt/apt.conf.d/99agora-playwright-deps}"

case "${1:-}" in
  key)
    version="${2:?usage: ci-playwright-deps.sh key <playwright version>}"
    # The .deb files apt downloads are what this image lacks, at the versions that fit what it has. The key changes
    # with every installed package and version, so the cache of one runner image is never installed on another.
    image=$(dpkg-query -W | sha256sum | cut -c1-16)
    printf 'playwright-deps-%s-%s\n' "$version" "$image"
    ;;
  install)
    # .seeded marks a cache whose mirror install succeeded: an image that already has every package seeds no .deb, and
    # its cache must still keep the next runs off the mirror. --no-download: a .deb that needs another package from the
    # mirror fails here instead of fetching it. apt finds the files in its archive directory; given only their paths,
    # it stops with "Pathname to install is not absolute".
    if [[ -f "$dir/.seeded" ]] && {
      ! compgen -G "$dir/*.deb" >/dev/null ||
        sudo apt-get install -y --no-install-recommends --no-download -o "Dir::Cache::Archives=$dir/" "$dir"/*.deb
    }; then
      echo "Installed Playwright's system packages from the cache, without the network."
      exit 0
    fi
    echo "::warning::Playwright's system packages come from the apt mirror: no cached .deb fits this runner."
    rm -rf "$dir"
    mkdir -p "$dir/partial"
    # apt keeps what it downloads in the directory, which the next step saves when the run seeds the caches.
    printf 'Dir::Cache::Archives "%s/";\nAPT::Keep-Downloaded-Packages "true";\n' "$dir" | sudo tee "$conf" >/dev/null
    status=0
    npx playwright install-deps chromium-headless-shell || status=$?
    sudo rm -f "$conf"
    sudo rm -rf "$dir/partial" "$dir/lock"
    # Root downloaded the files; the cache step reads them as the runner's user.
    sudo chown -R "$(id -u):$(id -g)" "$dir"
    if [[ "$status" == 0 ]]; then touch "$dir/.seeded"; fi
    exit "$status"
    ;;
  *)
    echo "usage: ci-playwright-deps.sh key <playwright version> | install" >&2
    exit 2
    ;;
esac
