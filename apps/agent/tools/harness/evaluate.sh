#!/bin/bash
# Run as a one-shot job with an explicitly scoped staging credential.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
family=${1:?choose role-dialogue or story-qa}
[[ $family = role-dialogue || $family = story-qa ]]
runs=${HARNESS_RUNS_DIR:?set an absolute directory for artifacts}
[[ $runs = /* && -d $runs ]]
if [[ $family = role-dialogue ]]; then
  role_suite=${2:-${FOLIO_HARNESS_ROLE_SUITE_VERSION:-v2}}
  [[ $role_suite = v2 || $role_suite = v1 ]]
  if [[ $role_suite = v2 ]]; then
    manifest="propose-compose-role-dialogue-v2-manifest.json"
    fixtures="role-dialogue-v2.json"
  else
    manifest="propose-compose-role-dialogue-manifest.json"
    fixtures="role-dialogue.json"
  fi
else
  role_suite=""
  manifest="propose-compose-story-qa-v2-manifest.json"
  fixtures="story-qa-v2.json"
fi
if [[ -n ${FOLIO_HARNESS_EVOLUTION_ROUNDS:-} && ! ${FOLIO_HARNESS_EVOLUTION_ROUNDS} =~ ^[0-3]$ ]]; then
  echo "Invalid FOLIO_HARNESS_EVOLUTION_ROUNDS: expected integer in 0..3" >&2
  exit 1
fi
if [[ $family = role-dialogue && $role_suite = v1 ]]; then
  evolution_rounds=0
else
  evolution_rounds=${FOLIO_HARNESS_EVOLUTION_ROUNDS:-3}
fi
if [[ -r /proc/sys/kernel/random/uuid ]]; then
  rand_id=$(cut -c1-8 /proc/sys/kernel/random/uuid)
else
  rand_id=$(uuidgen | tr '[:upper:]' '[:lower:]' | cut -c1-8)
fi
id="srun-$family-$(date -u +%Y%m%d%H%M%S)-$rand_id"
seed_candidate="$runs/$id.candidate"
pending_artifact="$runs/$id.pending"
pending_suffix=""
cleanup() {
  rm -f "$seed_candidate" "$pending_artifact"
  if [[ -n $pending_suffix ]]; then
    rm -f "$pending_suffix"
  fi
}
trap cleanup EXIT
common=(-manifest "$manifest" -fixtures "$fixtures")
timeout 30 ./propose_compose "${common[@]}" -model "${FOLIO_HARNESS_STAGING_MODEL:?}" |
  jq -e '.generate.selected.config | select((.parameters | length)>0)' > "$seed_candidate"
timeout 480 ./staging_eval "${common[@]}" -candidate "$seed_candidate" -evolution-rounds "$evolution_rounds" -run-id "$id" -out "$pending_artifact"
rm -f "$seed_candidate"
if (( evolution_rounds > 0 )); then
  if ! jq -e --argjson expected_rounds "$evolution_rounds" '
    (.traceSummary | type == "object" and has("evolution")) and
    (.traceSummary.evolution | type == "object") and
    (.traceSummary.evolution.maxRounds == $expected_rounds) and
    (.qualityGate.checks | type == "object" and has("evolutionPassed")) and
    (.qualityGate.checks.evolutionPassed | type == "boolean")
  ' "$pending_artifact" >/dev/null; then
    echo "Artifact evolution contract mismatch for evolution_rounds=$evolution_rounds" >&2
    exit 1
  fi
  should_render_filter='.qualityGate.status == "PASS" and .stagingStatus == "PASS" and .qualityGate.checks.evolutionPassed == true and .traceSummary.evolution.stopReason == "passed"'
else
  if ! jq -e '
    (.traceSummary | type == "object" and (has("evolution") | not)) and
    (.qualityGate.checks | type == "object" and (has("evolutionPassed") | not))
  ' "$pending_artifact" >/dev/null; then
    echo "Artifact unexpectedly contains evolution fields when evolution_rounds=0" >&2
    exit 1
  fi
  should_render_filter='.qualityGate.status == "PASS" and .stagingStatus == "PASS"'
fi
artifact="$runs/$id.json"
mv "$pending_artifact" "$artifact"
if jq -e "$should_render_filter" "$artifact" >/dev/null; then
  sha=$(jq -er '.artifactSha256|select(test("^[a-f0-9]{64}$"))' "$artifact")
  pending_suffix="$runs/$sha.pending"
  ./render <"$artifact" >"$pending_suffix"
  mv "$pending_suffix" "$runs/$sha.suffix"
  pending_suffix=""
fi
echo "$id"
