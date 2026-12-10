"""Check that each cited Gin answer matches a complete, accepted Pi final review."""
import argparse
import hashlib
import json
import re
import sqlite3
from pathlib import Path
from zipfile import ZipFile

SUITES = ("golden", "acceptance", "regression-v21")
CHECKS = {"identity", "order", "coverage", "support"}
FINAL_STAGES = {"verify", "recheck", "shorter-check", "recomposed-check", "excerpt-check", "excerpt-recheck", "direct-check", "direct-shorter-check", "corrected-paragraph-check"}


def model_answer(message):
    raw = "".join(part["text"] for part in message["content"] if part.get("type") == "text")
    try:
        return json.loads(re.sub(r"^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$", "", raw.strip(), flags=re.I))
    except ValueError:
        return None


def review(db, receipt):
    answer = receipt["answer"]
    row = {"case": receipt["case"], "run": receipt["run"],
           "answerSHA256": hashlib.sha256(answer.encode()).hexdigest()}
    if receipt["status"] != "completed" or receipt["pi"]["models"] != ["deepseek-flash"]:
        raise ValueError(f"{row['case']}: missing completed DeepSeek receipt")
    if not receipt["citations"]:
        return dict(row, result="scoped_gap")
    submissions = db.execute(
        "select conversation_id,json_extract(request_id,'$') from submissions "
        "where json_extract(request_id,'$') like ? and status='done' order by id desc",
        (receipt["run"] + "/story/final/%",),
    )
    for cid, request in submissions:
        stage = request.rsplit("/", 1)[1]
        if stage not in FINAL_STAGES:
            continue
        messages = [msg for (record,) in db.execute(
            "select record from entries where conversation_id=? order by id", (cid,)
        ) for msg in json.loads(record).get("model", [])]
        data = next((json.loads(m["content"]) for m in messages if m["role"] == "user"), None)
        verdict = next((model_answer(m) for m in reversed(messages) if m["role"] == "assistant"), None)
        if not data or not isinstance(verdict, dict) or not verdict.get("approved") or data.get("answer") != answer:
            continue
        segments = data["segments"]
        proofs = {p["index"]: p["sources"] for p in verdict["proofs"]}
        if (len(segments) != len(verdict["proofs"]) or verdict["issues"] or
                not all(verdict["checks"].get(k) is True for k in CHECKS) or
                "\n\n".join(s["text"] for s in segments) != answer):
            continue
        sources = {s["index"]: s["id"] for s in data["sources"]}
        ids = []
        blocks = []
        for index, segment in enumerate(segments):
            cited = segment["sources"]
            if sorted(proofs.get(index, [])) != sorted(cited) or len(set(cited)) != len(cited):
                break
            block = [sources[i] for i in cited]
            ids.extend(block)
            blocks.append(block)
        else:
            if list(dict.fromkeys(ids)) == receipt["citations"]:
                return dict(row, result="verified", stage=stage, paragraphs=blocks)
    raise ValueError(f"{row['case']}: persisted answer or citations do not match a successful complete review")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipts", type=Path)
    parser.add_argument("pi_state", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    result = {}
    with sqlite3.connect(args.pi_state.resolve().as_uri() + "?mode=ro", uri=True) as db:
        for suite in SUITES:
            with ZipFile(args.receipts / (suite + ".zip")) as archive:
                result[suite] = [review(db, json.loads(archive.read(name))) for name in sorted(archive.namelist())]
            rows = result[suite]
            print(f"{suite}: {sum(row['result']=='verified' for row in rows)} exact final reviews, "
                  f"{sum(row['result']=='scoped_gap' for row in rows)} uncited answers")
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
