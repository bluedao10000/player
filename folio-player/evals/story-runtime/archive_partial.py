"""Archive completed or failed benchmark turns already captured before a stopped run."""

import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from grade import CORPUS, SUITES, VARIANTS, archive_root, open_trace, read, state_root
from benchmark import pi_receipts


def archive(variant, trial, recovery, magpie, temporary):
    trace_copy = None

    def lookup_pi(run):
        nonlocal trace_copy
        original = source / "exploration.sqlite"
        try:
            return pi_receipts(trace_copy or original, run)
        except sqlite3.OperationalError:
            wal = original.with_name(original.name + "-wal")
            if original.is_file() and not (wal.is_file() and wal.stat().st_size):
                # The saved, checkpointed database can be read in a private
                # temporary directory even when SQLite cannot create sidecars
                # alongside the archived original.
                trace_copy = Path(temporary) / original.name
                with open_trace(original) as source_db, closing(sqlite3.connect(trace_copy)) as copy_db:
                    source_db.backup(copy_db)
                    copy_db.execute("pragma journal_mode=delete")
                return pi_receipts(trace_copy, run)
            raise

    source = state_root(variant, trial, recovery, magpie)
    target = archive_root(variant, trial, recovery, magpie)
    for suite in SUITES:
        path = target / (suite + ".zip")
        rows = {}
        if path.is_file():
            with ZipFile(path) as archived:
                rows = {name: archived.read(name) for name in archived.namelist()}
        original_count = len(rows)
        repaired = 0
        suite_cases = read(CORPUS / (suite + ".json"))
        for case in suite_cases:
            name = case["id"] + ".json"
            saved = source / suite / name
            existing = json.loads(rows[name]) if name in rows else None
            if existing:
                if not existing.get("pi", {}).get("traceUnavailable"):
                    continue
                receipt = existing
            elif saved.is_file():
                receipt = read(saved)
            else:
                continue
            if receipt.get("status") not in {"completed", "failed"}:
                continue
            if receipt["case"] != case["id"] or any(receipt[key] != case[key] for key in ("work", "chapter", "scene", "question")):
                raise ValueError(f"Terminal file has a mismatched benchmark identity: {saved}")
            if "pi" not in receipt or receipt["pi"].get("traceUnavailable"):
                try:
                    receipt["pi"] = lookup_pi(receipt["run"])
                    repaired += int(existing is not None)
                except (ValueError, sqlite3.Error):
                    receipt["pi"] = {"models": [], "phases": [], "toolCalls": [], "errors": [], "traceUnavailable": True}
            rows[name] = (json.dumps(receipt, ensure_ascii=False, indent=2) + "\n").encode()
        if len(rows) == original_count and not repaired:
            continue
        target.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".zip.tmp")
        with ZipFile(temporary, "w", compression=ZIP_DEFLATED) as archive:
            for name, body in sorted(rows.items()):
                archive.writestr(name, body)
        temporary.replace(path)
        print(variant, suite, len(rows), "/", len(suite_cases))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("variants", nargs="+", choices=list(VARIANTS))
    iterations = parser.add_mutually_exclusive_group()
    iterations.add_argument("--trial", action="store_true")
    iterations.add_argument("--recovery", action="store_true")
    iterations.add_argument("--magpie", action="store_true")
    args = parser.parse_args()
    if "A" in args.variants and not args.magpie:
        parser.error("The historical A archive is immutable")
    for variant in args.variants:
        with tempfile.TemporaryDirectory(prefix="folio-srt-trace-") as temporary:
            archive(variant, args.trial, args.recovery, args.magpie, temporary)


if __name__ == "__main__":
    main()
