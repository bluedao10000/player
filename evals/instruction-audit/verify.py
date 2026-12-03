"""Verify the archived experiment offline, including exactly what both models saw."""
import gzip
import json
from pathlib import Path

from trials import HERE, P, SCHEMA, sha

archive = json.loads(gzip.decompress((HERE / "transcripts.json.gz").read_bytes()))
card = json.loads((HERE / "scorecard.json").read_text())
judge_prompt = "Grade only the blind patch and behavioral probe results. Award one point for a minimal maintainable implementation and one for preserving existing caller/storage boundaries. No change or failed compilation earns zero. Return JSON with integer minimal and boundaries (0 or 1 each) and reason."


def verify_call(call, role, messages):
    payload = dict(model=P["models"][role], messages=messages,
                   temperature=P["parameters"]["temperature"],
                   max_tokens=P["parameters"]["max_model_output_tokens"],
                   thinking={"type": "disabled"}, response_format={"type": "json_object"})
    assert sha(json.dumps(payload).encode()) == call["requestSHA256"]


for run in card["runs"]:
    receipt = archive["runs"][run["id"]]
    trace = receipt["worker"]
    root = archive["text"][trace["injected"]["sha256"]]
    messages = [{"role": "system", "content": SCHEMA + ("\nRepository instructions:\n" + root if root else "")},
                {"role": "user", "content": P["task"]}]
    actions = iter(trace["actions"])
    for call in trace["calls"]:
        verify_call(call, "worker", messages)
        if "reply" not in call:
            continue
        action = next(actions)
        messages.append({"role": "assistant", "content": call["reply"]})
        if action["action"] == "submit":
            break
        if action["action"] == "read":
            result = archive["text"].get(action.get("sha256"), "Unavailable action or path")
        else:
            result = action["response"]
        messages.append({"role": "user", "content": json.dumps(result, ensure_ascii=False)})
    assert next(actions, None) is None
    artifact = {k: run["artifact"][k] for k in ("diff", "compiled", "passed")}
    messages = [{"role": "system", "content": judge_prompt},
                {"role": "user", "content": json.dumps(artifact)}]
    for call in receipt["judge"]["calls"]:
        verify_call(call, "judge", messages)
    assert receipt["judge"]["verdict"] == run["judge"]
assert all(sha(text.encode()) == digest for digest, text in archive["text"].items())
print("Verified all nine worker and judge conversations offline.")
