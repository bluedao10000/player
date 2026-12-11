#!/usr/bin/env python3
"""Opt-in ChatGPT CLI adapter; sends only the fixed reader prompt and model-visible fixture."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

MODEL = "gpt-6.2-sol"
request = json.load(sys.stdin)
with tempfile.TemporaryDirectory() as directory:
    instructions = Path(directory) / "reader.txt"
    instructions.write_text(request["system"] + "\nAnswer the supplied fictional reader request directly. Use no tools.")
    process = subprocess.run([
        "codex", "exec", "--ignore-user-config", "--ignore-rules", "--ephemeral",
        "--skip-git-repo-check", "--sandbox", "read-only", "--model", MODEL,
        "-c", 'model_reasoning_effort="low"', "-c", f"model_instructions_file={json.dumps(str(instructions))}",
        "-C", directory, "--json", "-"], input=json.dumps(request["input"], ensure_ascii=False),
        text=True, capture_output=True, cwd=directory, timeout=160)
    if process.returncode != 0:
        sys.exit("Codex model request failed")
    events = [json.loads(line) for line in process.stdout.splitlines() if line.strip()]
    started = [e["thread_id"] for e in events if e.get("type") == "thread.started"]
    messages = [e["item"]["text"] for e in events if e.get("type") == "item.completed" and
                e["item"].get("type") == "agent_message"]
    if (len(started) != 1 or len(messages) != 1 or not any(e["type"] == "turn.completed" for e in events) or
            any(e.get("item", {}).get("type") not in (None, "reasoning", "agent_message") for e in events)):
        sys.exit("Codex did not complete a single, tool-free answer")
    print(json.dumps({"id": started[0], "model": MODEL, "text": messages[0]}, ensure_ascii=False))
