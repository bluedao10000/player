"""Mirror three public reader snapshots into an empty local benchmark schema."""
import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit, parse_qs

ROOT = Path(__file__).resolve().parent
WORKS = {"bebop": "cowboy-bebop-tv", "naruto": "naruto-tv-2002", "tide": "tidepost"}
parser = argparse.ArgumentParser()
parser.add_argument("snapshots", type=Path, help="directory of folio-audit-{work}--{chapter}.json")
args = parser.parse_args()
dsn = os.environ["DATABASE_URL"]
url = urlsplit(dsn)
if url.hostname not in ("localhost", "127.0.0.1", "::1") or parse_qs(url.query).get("search_path") != ["story_benchmark"]:
    raise SystemExit("use a fresh local story_benchmark schema")
data = io.StringIO()
writer = csv.writer(data, lineterminator="\n")
for alias, slug in WORKS.items():
    raw = (args.snapshots / f"folio-audit-{alias}-public.json").read_bytes()
    world = json.loads(raw)
    assert world["work"]["slug"] == slug
    chapters = {}
    for line in world["storylines"]:
        for entry in line["chapters"]:
            key = entry["slug"]
            path = args.snapshots / f"folio-audit-{slug}--{key}.json"
            chapter = json.loads(path.read_bytes())
            assert chapter["work"] == world["work"] and chapter["chapter"]["slug"] == key
            chapters[key] = chapter
    snapshot = json.dumps({"overview": world, "chapters": list(chapters.values())}, ensure_ascii=False)
    writer.writerow([snapshot, hashlib.sha256(snapshot.encode()).hexdigest()])
# COPY via CSV keeps source prose outside SQL syntax.
sql = "BEGIN;\nCREATE TEMP TABLE samples(doc jsonb, digest text) ON COMMIT DROP;\nCOPY samples FROM STDIN CSV;\n"
sql += data.getvalue() + "\\.\n" + (ROOT / "import.sql").read_text() + "\nCOMMIT;\n"
# libpq accepts search_path via PGOPTIONS. pgx additionally accepts it in the URI.
from urllib.parse import urlencode, urlunsplit
params = parse_qs(url.query)
params.pop("search_path")
dsn = urlunsplit(url._replace(query=urlencode(params, doseq=True)))
subprocess.run(["psql", "-Xq", "-v", "ON_ERROR_STOP=1", dsn], input=sql, text=True,
               env={**os.environ, "PGOPTIONS": "-c search_path=story_benchmark"}, check=True)
