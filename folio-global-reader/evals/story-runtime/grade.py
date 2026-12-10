"""Audit saved reader turns, bind independent editorial votes, and export Pi measurements."""

import argparse
from collections import Counter
from contextlib import closing
from hashlib import sha256
import json
import re
from pathlib import Path
import sqlite3
import sys
from zipfile import ZipFile

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CORPUS = HERE.parent / "story-v2"
sys.path.insert(0, str(CORPUS))
from benchmark import score  # noqa: E402

SUITES = ("golden", "acceptance", "regression-v21")
VARIANTS = "ABCDEF"
GRADES = {"pass", "fail"}


def read(path):
    return json.loads(path.read_text())


def digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def archive_root(variant, trial, recovery=False, magpie=False):
    if magpie:
        return HERE / "magpie" / variant
    if variant == "A":
        return HERE.parent / "story-quality" / "final"
    if variant == "D" and not (trial or recovery):
        return HERE / "verified" / variant
    return HERE / "confirmed" / variant if not trial and variant in "CDEF" else HERE / variant


def state_root(variant, trial, recovery=False, magpie=False):
    if magpie:
        return ROOT / ".local/story-runtime-magpie" / variant
    if variant == "A":
        return ROOT / ".local/storyquality/final"
    if variant == "D" and not (trial or recovery):
        return ROOT / ".local/story-runtime-v3" / variant
    prefix = "story-runtime-v2" if not trial and variant in "CDEF" else "story-runtime"
    return ROOT / ".local" / prefix / variant


def cases(variant, trial, recovery=False, magpie=False, receipt_dir=None):
    seen = set()
    for suite in SUITES:
        path = (receipt_dir or archive_root(variant, trial, recovery, magpie)) / (suite + ".zip")
        if not path.is_file():
            continue
        with ZipFile(path) as archive:
            members = archive.namelist()
            if len(members) != len(set(members)):
                raise ValueError(f"{path} contains duplicate filenames")
            for case in read(CORPUS / (suite + ".json")):
                filename = case["id"] + ".json"
                if filename not in members:
                    continue
                receipt = json.loads(archive.read(filename))
                if receipt["case"] != case["id"] or receipt["run"] in seen:
                    raise ValueError(f"{path} contains a mismatched case or duplicate turn UUID")
                seen.add(receipt["run"])
                yield suite, case, receipt


def open_trace(path):
    # Immutable reads avoid creating WAL sidecars for a stopped, checkpointed
    # process. For a nonempty WAL, let SQLite read the live journal normally.
    wal = path.with_name(path.name + "-wal")
    options = "?mode=ro" if wal.exists() and wal.stat().st_size else "?mode=ro&immutable=1"
    return closing(sqlite3.connect(path.resolve().as_uri() + options, uri=True))


def provider_attempts(state):
    path = state / "model-usage.sqlite"
    if not path.is_file():
        return None
    calls = {}
    with open_trace(path) as db:
        for (raw,) in db.execute("select payload from outbox where json_extract(payload,'$.subject')='exploration:reader'"):
            event = json.loads(raw)
            current = calls.setdefault(event["id"], {})
            if event["outcome"] == "started":
                current.setdefault("started", event["started"])
            else:
                current.update({field: event[field] for field in ("started", "finished", "outcome", "status", "usage") if field in event})
    statuses = Counter(str(call.get("status", call.get("outcome", "pending"))) for call in calls.values())
    started = min((call["started"] for call in calls.values() if call.get("started")), default=None)
    finished = max((call["finished"] for call in calls.values() if call.get("finished")), default=None)
    return {
        "attempts": len(calls), "httpAndOutcomeCounts": dict(statuses),
        "receiptsWithUsage": sum(bool(call.get("usage")) for call in calls.values()),
        "firstStarted": started, "lastFinished": finished,
    }


def measurements(state, run):
    path = state / "exploration.sqlite"
    if not path.is_file():
        return None
    with open_trace(path) as db:
        db.execute("pragma query_only=on")
        conversations = db.execute(
            "select distinct conversation_id, json_extract(request_id,'$') from submissions "
            "where json_extract(request_id,'$') = ? or json_extract(request_id,'$') like ? order by id",
            (run, run + "/%"),
        ).fetchall()
        if not conversations:
            return None
        assistant = []
        user_starts = []
        response_ids = set()
        visited_conversations = set()
        snapshot_shape = None
        for conversation, request in conversations:
            if conversation in visited_conversations:
                continue
            visited_conversations.add(conversation)
            for (record,) in db.execute("select record from entries where conversation_id=? order by id", (conversation,)):
                for message in json.loads(record).get("model", []):
                    role = message.get("role")
                    timestamp = message.get("timestamp")
                    if role == "user":
                        if isinstance(timestamp, (int, float)):
                            user_starts.append(timestamp)
                        if snapshot_shape is None and request.endswith(("/runtime-plan", "/brief")):
                            snapshot_shape = read_snapshot_shape(message.get("content"))
                    if role != "assistant":
                        continue
                    response = message.get("responseId")
                    if response and response in response_ids:
                        continue
                    if response:
                        response_ids.add(response)
                    assistant.append(message)
    reported_tokens = []
    reported_costs = []
    finishes = []
    cache_reads = []
    for message in assistant:
        usage = message.get("usage") or {}
        total_tokens = usage.get("totalTokens")
        amount = (usage.get("cost") or {}).get("total")
        if isinstance(total_tokens, (int, float)) and total_tokens > 0:
            reported_tokens.append(total_tokens)
            cache_reads.append(usage.get("cacheRead", 0))
            if isinstance(amount, (int, float)) and amount > 0:
                reported_costs.append(amount)
        if isinstance(message.get("timestamp"), (int, float)) and isinstance(message.get("durationMs"), (int, float)):
            finishes.append(message["timestamp"] + message["durationMs"])
    return {
        "assistantMessages": len(assistant),
        "meteredMessages": len(reported_tokens),
        "pricedMessages": len(reported_costs),
        "providerErrorMessages": sum(item.get("stopReason") == "error" for item in assistant),
        "reportedTokens": sum(reported_tokens) if reported_tokens else None,
        "reportedCacheReadTokens": sum(cache_reads) if cache_reads else None,
        "piTariffUSD": round(sum(reported_costs), 10) if reported_costs else None,
        "piElapsedMs": max(finishes) - min(user_starts) if user_starts and finishes else None,
        "snapshotShape": snapshot_shape,
    }


def read_snapshot_shape(content):
    if not isinstance(content, str):
        return None
    try:
        payload = json.loads(content)
        inner = payload.get("input", payload)
        snapshot = inner.get("snapshot") or inner.get("storyUnderstanding")
        layers = ("evidence", "events", "observations", "knowledge", "interpretations", "narrative_meanings", "relationships")
        if snapshot and all(isinstance(snapshot.get(layer), list) for layer in layers):
            return {layer: len(snapshot[layer]) for layer in layers}
    except (ValueError, AttributeError):
        pass
    return None


TRACKS = {"facts": "fact", "story-editor": "story", "story-reader": "story-cross"}
TRACK_PHASE = re.compile(r"^(?P<round>.+)-(?P<track>facts|story-editor|story-reader)$")


def delivered_review(state, receipt):
    path = state / "exploration.sqlite"
    if not path.is_file() or not receipt["citations"]:
        return None
    answer = receipt["answer"]
    cited = receipt["citations"]
    run = receipt["run"]
    rounds = {}
    with open_trace(path) as db:
        db.execute("pragma query_only=on")
        for cid, request, status in db.execute(
            "select conversation_id,json_extract(request_id,'$'),status from submissions "
            "where json_extract(request_id,'$') like ? order by id", (run + "/story/final/%",),
        ):
            match = TRACK_PHASE.fullmatch(request.rsplit("/", 1)[-1])
            if not match or status != "done":
                continue
            messages = [
                msg for (record,) in db.execute("select record from entries where conversation_id=? order by id", (cid,))
                for msg in json.loads(record).get("model", [])
            ]
            try:
                data = json.loads(next(msg["content"] for msg in messages if msg["role"] == "user"))
                data = data.get("input", data)
                items = data["items"]
                text = "\n\n".join(item["text"] for item in items)
                labeled = "\n\n".join(
                    {"hypothesis": "如果换一种选择，可以设想：", "interpretation": "一种有依据的读法是，"}
                    .get(item["type"], "") + item["text"] for item in items
                )
                cards = list(dict.fromkeys(cid for item in items for cid in item["cardIds"]))
                if answer not in (text, labeled) or set(cards) != set(cited):
                    continue
                snapshot = data["snapshot"] if "snapshot" in data else data["sources"]
                signature = digest(json.dumps(snapshot, ensure_ascii=False, sort_keys=True))
                msg = next(msg for msg in reversed(messages) if msg["role"] == "assistant")
                raw = "".join(part["text"] for part in msg["content"] if part["type"] == "text")
                raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw.strip(), flags=re.I)
                verdict = json.loads(raw)
                checks = verdict["checks"]
                issues = verdict["issues"]
                aligned = all(type(checks.get(criterion)) is bool for criterion in data["criteria"])
                valid_issues = isinstance(issues, list) and all(
                    type(issue.get("paragraph")) is int and 0 <= issue["paragraph"] < len(items)
                    and issue.get("criterion") in data["criteria"] and bool(issue.get("reason", "").strip())
                    for issue in issues
                )
                if not aligned or not valid_issues:
                    continue
                tracks = rounds.setdefault(match["round"], {})
                tracks[TRACKS[match["track"]]] = {
                    "grade": "pass" if not issues and all(checks[k] for k in data["criteria"]) else "fail",
                    "inputSHA256": signature, "issues": len(issues),
                }
            except (StopIteration, KeyError, TypeError, AttributeError, ValueError):
                # A malformed or repaired wire response cannot be attributed
                # to the exact final answer from this original submission.
                continue
    aligned_rounds = [
        (name, tracks) for name, tracks in rounds.items()
        if tracks.keys() == set(TRACKS.values()) and len({track["inputSHA256"] for track in tracks.values()}) == 1
    ]
    if not aligned_rounds:
        return None
    name, tracks = aligned_rounds[-1]
    return {"round": name, "tracks": tracks}


def historical_grades():
    results = {}
    for suite in SUITES:
        for row in read(archive_root("A", False) / (suite + "-review.json")):
            results[(row["run"], row["answerSHA256"])] = row["grade"] if "grade" in row else row.get("metrics")
    return results


def accepted_reviews(*paths):
    result = {}
    for item in (vote for path in paths for vote in read(path)):
        if item["track"] not in {"fact", "story", "story-cross"} or item["grade"] not in GRADES | {"unreviewed"}:
            raise ValueError("invalid review track or score")
        if not item["reason"].strip() or not item["reviewer"].strip():
            raise ValueError("review requires an identified reviewer and a concrete reason")
        grades = result.setdefault((item["run"], item["answerSHA256"]), {})
        if item["track"] in grades:
            raise ValueError("duplicate review for the same turn and track")
        grades[item["track"]] = {field: item[field] for field in ("grade", "reason", "reviewer")}
    return result


def grade(variant, trial, editorial, recovery=False, magpie=False, receipt_dir=None, trace_dir=None):
    state = trace_dir or state_root(variant, trial, recovery, magpie)
    rows = []
    historical = historical_grades() if variant == "A" and not magpie else {}
    for suite, case, receipt in cases(variant, trial, recovery, magpie, receipt_dir):
        completed = receipt["status"] == "completed" and bool(receipt["answer"].strip())
        answer_hash = digest(receipt["answer"])
        key = receipt["run"], answer_hash
        reviews = dict(editorial.get(key, {}))
        citationless = completed and case["expect"] == "supported" and not receipt["citations"]
        refusal = citationless and receipt["answer"].strip() in {
            "读到这里，已发布的材料还不足以回答这个问题。",
            "读到这里，还没有足够的出处确认这个角色当时知道什么。",
        }
        if refusal and "story" not in reviews:
            reviews["story"] = {
                "grade": "fail", "reason": "回答只有固定的资料不足提示，遗漏了全部有据的必要内容。",
                "reviewer": "local exact-text refusal check",
            }
        hard_gates = score(case, receipt)
        models = receipt.get("pi", {}).get("models")
        if magpie and completed and models != ["volcengine/deepseek-v4.1-flash"]:
            hard_gates.append(["Model Mismatch", "Magpie 已交付回合未记录约定的唯一模型"])
        rows.append({
            "suite": suite, "case": case["id"], "run": receipt["run"], "answerSHA256": answer_hash,
            "answerStatus": receipt.get("answerStatus"),
            "status": receipt["status"], "hardGates": hard_gates, "models": models, "expected": case["expect"],
            "supportedNoCitation": citationless, "confirmedRefusal": refusal,
            "performance": measurements(state, receipt["run"]),
            "runtimeReview": delivered_review(state, receipt) if variant in "DF" else None,
            "review": reviews, "historicalGrade": historical.get(key),
        })
    return rows


def save_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    temp.replace(path)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("variants", nargs="*", choices=list(VARIANTS))
    iteration = cli.add_mutually_exclusive_group()
    iteration.add_argument("--trial", action="store_true", help="Use initial archives and trace databases")
    iteration.add_argument("--recovery", action="store_true", help="Use the intermediate D confirmation batch")
    iteration.add_argument("--magpie", action="store_true", help="Use only the six Magpie variant archives")
    cli.add_argument("--editorial", type=Path, action="append", default=[], help="Repeat for separate vote files. Required fields: run, answerSHA256, track, grade, reason, reviewer")
    cli.add_argument("--output", type=Path, default=HERE / "grades")
    cli.add_argument("--receipt-dir", type=Path, help="Directory containing one variant's three suite archives")
    cli.add_argument("--trace-dir", type=Path, help="Matching Pi and model usage databases")
    args = cli.parse_args()
    if args.receipt_dir or args.trace_dir:
        if len(args.variants) != 1 or not (args.receipt_dir and args.trace_dir) or args.output == HERE / "grades":
            cli.error("A new run needs one variant, --receipt-dir, --trace-dir and a separate --output")
    editorial = accepted_reviews(*args.editorial)
    mode = "magpie" if args.magpie else "trial" if args.trial else "recovery" if args.recovery else ""
    destination = args.output / mode
    for variant in args.variants:
        rows = grade(variant, args.trial, editorial, args.recovery, args.magpie, args.receipt_dir, args.trace_dir)
        save_json(destination / (variant + ".json"), rows)
        provider = provider_attempts(args.trace_dir or state_root(variant, args.trial, args.recovery, args.magpie))
        save_json(destination / "provider" / (variant + ".json"), provider)
        print(variant, len(rows), "receipts", sum(
            any(review["reviewer"] != "local exact-text refusal check" for review in row["review"].values())
            for row in rows
        ), "editorially reviewed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
