"""Recreate every blind packet from anonymized model receipts and verify its returned ballot."""
import json
import random
import tempfile
import zipfile
from pathlib import Path

import quality as q


def report(root):
    protocol = q.read(root / "protocol.json")
    ballots = q.read(root / "ballots.json")
    output = {}
    with zipfile.ZipFile(root / "receipts.zip") as archive, tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        for comparison, spec in protocol["comparisons"].items():
            tasks = q.tasks(q.HERE / spec["cases"])
            modes = {}
            by_case = []
            for rep, seed in enumerate(spec["seeds"], 1):
                arms, labels = [], []
                for arm in spec["arms"]:
                    name = f"{arm}-{rep}.json"
                    path = folder / name
                    path.write_bytes(archive.read(name))
                    records, label = q.captured(path, tasks)
                    arms.append(records)
                    labels.append(label)
                dest = folder / f"{comparison}-pair-{rep}"
                q.blind(tasks, arms, labels, dest, random.Random(seed))
                ballot = ballots[comparison][str(rep)]
                scored = q.tally(dest, ballot, tasks)
                key = q.read(dest / "private-key.json")["pairs"]
                for mode, row in scored["byMode"].items():
                    if row["paired"] == 0:
                        continue
                    total = modes.setdefault(mode, {"paired": 0, "pass": [0, 0], "preferred": [0, 0],
                                                    "ties": 0, "veto": [0, 0]})
                    total["paired"] += row["paired"]
                    total["ties"] += row["ties"]
                    for arm in (0, 1):
                        total["pass"][arm] += row["pass"][arm]
                        total["preferred"][arm] += row["preferred"][arm]
                for id, vote in ballot["votes"].items():
                    total = modes[tasks[id]["mode"]]
                    sides = sorted("AB", key=lambda side: key[id][side]["arm"])
                    for i, side in enumerate(sides):
                        total["veto"][i] += vote[side]["veto"]
                    by_case.append({"round": rep, "id": id, "preferred": "tie" if vote["preference"] == "tie"
                                    else spec["arms"][key[id][vote["preference"]]["arm"]], "reason": vote["reason"]})
            output[comparison] = {"arms": spec["arms"], "byMode": modes, "cases": by_case}
    return output


if __name__ == "__main__":
    print(json.dumps(report(q.HERE / "live-20261211"), ensure_ascii=False, indent=2))
