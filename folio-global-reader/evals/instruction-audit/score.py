"""Unblind only after all nine independent artifact grades exist."""
from collections import defaultdict
import csv
import json
from pathlib import Path
from statistics import median
import sys

from trials import HERE, SCHEMA, dump, sha

lab = Path(sys.argv[1])
runs = json.loads((lab/"key.json").read_text())
assert len(list(lab.glob("*.judge.json"))) == len(runs) == 9
results = []
opened = defaultdict(list)
injected = defaultdict(list)
for run in runs:
    rid = run["id"]
    arm = run["arm"]
    trace = json.loads((lab/(rid+".trace.json")).read_text())
    artifact = json.loads((lab/(rid+".artifact.json")).read_text())
    judgment = json.loads((lab/(rid+".judge.json")).read_text())
    reads = []
    checks = []
    # Reconstruct every message byte used by the worker, including every broker result.
    root = lab/arm
    text = (root/"AGENTS.md").read_text()
    msgs=[{"role":"system","content":SCHEMA + ("\nRepository instructions:\n"+text if text else "")},
          {"role":"user","content":json.loads((HERE/"protocol.json").read_text())["task"]}]
    successes = [c for c in trace["calls"] if "reply" in c]
    assert len(successes)==len(trace["actions"])
    for call, action in zip(successes,trace["actions"]):
        body = dict(model="volcengine/deepseek-v4.1-flash",messages=msgs,temperature=0.7,
                    max_tokens=2400,thinking={"type":"disabled"},response_format={"type":"json_object"})
        assert sha(json.dumps(body).encode())==call["requestSHA256"]
        checks.append(call["requestSHA256"])
        msgs.append({"role":"assistant","content":call["reply"]})
        if action["action"]=="submit": break
        if action["action"]=="read" and "bytes" in action:
            p=action["path"]
            start=action["offset"]
            content=(root/p).read_bytes()[start:start+action["bytes"]]
            assert sha(content)==action["sha256"]
            result=content.decode(errors="replace")
            reads.append({"path":p,"offset":start,"bytes":len(content),"sha256":sha(content)})
            opened[p].append(rid)
        elif action["action"]=="read":
            result="Unavailable action or path"
        else:
            result=action["response"]
        msgs.append({"role":"user","content":json.dumps(result,ensure_ascii=False)})
    if text: injected["AGENTS.md"].append(rid)
    score = len(artifact["passed"])+judgment["verdict"]["minimal"]+judgment["verdict"]["boundaries"]
    if not artifact["compiled"] or trace["actions"][-1]["action"]!="submit": score=0
    results.append(dict(**run,score=score,injection=trace["injected"],reads=reads,
        operations=[a["action"] for a in trace["actions"]],verifiedWorkerRequests=checks,
        toolTranscript=trace["actions"],workerResponseIds=[c.get("id") for c in successes],
        judgeResponseId=judgment["calls"][-1].get("id"),judge=judgment["verdict"],artifact=artifact))
medians={a:median(x["score"] for x in results if x["arm"]==a) for a in "ABC"}
winner="C"
for candidate in "BA":
    if medians[candidate]>=medians[winner]+2: winner=candidate
dump(HERE/"scorecard.json",{"medians":medians,"selected":winner,"runs":results})
with (HERE/"inventory.tsv").open() as inp,(HERE/"exposure.tsv").open("w") as out:
    writer=csv.writer(out,delimiter="\t",lineterminator="\n")
    writer.writerow(["baseline_path","opened_runs","injected_runs"])
    for item in csv.DictReader(inp,delimiter="\t"):
        p=item["path"]
        writer.writerow([p,",".join(sorted(set(opened[p]))) or "-",",".join(sorted(injected[p])) or "-"])
print(medians,winner)
