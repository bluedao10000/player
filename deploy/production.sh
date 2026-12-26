#!/usr/bin/env bash
# Domestic H5 only. No API, database or native release is performed here.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(git branch --show-current) == main && -z $(git status --porcelain) ]] ||
  { echo "Commit changes on main before deploying" >&2; exit 1; }
git fetch origin main
git merge --ff-only FETCH_HEAD
export FOLIO_SITE_DOMAIN="$(cat .local/site-domain)"
export VITE_IMAGE_PUBLIC_ORIGIN="https://img.$FOLIO_SITE_DOMAIN"
export VITE_MEDIA_PUBLIC_ORIGIN="https://media.$FOLIO_SITE_DOMAIN"
export VITE_CHAT_COMPANION_ENABLED="true"
export VITE_CHAT_COMPANION_ALLOWLIST="manifest"
edge=$(cat .local/edge-host)
site=$(cat .local/edge-site)
[[ $edge =~ ^[a-zA-Z0-9][a-zA-Z0-9.@_-]*$ && $site =~ ^/[a-zA-Z0-9_/-]+/site$ ]]
rev=$(git rev-parse HEAD)
release=$(mktemp -d "$PWD/.local/production.XXXXXXXX")
git archive "$rev" | tar -xf - -C "$release"
cd "$release"
test -f deploy/check-images.mjs && test -f package-lock.json || exit 1
export SHARP_IGNORE_GLOBAL_LIBVIPS=1
npm ci --prefer-offline --no-audit --no-fund
npm run build:web
npm run check -w @anime/web
node deploy/check-images.mjs --preview
stage=$(ssh "$edge" 'sudo -n mktemp -d /root/folio-h5.XXXXXXXX')
[[ $stage =~ ^/root/folio-h5\.[a-zA-Z0-9]+$ ]]
echo "$rev -> $stage"
cp deploy/activate-site.sh apps/web/dist/site/
COPYFILE_DISABLE=1 tar -czf - -C apps/web/dist/site assets index.html folio-assets.html activate-site.sh |
  ssh "$edge" "sudo -n tar --no-same-owner -xzf - -C $stage"
switch_site() {
  ssh "$edge" "sudo -n bash $stage/activate-site.sh $stage $site $1"
}
trap 'switch_site rollback' EXIT
switch_site activate
node deploy/check-images.mjs || node deploy/check-images.mjs
switch_site commit
trap - EXIT
echo "Released $rev"
