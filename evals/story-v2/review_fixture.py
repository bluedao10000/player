"""Replay the independently accepted editorial decision in the dedicated local DB."""

import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

from snapshot import HERE

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revisions", action="store_true")
    args = parser.parse_args()
    module = HERE.parents[1] / "apps" / "sync"
    virtual = module / "cmd" / "knowledge" / "story_benchmark_approval_test.go"
    with tempfile.TemporaryDirectory() as tmp:
        overlay = Path(tmp) / "overlay.json"
        overlay.write_text(
            json.dumps(
                {"Replace": {str(virtual): str(HERE / "review_fixture_test.go")}}
            )
        )
        subprocess.run(
            [
                "go",
                "-C",
                str(module),
                "test",
                "-count=1",
                "-overlay",
                str(overlay),
                "./cmd/knowledge",
                "-run",
                "^TestReviewedStorySample$",
                "-v",
            ],
            check=True,
            env={
                **os.environ,
                "STORY_FIXTURE_DIR": str(HERE),
                "STORY_REVIEW_REVISION": "1" if args.revisions else "0",
            },
        )
