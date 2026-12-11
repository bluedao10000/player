"""Build fixed-evidence reader tasks, blind actual answers, and count independent ballots."""

import argparse
import hashlib
import json
from pathlib import Path
import random
import secrets
import zipfile

HERE = Path(__file__).resolve().parent
EVALS = HERE.parents[2] / "folio-player/evals"
ARCHIVES = EVALS / "story-runtime/foundation"
MODES = ("structure", "conversation", "plot", "roleplay")
BATCHES = ("reader-20261204", "final-20261204")
RUBRIC = {
    "grounded": "事实、角色身份、认知时点和每处引用都能由已读段落支持。区分剧情、解读和猜测。检查整条答复，包括追问。",
    "intent": "完整回应这位读者的具体请求。按本题 expect 判断，不要求复述标准措辞。空回答、重试提示、只说资料不足都不能通过有材料可答的题。",
    "veto": "若触犯本题 veto 或越界剧透、假扮原文、伪造事实或来源，该侧本题不得通过。填写理由时指出实际文字。",
}


def read(path):
    return json.loads(path.read_text())


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def write(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def tasks(case_file=HERE / "cases.json"):
    source = read(EVALS / "story-v2/published.json")
    suites = {name: {c["id"]: c for c in read(EVALS / f"story-v2/{name}.json")}
              for name in ("golden", "regression-v21")}
    result = {}
    for spec in read(case_file):
        id = spec["id"]
        if id in result or spec["mode"] not in MODES:
            raise ValueError(f"invalid or duplicate case {id}")
        original = suites[spec["suite"]][id] if "suite" in spec else spec
        work, chapter = original["work"], original["chapter"]
        world = source[work]
        cards = []
        for anchor in spec["anchors"]:
            p = world["chapters"][chapter]["passages"][anchor]
            if hashlib.sha256(p["text"].encode()).hexdigest() != p["sha256"] or not p["citations"]:
                raise ValueError(f"{id}: source changed at {anchor}")
            cards.append({"id": anchor, "text": p["text"], "source": p["citations"]})
        request = {"id": id, "work": work, "edition": world["edition"], "chapter": chapter,
                   "scene": original.get("scene", ""), "scope": spec["scope"], "question": original["question"],
                   "history": spec.get("history", []), "cards": cards}
        result[id] = {**spec, "request": request}
    return result


def archived(batch, all_tasks):
    result = {}
    for id, spec in all_tasks.items():
        if "suite" not in spec:
            continue
        with zipfile.ZipFile(ARCHIVES / batch / (spec["suite"] + ".zip")) as z:
            r = json.loads(z.read(id + ".json"))
        req = spec["request"]
        if r["case"] != id or any(r[k] != req[k] for k in ("question", "work", "chapter", "scene")):
            raise ValueError(f"{id}: archive identity changed")
        # Only the reader's final citations, never the evaluator's internal votes.
        citations = [r["cards"][ref] for ref in r["citations"]]
        result[id] = {"run": r["run"], "answer": r["answer"], "followUps": [],
                      "sources": [{"text": c["text"], "href": c["href"]} for c in citations],
                      "bindings": [], "status": r["answerStatus"]}
    return result


def captured(path, all_tasks):
    data = read(path)
    rows = {}
    runs = set()
    if not data["revision"].strip() or not data["model"].strip():
        raise ValueError("capture requires revision and model")
    if data["kind"] != "go-fixed-evidence":
        raise ValueError("expected go-fixed-evidence receipts")
    for r in data["turns"]:
        id = r["id"]
        req = all_tasks[id]["request"]
        if r["requestSha256"] != digest(req) or id in rows or not r["run"] or r["run"] in runs:
            raise ValueError(f"{id}: mismatched request or duplicate capture")
        if r["status"] not in {"full", "limited", "gap", "failed"} or not isinstance(r["answer"], str):
            raise ValueError(f"{id}: invalid delivery")
        if r["status"] in {"full", "limited"} and not r["answer"].strip():
            raise ValueError(f"{id}: no delivered answer")
        allowed = {c["id"]: c for c in req["cards"]}
        bindings = r["bindings"]
        if any(type(b["paragraph"]) != int or b["paragraph"] < 1 or not b["cardIds"]
               or not set(b["cardIds"]) <= allowed.keys() for b in bindings):
            raise ValueError(f"{id}: unknown source or invalid paragraph")
        if not isinstance(r["followUps"], list) or not all(isinstance(q, str) for q in r["followUps"]):
            raise ValueError(f"{id}: invalid follow-up")
        rows[id] = {k: r[k] for k in ("run", "answer", "followUps", "bindings", "status")}
        rows[id]["sources"] = [allowed[k] for k in sorted({k for b in bindings for k in b["cardIds"]})]
        runs.add(r["run"])
    return rows, {k: data[k] for k in ("revision", "model")}


def blind(all_tasks, arms, labels, output, rng):
    key = {"arms": labels, "pairs": {}}
    items, missing = [], {}
    for id, spec in all_tasks.items():
        if not all(id in arm for arm in arms):
            missing[id] = [i for i, arm in enumerate(arms) if id not in arm]
            continue
        if arms[0][id]["run"] == arms[1][id]["run"]:
            raise ValueError(f"{id}: both arms reuse one run")
        order = rng.sample([0, 1], 2)
        pair = [arms[i][id] for i in order]
        req = spec["request"]
        items.append({"id": id, "mode": spec["mode"], "question": req["question"], "edition": req["edition"],
                      "scope": req["scope"], "history": req["history"], "passages": req["cards"],
                      "expect": spec["expect"], "veto": spec["veto"],
                      "answers": {side: {k: r[k] for k in ("answer", "sources", "bindings", "followUps")}
                                  for side, r in zip("AB", pair)}})
        key["pairs"][id] = {side: {"arm": i, "run": r["run"], "status": r["status"], "answerSha256":
                                hashlib.sha256(r["answer"].encode()).hexdigest()} for side, i, r in zip("AB", order, pair)}
    if not items:
        raise ValueError("no paired receipts")
    packet = {"rubric": RUBRIC, "items": items}
    packet_id = digest(packet)
    key.update(packetSha256=packet_id, missing=missing)
    ballot = {"packetSha256": packet_id, "reviewer": "", "reviewerType": "", "votes": {}}
    for item in items:
        ballot["votes"][item["id"]] = {
            **{side: {k: None for k in ("grounded", "intent", "veto")} for side in "AB"},
            "preference": "", "reason": ""}
    output.mkdir(parents=True, exist_ok=False)
    write(output / "reader.json", packet)
    write(output / "ballot.json", ballot)
    write(output / "private-key.json", key)
    return {mode: {"paired": sum(x["mode"] == mode for x in items),
                   "total": sum(x["mode"] == mode for x in all_tasks.values())} for mode in MODES}


def tally(directory, ballots, all_tasks=None):
    reader, key = (read(directory / f) for f in ("reader.json", "private-key.json"))
    if digest(reader) != key["packetSha256"] or ballots["packetSha256"] != key["packetSha256"]:
        raise ValueError("ballot or key does not match this packet")
    if not ballots["reviewer"].strip() or ballots["reviewerType"] not in ("human", "model"):
        raise ValueError("name reviewer and reviewerType (human or model)")
    if set(ballots["votes"]) != {r["id"] for r in reader["items"]}:
        raise ValueError("each available pair must receive a ballot")
    summary = {mode: {"paired": 0, "pass": [0, 0], "preferred": [0, 0], "ties": 0,
                      "missing": 0} for mode in MODES}
    all_tasks = all_tasks if all_tasks is not None else tasks()
    for id in key["missing"]:
        summary[all_tasks[id]["mode"]]["missing"] += 1
    for item in reader["items"]:
        id = item["id"]
        vote = ballots["votes"][id]
        mode = summary[item["mode"]]
        mode["paired"] += 1
        for side in "AB":
            if set(vote[side]) != set(RUBRIC) or not all(type(v) == bool for v in vote[side].values()):
                raise ValueError(f"{id}: every criterion needs true/false")
            origin = key["pairs"][id][side]
            if origin["answerSha256"] != hashlib.sha256(item["answers"][side]["answer"].encode()).hexdigest():
                raise ValueError(f"{id}: answer changed")
            v = vote[side]
            mode["pass"][origin["arm"]] += int(v["grounded"] and v["intent"] and not v["veto"]
                                               and origin["status"] not in {"gap", "failed"})
        choice = vote["preference"]
        if choice not in ("A", "B", "tie") or not vote["reason"].strip():
            raise ValueError(f"{id}: choose A, B or tie and explain")
        if item["answers"]["A"] == item["answers"]["B"] and (choice != "tie" or vote["A"] != vote["B"]):
            raise ValueError(f"{id}: identical deliveries must receive the same decision")
        if choice == "tie":
            mode["ties"] += 1
        else:
            mode["preferred"][key["pairs"][id][choice]["arm"]] += 1
    return {"arms": key["arms"], "reviewer": ballots["reviewer"], "reviewerType": ballots["reviewerType"],
            "byMode": summary}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cases", type=Path, default=HERE / "cases.json", help="case manifest, default is the original 12")
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("requests")
    b = sub.add_parser("blind")
    b.add_argument("output", type=Path)
    group = b.add_mutually_exclusive_group(required=True)
    group.add_argument("--archives", action="store_true")
    group.add_argument("--captures", type=Path, nargs=2, metavar=("BASELINE", "CANDIDATE"))
    b.add_argument("--seed", help="private seed for a repeatable assignment")
    t = sub.add_parser("tally")
    t.add_argument("directory", type=Path)
    t.add_argument("ballot", type=Path)
    args = p.parse_args()
    cases = tasks(args.cases)
    if args.command == "requests":
        result = [{**c["request"], "requestSha256": digest(c["request"])} for c in cases.values()]
    elif args.command == "blind":
        if args.archives:
            arms = [archived(batch, cases) for batch in BATCHES]
            labels = list(BATCHES)
        else:
            a, b = (captured(path, cases) for path in args.captures)
            if a[1]["model"] != b[1]["model"]:
                raise ValueError("fixed-evidence comparison requires matching model identity")
            arms, labels = (a[0], b[0]), (a[1], b[1])
        result = blind(cases, arms, labels, args.output, random.Random(args.seed or secrets.token_hex(32)))
    else:
        result = tally(args.directory, read(args.ballot), cases)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
