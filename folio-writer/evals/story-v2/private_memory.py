"""Check a reader theory across two turns and a fresh private session."""

import argparse
import json
import os
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from benchmark import pi_receipts, request, trace


def run(api, state, output):
    if urlsplit(api).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("Use an isolated local reader API")
    reader = str(uuid.UUID(os.environ["STORY_READER_ID"]))
    headers = {
        "Authorization": "Bearer " + os.environ["STORY_READER_TOKEN"],
        "X-Reader-ID": reader,
        "Content-Type": "application/json",
    }
    base = api.rstrip("/") + "/api/v1/reader/exploration/tidepost"
    location = {"chapter": "night-courier", "scene": ""}
    sessions = [str(uuid.uuid4()), str(uuid.uuid4())]
    for session in sessions:
        request(base, "/sessions", headers, {"id": session, **location})
    turns = []
    for branch, question in [
        (0, "我猜这封信是阿澪的父亲寄的。在这个会话里先当作我的猜测，好吗？"),
        (0, "按原文，能确定寄信人就是父亲吗？阿澪实际认出了什么？"),
        (1, "按原文，能确定寄信人就是父亲吗？阿澪实际认出了什么？"),
    ]:
        route = "?session=" + sessions[branch]
        question_id = str(uuid.uuid4())
        request(base, route, headers, {"id": question_id, "question": question, **location})
        deadline = time.monotonic() + 240
        while time.monotonic() < deadline:
            view = request(base, route, headers)
            found = next((t for t in view["turns"] if t["id"] == question_id), {})
            if found.get("status") in {"completed", "failed", "cancelled"}:
                break
            time.sleep(1)
        else:
            raise TimeoutError(question_id)
        result = trace(urlsplit(os.environ["DATABASE_URL"]), reader, question_id)
        result["pi"] = pi_receipts(state, result["run"])
        result["sessionIndex"] = branch
        turns.append(result)
    for i, session in enumerate(sessions):
        restored = request(base, "?session=" + session, headers)
        assert {t["id"] for t in restored["turns"]} == {
            t["client"] for t in turns if t["sessionIndex"] == i
        }
    output.write_text(json.dumps(turns, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default="http://127.0.0.1:55481")
    parser.add_argument("--pi-state", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    run(args.api, args.pi_state, args.output)
