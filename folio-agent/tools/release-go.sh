#!/bin/sh
# Replace only the generated dependency, never merge it with an older release.
set -eu
dest=${1:?pass a station apps/api/third_party/folio-agent directory}
src=$(cd "$(dirname "$0")/../go" && pwd -P)
case "${dest%/}" in
  */apps/api/third_party/folio-agent|apps/api/third_party/folio-agent) ;;
  *) echo "Unexpected release destination" >&2; exit 1 ;;
esac
parent=$(dirname "${dest%/}")
mkdir -p "$parent"
parent=$(cd "$parent" && pwd -P)
case "$parent" in
  "$src"|"$src"/*) exit 1 ;;
  */apps/api/third_party) ;;
  *) exit 1 ;;
esac
dest="$parent/folio-agent"
if [ -L "$dest" ] || [ -e "$dest/.git" ] || { [ -e "$dest" ] && [ ! -d "$dest" ]; }; then
  echo "Unsafe release destination" >&2
  exit 1
fi
if [ -d "$dest" ] && [ -n "$(ls -A "$dest")" ]; then
  [ ! -L "$dest/go.mod" ] && grep -qx 'module folio[.]local/agent' "$dest/go.mod" || {
    echo "Refusing to replace an unrelated directory" >&2
    exit 1
  }
fi

# Build beside the destination so a failed archive cannot erase the old copy.
tmp=$(mktemp -d "$parent/.folio-release.XXXXXXXX")
cleanup() {
  if [ -d "$tmp/previous" ] && [ ! -e "$dest" ]; then
    mv "$tmp/previous" "$dest" || return 1
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir "$tmp/new"
(cd "$src" && COPYFILE_DISABLE=1 tar --exclude='*_test.go' -cf "$tmp/module.tar" .)
tar -C "$tmp/new" -xf "$tmp/module.tar"
cmp "$src/go.mod" "$tmp/new/go.mod"
if [ -d "$dest" ]; then mv "$dest" "$tmp/previous"; fi
mv "$tmp/new" "$dest"
