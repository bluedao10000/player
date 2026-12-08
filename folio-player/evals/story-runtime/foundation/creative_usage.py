"""Export measured scene costs and fact/narrative verdicts without prompts, private keys or reasoning traces."""
import argparse
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import sqlite3
from uuid import UUID

from creative import ALTERNATIVE, CASES, CONTINUATION


def pi_id(reader_id, receipt, branch, revision, key, question):
    ids = receipt["ids"]
    editions = {int(card["id"].split("/")[1]) for card in receipt["observations"]["source"]["cards"]
                if card["id"].startswith(receipt["work"] + "/")}
    if len(editions) != 1:
        raise ValueError("Missing or conflicting evidence editions")
    parts = [reader_id, receipt["work"], ids["session"], ids[branch], editions.pop(), revision,
             ids[key], question, ids["source"]]
    data = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode()
    return str(UUID(bytes=hashlib.sha256(data).digest()[:16], version=5))


def summarize(state, turn):
    scene = state / ("scene-" + turn + ".sqlite")
    with sqlite3.connect(state / "model-usage.sqlite") as db:
        calls = []
        for row, in db.execute("SELECT payload FROM outbox WHERE json_extract(payload,'$.subject')=? ORDER BY rowid",
                               ("story:" + turn,)):
            item = json.loads(row)
            if item.get("finished"):
                calls.append({k:item.get(k) for k in ("id","started","finished","outcome","model","resolved","usage")})
    phases, reviews, proposed_cast = [], [], []
    with sqlite3.connect(scene) as db:
        for key, status, entry in db.execute("""
                SELECT s.request_id,s.status,e.record
                FROM submissions s LEFT JOIN entries e ON e.id=json_extract(s.record,'$.answer')
                ORDER BY s.id"""):
            name = json.loads(key).split("/")[-1]
            phases.append({"name":name,"status":status})
            if not entry or ("review" not in name and name not in ("original-plan","original-plan-repair")):
                continue
            message = json.loads(entry)["model"][0]
            answer = "".join(part["text"] for part in message["content"] if part["type"]=="text")
            try:
                verdict = json.loads(answer.strip().removeprefix("```json").removesuffix("```"))
            except ValueError:
                verdict = {}
            if name in ("original-plan","original-plan-repair"):
                proposed_cast.append({"stage":name,"cast":[
                    {"name":row.get("name"),"origin":row.get("origin")}
                    for row in verdict.get("cast",[]) if isinstance(row,dict)]})
            else:
                reviews.append({"stage":name,"checks":verdict.get("checks"),"issues":verdict.get("issues")})
    measures = [row["usage"] or {} for row in calls]
    ts = lambda v: datetime.fromisoformat(v.replace("Z","+00:00"))
    span = max(ts(c["finished"]) for c in calls)-min(ts(c["started"]) for c in calls) if calls else None
    return {"turn":turn,"stages":phases,"proposedCast":proposed_cast,"reviews":reviews,"calls":calls,
            "firstToLastModelSeconds":round(span.total_seconds(),2) if span is not None else None,
            "inputTokens":sum(row.get("prompt_tokens",0) for row in measures),
            "outputTokens":sum(row.get("completion_tokens",0) for row in measures),
            "cachedInputTokens":sum(row.get("prompt_tokens_details",{}).get("cached_tokens",0) for row in measures),
            "currencyCost":None,"costAvailability":"No monetary charge returned by provider"}


def write_report(directory, state, reader_id):
    out = {}
    for case, values in CASES.items():
        file = directory / (case + ".json")
        if not file.exists():
            continue
        receipt = json.loads(file.read_text())
        for key, question, branch, revision in [("first",values[4],"branch",0),
                                                ("continuation",CONTINUATION,"branch",1),
                                                ("alternative",ALTERNATIVE,"fork",0)]:
            turn = pi_id(reader_id, receipt, branch, revision, key, question)
            if (state / ("scene-" + turn + ".sqlite")).is_file():
                out[case+"-"+key] = summarize(state, turn)
    (directory/"usage-and-reviews.json").write_text(json.dumps(out, ensure_ascii=False, indent=2)+"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipts", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    args = parser.parse_args()
    write_report(args.receipts, args.state, os.environ["STORY_READER_ID"])
