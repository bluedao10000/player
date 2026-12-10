"""Score isolated default A receipts against matching frozen Foundation cases."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import compare
import grade
from benchmark import score


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("control", type=Path, help="directory with A/<suite>/<case>.json")
    parser.add_argument("foundation", type=Path, help="directory with scoring/grades.json")
    args = parser.parse_args()
    reference = {(row["suite"], row["case"]): row for row in
                 grade.read(args.foundation / "scoring/grades.json")}
    ballots = {}
    for track in ("fact", "story", "story-cross"):
        for row in grade.read(args.control / "reviews" / f"{track}.json"):
            assert row["track"] == track and row["model"] == "codex/gpt-6.2-sol" and row["variant"] == "A"
            key = (row["run"], row["answerSHA256"], track)
            if key in ballots:
                raise ValueError("duplicate ballot")
            ballots[key] = row
    results = []
    for suite in grade.SUITES:
        for case in grade.read(grade.CORPUS / f"{suite}.json"):
            key = (suite, case["id"])
            path = args.control / "A" / suite / f"{case['id']}.json"
            if not path.exists():
                continue
            receipt = grade.read(path)
            if receipt["pi"]["models"] != ["codex/gpt-6.2-sol"]:
                raise ValueError(f"unexpected model on {key}")
            digest = sha256(receipt["answer"].encode()).hexdigest()
            review = {track: ballots[(receipt["run"], digest, track)] for track in ("fact", "story", "story-cross")}
            row = {**receipt, "hardGates": score(case, receipt), "review": review}
            results.append({"suite": suite, "case": case["id"], "control": compare.joint(row),
                            "candidate": reference[key]["joint"], "hardGates": row["hardGates"],
                            "run": receipt["run"], "answerSHA256": digest})
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
