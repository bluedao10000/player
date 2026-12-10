"""Prepare, release or inspect the independently reviewed graph fixture in story_replay."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("stage", choices=("propose", "release", "observe", "observe-context"))
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
module = here.parents[2] / "apps" / "sync"
with tempfile.TemporaryDirectory() as tmp:
    overlay = Path(tmp) / "overlay.json"
    overlay.write_text(json.dumps({"Replace": {str(module / "cmd/knowledge/story_graph_probe_test.go"): str(here / "probe_test.go")}}))
    subprocess.run(["go", "-C", str(module), "test", "-count=1", "-overlay", str(overlay),
                    "./cmd/knowledge", "-run", "^TestGraphProbe$", "-v"], check=True, env={
                        **os.environ, "GRAPH_PROBE_DIR": str(here), "GRAPH_PROBE_STAGE": args.stage,
                        "GRAPH_PROBE_OUTPUT": str(args.output.resolve())})
