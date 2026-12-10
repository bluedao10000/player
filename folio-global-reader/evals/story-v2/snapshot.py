"""Capture the public reader edition and the locator for each paragraph; no credentials."""

import argparse
import hashlib
import json
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = "https://www.folio.example/api/v1/knowledge/worlds"
WORKS = {"cowboy-bebop-tv": "bebop", "naruto-tv-2002": "naruto", "tidepost": "tide"}


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def capture(load):
    results = {}
    for work in WORKS:
        world = load(work, "")
        if world["work"]["slug"] != work:
            raise ValueError(f"Expected {work}")
        chapters = {}
        for line in world["storylines"]:
            for entry in line["chapters"]:
                slug = entry["slug"]
                if slug in chapters or entry.get("read_state") != "readable":
                    continue
                data = load(work, slug)
                if (
                    data["work"]["work_id"] != world["work"]["work_id"]
                    or data["chapter"]["slug"] != slug
                ):
                    raise ValueError(f"Wrong edition or chapter at {work}/{slug}")
                research = (data["research"] or {}).get("paragraphs", [])
                passages = data.get("reader_passages") or data["blocks"]
                if research and len(passages) != len(research):
                    raise ValueError(f"Unmatched evidence at {work}/{slug}")
                records = {}
                for i, passage in enumerate(passages):
                    if research:
                        cites = research[i]["cites"]
                        if not cites or not all(
                            c["quote"] and c["url"] and c["locator"] for c in cites
                        ):
                            raise ValueError(
                                f"Missing citation at {work}/{slug}#{i + 1}"
                            )
                        citations = sorted(
                            {
                                (
                                    c["url"].partition(":~:text=")[0].rstrip("#"),
                                    c["locator"],
                                )
                                for c in cites
                            }
                        )
                    else:
                        citations = sorted(
                            {(c["uri"], c["locator"]) for c in data["attribution"]}
                        )
                    key = passage["key"]
                    if not citations or key in records:
                        raise ValueError(
                            f"Unattributed or duplicate passage {work}/{slug}/{key}"
                        )
                    records[key] = {
                        "text": passage["text"],
                        "sha256": digest(passage["text"]),
                        "anchors": passage.get("anchors") or [],
                        "citations": [{"url": u, "locator": l} for u, l in citations],
                    }
                chapters[slug] = {
                    "episode": entry.get("episode"),
                    "title": entry["title"],
                    "researchRun": (data["research"] or {}).get("run_id"),
                    "passages": records,
                }
        results[work] = {
            "edition": world["work"]["edition_label"],
            "workId": world["work"]["work_id"],
            "publicRevision": world["work"]["revision"],
            "chapters": chapters,
        }
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--from-dir",
        type=Path,
        help="Use saved raw HTTP responses instead of making GET requests",
    )
    parser.add_argument(
        "--save-raw",
        type=Path,
        help="Cache the GET responses for the isolated PostgreSQL mirror",
    )
    parser.add_argument(
        "--output",
        type=Path,
        required=True,
        help="Write a capture for comparison with the pinned sample",
    )
    args = parser.parse_args()

    def load(work, slug):
        if args.from_dir:
            name = f"{work}--{slug}" if slug else f"{WORKS[work]}-public"
            return json.loads((args.from_dir / f"folio-audit-{name}.json").read_bytes())
        route = f"{API}/{work}" + (f"/chapters/{slug}" if slug else "")
        request = urllib.request.Request(
            route, headers={"User-Agent": "Folio-Story-Audit/2.0"}
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
        if args.save_raw:
            args.save_raw.mkdir(parents=True, exist_ok=True)
            name = f"{work}--{slug}" if slug else f"{WORKS[work]}-public"
            (args.save_raw / f"folio-audit-{name}.json").write_bytes(raw)
        return json.loads(raw)

    output = capture(load)
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n")
    for work, data in output.items():
        print(
            work,
            len(data["chapters"]),
            "chapters",
            sum(len(ch["passages"]) for ch in data["chapters"].values()),
            "passages",
        )
