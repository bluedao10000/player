#!/bin/bash
# Host-side job. The worker receives only aggregate-safe turn fields and a read-only run directory.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
: "${HARNESS_RUNTIME_DIR:?required}" "${HARNESS_RUNS_DIR:?required}" "${HARNESS_OPS_ENV:?required}"
: "${HARNESS_API_CONTAINER:?required}" "${HARNESS_OPS_NETWORK:?required}" "${HARNESS_CONTROL_IMAGE:?required}"
exec 9>"$HARNESS_RUNTIME_DIR/sync.lock"
flock -w 20 9
next="$HARNESS_RUNTIME_DIR/.release.next"
# The API redirects Go log.Printf to zap. Only accept the complete message,
# never a fragment embedded in another log field such as a request body.
docker logs --since 15m "$HARNESS_API_CONTAINER" 2>&1 |
  jq -Rr 'if startswith("{") then (fromjson? | .msg? // empty) else . end
    | strings | select(test("^harness_turn family=(role-dialogue|story-qa) run=srun-[A-Za-z0-9_-]+ outcome=(ok|error|timeout)$"))' |
  docker run --rm -i --network "$HARNESS_OPS_NETWORK" --env-file "$HARNESS_OPS_ENV" \
    --read-only --tmpfs /tmp:rw,nosuid,nodev --cap-drop ALL --security-opt no-new-privileges \
    --mount "type=bind,src=$HARNESS_RUNS_DIR,dst=/runs,readonly" \
    "$HARNESS_CONTROL_IMAGE" "$@" > "$next"
jq -e '.expiresAt and (.releases|type=="array")' "$next" >/dev/null
chmod 644 "$next"
mv -f "$next" "$HARNESS_RUNTIME_DIR/release.json"
jq -c '{expiresAt,releases:[.releases[]|{taskFamily,runId,canaryPercent,model}]}' "$HARNESS_RUNTIME_DIR/release.json"
