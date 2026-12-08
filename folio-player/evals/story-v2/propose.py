"""Bind editor candidates to exact, published tool receipts in the isolated sample."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from snapshot import HERE, digest


def verified_ref(work, chapter, sample, available, key):
    sample_ref = sample["passages"][key]
    source = available[
        ("evidence/" if sample["researchRun"] else "evidence/block/") + key
    ]
    if (
        source["text"] != sample_ref["text"]
        or digest(source["text"]) != sample_ref["sha256"]
    ):
        raise ValueError(f"Stale public paragraph at {work}/{chapter}/{key}")
    if not all(
        c["url"] + " · " + c["locator"] in source["source"]
        for c in sample_ref["citations"]
    ):
        raise ValueError(f"Public citations do not match {source['key']}")
    if digest(source["text"] + "\0" + source["source"]) != source["digest"]:
        raise ValueError("Invalid source digest")
    return {k: source[k] for k in ("chapter", "key", "digest")}


def propose(cli, previous_ids=None):
    dsn = urlsplit(os.environ["DATABASE_URL"])
    if dsn.hostname not in ("127.0.0.1", "localhost", "::1") or parse_qs(dsn.query).get(
        "search_path"
    ) != ["story_benchmark"]:
        raise ValueError("Expected localhost and the isolated story_benchmark schema")
    public = json.loads((HERE / "published.json").read_text())
    name = "revisions.json" if previous_ids is not None else "candidates.json"
    candidates = json.loads((HERE / name).read_text())
    chapters, proposed = {}, {}
    for item in candidates:
        work, chapter = item["work"], item["chapter"]
        if (work, chapter) not in chapters:
            raw = subprocess.check_output(
                [cli, "story-sources", work, chapter], text=True
            )
            chapters[work, chapter] = {s["key"]: s for s in json.loads(raw)}
        available = chapters[work, chapter]
        sample = public[work]["chapters"][chapter]

        refs = {
            key: verified_ref(work, chapter, sample, available, key)
            for key in set(item["evidence"])
            | {item["reveal"]}
            | set(item["awareness"].values())
        }
        payload = {
            k: item[k]
            for k in (
                "work",
                "key",
                "domain",
                "subject",
                "predicate",
                "object",
                "text",
                "assertionType",
            )
        }
        payload.update(
            version=next(iter(available.values()))["version"],
            evidence=[refs[k] for k in item["evidence"]],
            reveal=refs[item["reveal"]],
            awareness={p: refs[k] for p, k in item["awareness"].items()},
            confidence=1 if item["assertionType"] == "fact" else 0.8,
            provenance={"source": "editorial:folio/story-v2/public-reader-sample"},
        )
        if previous_ids is not None:
            payload["supersedes"] = previous_ids[item["supersedesKey"]]
        if sample["episode"] is not None:
            payload["releaseOrder"] = sample["episode"]
        proposed[item["key"]] = int(
            subprocess.check_output(
                [cli, "story-propose"], input=json.dumps(payload), text=True
            )
        )
    return proposed


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--cli",
        required=True,
        help="Path to the knowledge CLI built from this checkout",
    )
    p.add_argument(
        "--output",
        type=Path,
        required=True,
        help="Stable key to proposed candidate ID, for independent review",
    )
    p.add_argument(
        "--revise",
        type=Path,
        help="Apply reviewed issue corrections using the original key-to-ID map",
    )
    args = p.parse_args()
    ids = propose(
        args.cli, json.loads(args.revise.read_text()) if args.revise else None
    )
    args.output.write_text(json.dumps(ids, ensure_ascii=False, indent=2) + "\n")
    print(f"{len(ids)} proposed candidate IDs written to {args.output}")
