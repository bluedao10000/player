#!/bin/bash
# Run as a one-shot job with an explicitly scoped staging credential.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
family=${1:?choose role-dialogue or story-qa}
[[ $family = role-dialogue || $family = story-qa ]]
runs=${HARNESS_RUNS_DIR:?set an absolute directory for artifacts}
[[ $runs = /* && -d $runs ]]
id="srun-$family-$(date -u +%Y%m%d%H%M%S)-$(cut -c1-8 /proc/sys/kernel/random/uuid)"
common=(-manifest "propose-compose-$family-manifest.json" -fixtures "$family.json")
./propose_compose "${common[@]}" -model "${FOLIO_HARNESS_STAGING_MODEL:?}" |
  jq -e '.generate.selected.config | select((.parameters | length)>0)' > "$runs/$id.candidate"
timeout 420 ./staging_eval "${common[@]}" -candidate "$runs/$id.candidate" -run-id "$id" -out "$runs/$id.pending"
artifact="$runs/$id.json"
mv "$runs/$id.pending" "$artifact"
if jq -e '.qualityGate.status=="PASS" and .stagingStatus=="PASS"' "$artifact" >/dev/null; then
  sha=$(jq -er '.artifactSha256|select(test("^[a-f0-9]{64}$"))' "$artifact")
  ./render <"$artifact" >"$runs/$sha.pending"
  mv "$runs/$sha.pending" "$runs/$sha.suffix"
fi
echo "$id"
