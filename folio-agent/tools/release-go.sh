#!/bin/sh
# Install a source distribution of the dependency-free Go module into a station.
set -eu
dest=${1:?pass a station apps/api/third_party/folio-agent directory}
src=$(cd "$(dirname "$0")/../go" && pwd)
mkdir -p "$dest"
(cd "$src" && tar --exclude='*_test.go' -cf - .) | tar -C "$dest" -xf -
