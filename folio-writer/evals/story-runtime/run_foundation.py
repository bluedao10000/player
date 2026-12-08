"""Run the original 51 questions against a private local reader stack and archive the first terminal turn per question."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
import sqlite3
from pathlib import Path
import sys
import time
from types import SimpleNamespace
from urllib.parse import urlsplit, parse_qs
from zipfile import ZipFile, ZIP_DEFLATED

sys.dont_write_bytecode = True
import grade
import benchmark


def save(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    temp.replace(path)


def diagnostics(state, run):
    """Export domain diagnostics from the latest Pi journal, excluding conversations and credentials."""
    query = """SELECT r.content FROM documents d JOIN document_revisions r ON r.document_id=d.id
               WHERE d.kind=? AND d.key_value=? AND r.kind='base' ORDER BY r.seq DESC LIMIT 1"""
    uri = (state / "exploration.sqlite").resolve().as_uri() + "?mode=ro"
    with sqlite3.connect(uri, uri=True) as db:
        stored = db.execute(query, (json.dumps("folio.exploration.story-runtime"),
                                    json.dumps(run + "/foundation-v1"))).fetchone()
    if not stored:
        return None
    checkpoint = json.loads(json.loads(stored[0])["encoded"])
    outputs = {entry["stage"]: entry["value"] for entry in checkpoint["journal"] if entry["kind"] == "output"}
    snapshot = outputs.get("understanding") or {}
    audit = outputs.get("review") or {}
    return {
        "checkpointSHA256": checkpoint.get("sha256"), "checkpointVersion": checkpoint["version"],
        "stages": [dict(stage=e["stage"], kind=e["kind"], attempt=e["attempt"],
                        **({"failure": e["failure"]} if "failure" in e else {})) for e in checkpoint["journal"]],
        "evidenceReliable": (outputs.get("evidence") or {}).get("reliable"),
        "snapshotSchema": snapshot.get("schema_version"), "workVersion": snapshot.get("work_version"),
        "snapshotCounts": {k: len(v) for k, v in snapshot.items() if isinstance(v, list)},
        "failureReasons": audit.get("failureReasons", []),
        "rounds": [{"stage": r.get("candidate", {}).get("stage"), "pass": r["pass"],
                    "fact": r["fact"], "story": r["story"]} for r in audit.get("rounds", [])],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", required=True)
    parser.add_argument("--pi-state", required=True, type=Path, help="directory of this run's exploration.sqlite")
    parser.add_argument("--source", required=True, type=Path, help="manifest for the immutable running candidate")
    parser.add_argument("--output", required=True, type=Path, help="fresh private output directory")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    loopback = {"localhost", "127.0.0.1", "::1"}
    dsn = urlsplit(os.environ["DATABASE_URL"])
    if (urlsplit(args.api).scheme != "http" or urlsplit(args.api).hostname not in loopback or dsn.hostname not in loopback
            or parse_qs(dsn.query).get("search_path") != ["story_benchmark"]):
        parser.error("use a local reader API and dedicated story_benchmark schema")
    source = grade.read(args.source)
    if source.get("variant") != "foundation-v1" or not source.get("runtimeSourceSHA256") or not source.get("model"):
        parser.error("source manifest must pin the candidate, digest and model")
    if args.jobs < 1 or args.jobs > 4:
        parser.error("jobs must be between one and four")
    args.output.mkdir(parents=True, exist_ok=False, mode=0o700)
    save(args.output / "source.json", source)
    cases = []
    for suite in grade.SUITES:
        (args.output / suite).mkdir()
        for case in grade.read(grade.CORPUS / (suite + ".json")):
            cases.append((suite, case))
    priority = {"acceptance-7-tell": 0, "R06": 1, "naruto-character": 2, "bebop-partners": 3, "R03": 4, "R08": 5}
    cases.sort(key=lambda pair: priority.get(pair[1]["id"], 10))

    def collect(pair):
        suite, case = pair
        opts = SimpleNamespace(api=args.api, receipts=args.output / suite, wait=1800,
                               pi_state=args.pi_state / "exploration.sqlite")
        start = time.monotonic()
        benchmark.live(case, opts)
        benchmark.enrich(opts, [case])
        path = opts.receipts / (case["id"] + ".json")
        row = grade.read(path)
        if row["status"] not in ("completed", "failed", "cancelled") or set(row["pi"]["models"]) - {source["model"]}:
            raise ValueError("unverified terminal status or unexpected model: " + case["id"])
        row["measurement"] = grade.measurements(args.pi_state, row["run"])
        row["stageDiagnostics"] = diagnostics(args.pi_state, row["run"])
        row["source"] = source
        row["harnessWallMs"] = round((time.monotonic() - start) * 1000)
        save(path, row)

    with ThreadPoolExecutor(args.jobs) as pool:
        list(pool.map(collect, cases))
    for suite in grade.SUITES:
        archive_path = args.output / (suite + ".zip")
        with ZipFile(archive_path, "x", compression=ZIP_DEFLATED) as archive:
            for _, case in (pair for pair in cases if pair[0] == suite):
                path = args.output / suite / (case["id"] + ".json")
                archive.write(path, path.name)
        print(suite, sha256(archive_path.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
