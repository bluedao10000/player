"""Check a returned human ballot against a blind pack before or after the full run."""
import argparse
import gzip
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from assess_foundation import check_human_votes
from grade import digest


def read(path):
    data = path.read_bytes()
    return json.loads(gzip.decompress(data) if path.suffix == ".gz" else data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack", required=True, type=Path)
    parser.add_argument("--ballots", required=True, type=Path)
    args = parser.parse_args()
    tasks = read(args.pack)
    if not all(digest(task["answer"]) == task["answerSHA256"] for task in tasks):
        raise ValueError("blind pack contains a changed answer")
    ballots = read(args.ballots)
    n = check_human_votes(tasks, ballots)
    print(f"{n}/{len(tasks)} delivered answers have a bound human review ({len(ballots)} ballots)")


if __name__ == "__main__":
    main()
