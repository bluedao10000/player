#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${FOLIO_SITE_DOMAIN:?}"
exec 9>/run/folio-publish.lock
flock -n 9 || exit 0
python3 publish-editions.py
python3 translation-signal.py
