"""Pack only the transcript material needed for independent offline verification."""
import gzip
import json
from pathlib import Path
import sys

from trials import HERE, sha

lab = Path(sys.argv[1])
archive = {"runs": {}, "text": {}}
for run in json.loads((HERE / "scorecard.json").read_text())["runs"]:
    rid = run["id"]
    root = lab / run["arm"]
    archive["runs"][rid] = {
        role: json.loads((lab / f"{rid}.{suffix}.json").read_text())
        for role, suffix in (("worker", "trace"), ("judge", "judge"))
    }
    root_text = (root / "AGENTS.md").read_bytes()
    archive["text"][sha(root_text)] = root_text.decode()
    for read in run["reads"]:
        start = read["offset"]
        content = (root / read["path"]).read_bytes()[start:start + read["bytes"]]
        assert sha(content) == read["sha256"]
        archive["text"][sha(content)] = content.decode()
(HERE / "transcripts.json.gz").write_bytes(
    gzip.compress(json.dumps(archive, ensure_ascii=False).encode(), mtime=0)
)
