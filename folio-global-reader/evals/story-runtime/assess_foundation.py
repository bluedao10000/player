"""Re-score a frozen 51-turn foundation run from its raw receipts and bound model votes."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
from statistics import median
import sys
from zipfile import ZipFile

sys.dont_write_bytecode = True
import grade
import compare
from benchmark import PUBLIC

HERE = Path(__file__).resolve().parent
SUITES = ("golden", "acceptance", "regression-v21")
LEVELS = {
    "world": 1, "scope": 1, "edition": 1,
    "character": 2, "motivation": 2, "knowledge": 2,
    "relationship": 3,
    "causality": 4, "foreshadowing": 4, "timeline": 4,
    "storytelling": 5, "style": 5,
}


def span(values):
    values = sorted(x for x in values if x is not None)
    return {"measured": len(values), "p50": median(values) if values else None,
            "p95NearestRank": values[math.ceil(len(values) * .95) - 1] if values else None}


def human_task(case, receipt):
    evidence_ids = set(receipt["citations"])
    for cid in receipt["citations"]:
        evidence_ids.update(receipt["cards"].get(cid, {}).get("evidenceIds", []))
    passages = PUBLIC[case["work"]]["chapters"][case["chapter"]]["passages"]
    return {"run": receipt["run"], "answerSHA256": grade.digest(receipt["answer"]),
            "question": case["question"], "work": case["work"], "version": receipt["version"],
            "chapter": case["chapter"], "scene": case["scene"], "rubric": case["rubric"], "anchors": case["anchors"],
            "keyPoints": case.get("keyPoints"), "forbiddenErrors": case.get("forbiddenErrors"),
            "answer": receipt["answer"], "citations": receipt["citations"],
            "cards": {i: receipt["cards"][i] for i in sorted(evidence_ids) if i in receipt["cards"]},
            "rubricSources": {key: passages[key] for key in case["anchors"] if key in passages},
            "reviewer": None, "factGrade": None, "factReason": None, "storyGrade": None, "storyReason": None}


def check_human_votes(tasks, ballots):
    by_run = {task["run"]: task for task in tasks}
    seen = set()
    for vote in ballots:
        task = by_run.get(vote["run"])
        reviewer = vote.get("reviewer")
        if (not task or vote.get("answerSHA256") != task["answerSHA256"]
                or ("answer" in vote and grade.digest(vote["answer"]) != task["answerSHA256"])):
            raise ValueError("human ballot does not match delivered answer")
        if not isinstance(reviewer, str) or not reviewer.strip() or (task["run"], reviewer.strip()) in seen:
            raise ValueError("anonymous or duplicate human ballot")
        for track in ("fact", "story"):
            reason = vote.get(track + "Reason")
            if vote.get(track + "Grade") not in {"pass", "fail"} or not isinstance(reason, str) or not reason.strip():
                raise ValueError("human review needs both tracks and reasons")
        seen.add((task["run"], reviewer.strip()))
    return len({run for run, _ in seen})


def batch_feedback(directory, tasks):
    path = directory / "human-feedback.json"
    if not path.exists():
        return None
    feedback = grade.read(path)
    filename = feedback["pack"]
    if Path(filename).name != filename or feedback["scope"] != "whole-pack":
        raise ValueError("invalid human feedback pack")
    pack = directory / filename
    if sha256(pack.read_bytes()).hexdigest() != feedback["packSHA256"]:
        raise ValueError("human feedback pack digest changed")
    bound = {(r["run"], r["answerSHA256"]) for r in tasks}
    ids = lambda rows: [(r["run"], r["answerSHA256"]) for r in rows]
    reviewed = ids(feedback["turns"])
    if reviewed != ids(grade.read(pack)) or not set(reviewed) <= bound:
        raise ValueError("human feedback refers to another run or answer")
    return {"scope": "whole-pack", "verbatim": feedback["verbatim"], "turns": len(reviewed),
            "packSHA256": feedback["packSHA256"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("batch", type=Path, help="contains source.json, editorial.json and three zipped receipt sets")
    parser.add_argument("--output", required=True, type=Path, help="new output directory")
    parser.add_argument("--human-votes", type=Path, help="optional independent human review file from the blind pack")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("choose a new output directory to preserve earlier reports")
    source = grade.read(args.batch / "source.json")
    if source["variant"] != "foundation-v1":
        raise ValueError("expected a foundation-v1 source manifest")
    route = source["model"]
    bindings = grade.accepted_reviews(args.batch / "editorial.json")
    ballots = grade.read(args.batch / "editorial.json")
    if any(row.get("model") != route or row.get("variant") != source["variant"] for row in ballots):
        raise ValueError("foreign model or candidate in external review")
    results, human, latency, tokens = [], [], [], []
    outcome, delivery, track_counts, groups, paired = Counter(), Counter(), Counter(), {}, Counter()
    levels = {str(i): {"questions": 0, "jointPass": 0} for i in range(1, 7)}
    baseline = {r["case"]: r for r in grade.read(HERE / "delivery-fix/grades.json")}
    runs = set()
    used_bindings = set()
    descriptors = {(r["run"], r["answerSHA256"], r["track"]): (r["suite"], r["case"]) for r in ballots}
    priced_turns, measured_cost = 0, 0.0

    for suite in SUITES:
        cases = grade.read(grade.CORPUS / (suite + ".json"))
        counts = Counter()
        archive_path = args.batch / (suite + ".zip")
        historical_path = HERE / "delivery-fix/D" / (suite + ".zip")
        with ZipFile(archive_path) as archive, ZipFile(historical_path) as historical:
            if sorted(archive.namelist()) != sorted(c["id"] + ".json" for c in cases):
                raise ValueError("suite membership differs: " + suite)
            for case in cases:
                receipt = json.loads(archive.read(case["id"] + ".json"))
                previous_receipt = json.loads(historical.read(case["id"] + ".json"))
                for field in ("case", "work", "version", "chapter", "scene", "question"):
                    if receipt[field] != previous_receipt[field]:
                        raise ValueError("fixed question or edition drift: " + case["id"] + " " + field)
                if receipt["case"] != case["id"] or receipt["run"] in runs:
                    raise ValueError("duplicate or mismatched receipt: " + case["id"])
                runs.add(receipt["run"])
                if receipt["source"] != source or set(receipt["pi"]["models"]) - {route}:
                    raise ValueError("unverified receipt source or model: " + case["id"])
                key = (receipt["run"], grade.digest(receipt["answer"]))
                reviews = bindings.get(key, {})
                if reviews:
                    if any(descriptors[(*key, track)] != (suite, case["id"]) for track in reviews):
                        raise ValueError("review suite or case identity is incorrect")
                    used_bindings.add(key)
                if receipt["status"] not in {"completed", "failed", "cancelled"}:
                    raise ValueError("receipt was not terminal: " + case["id"])
                hard = grade.score(case, receipt)
                if receipt["status"] == "completed" and receipt.get("answerStatus") not in {"full", "limited", "gap"}:
                    hard.append(["Incomplete Answer", "missing foundation delivery status"])
                row = {"suite": suite, "case": case["id"], "run": key[0], "answerSHA256": key[1],
                       "status": receipt["status"], "answerStatus": receipt["answerStatus"], "hardGates": hard,
                       "review": reviews}
                fact, story = compare.grades(row)
                joint = compare.joint(row)
                previous = compare.joint(baseline[case["id"]])
                paired[previous + "->" + joint] += 1
                row.update(fact=fact, story=story, joint=joint, historicalJoint=previous)
                results.append(row)
                levels[str(LEVELS[case["dimension"]])]["questions"] += 1
                levels[str(LEVELS[case["dimension"]])]["jointPass"] += int(joint == "pass")
                counts["denominator"] += 1
                counts["jointPass"] += int(joint == "pass")
                counts["jointFail"] += int(joint == "fail")
                counts["jointUnreviewed"] += int(joint == "unreviewed")
                counts["factPass"] += int(fact == "pass")
                counts["storyPass"] += int(story == "pass")
                outcome[receipt["status"]] += 1
                delivery[receipt["answerStatus"] or "unlabelled"] += 1
                track_counts.update(reviews.keys())
                elapsed = receipt.get("harnessWallMs")
                latency.append(elapsed)
                meter = receipt.get("measurement") or {}
                tokens.append(meter.get("reportedTokens"))
                if meter.get("piTariffUSD") is not None:
                    priced_turns += 1
                    measured_cost += meter["piTariffUSD"]
                if case["id"] not in baseline or baseline[case["id"]]["run"] == key[0]:
                    raise ValueError("old turn reused or missing baseline")
                if receipt["answer"].strip() and receipt["status"] == "completed":
                    human.append(human_task(case, receipt))
        groups[suite] = dict(counts)
    if len(runs) != 51 or set(bindings) != used_bindings:
        raise ValueError("incorrect denominator or orphan review")
    human_votes = grade.read(args.human_votes) if args.human_votes else []
    coverage = check_human_votes(human, human_votes)
    summary = {
        "source": source, "suites": groups, "turnStatus": dict(outcome), "answerStatus": dict(delivery),
        "levels": levels, "tracks": dict(track_counts), "paired": dict(paired),
        "harnessWallMs": span(latency), "generationReportedTokens": sum(t for t in tokens if t is not None),
        "generationTurnsWithUsage": sum(t is not None for t in tokens),
        "externalReviewTokens": sum(r["usage"]["totalTokens"] for r in ballots),
        "generationTurnsWithPrice": priced_turns, "availablePiTariffUSD": measured_cost if priced_turns else None,
        "humanBatchFeedback": batch_feedback(args.batch, human),
        "humanReviewRequested": len(human), "turnsWithHumanReview": coverage, "humanBallots": len(human_votes),
        "receiptArchiveSHA256": {s: sha256((args.batch / (s + ".zip")).read_bytes()).hexdigest() for s in SUITES},
    }
    args.output.mkdir(parents=True)
    for name, value in (("summary", summary), ("grades", results), ("human-review", sorted(human, key=lambda r: r["run"]))):
        (args.output / (name + ".json")).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(groups))


if __name__ == "__main__":
    main()
