#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
exec docker exec -i "${OPS_APP_CONTAINER:?}" node --input-type=module -e "$(cat translation-model.mjs)"
