#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${FOLIO_SITE_DOMAIN:?}"
exec 9>/run/folio-newsroom.lock
flock -n 9 || exit 0
docker exec -i -e FOLIO_SITE_DOMAIN "${OPS_APP_CONTAINER:?}" node --input-type=module <worker.mjs
