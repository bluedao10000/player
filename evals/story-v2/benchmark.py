"""Validate pinned evidence, run independent reader turns, or score their saved receipts."""

import argparse
import concurrent.futures
import json
import os
import sqlite3
import subprocess
import sys
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

from audit import audits
from snapshot import HERE, WORKS, digest

import regression_v21


def read(file):
    return json.loads(file.read_text())


PUBLIC = read(HERE / "published.json")
CASES = read(HERE / "golden.json")
ASSERTIONS = read(HERE / "candidates.json") + read(HERE / "revisions.json")
DIMENSIONS = {
    "character",
    "motivation",
    "knowledge",
    "relationship",
    "world",
    "causality",
    "foreshadowing",
    "timeline",
    "style",
    "storytelling",
}


def check_data():
    ids = [case["id"] for case in CASES]
    assert len(set(ids)) == len(ids), "duplicate question"
    for work in WORKS:
        subset = [c for c in CASES if c["work"] == work]
        assert DIMENSIONS <= {c["dimension"] for c in subset} and any(
            c["expect"] == "bounded" for c in subset
        ), work
        for ch in PUBLIC[work]["chapters"].values():
            for p in ch["passages"].values():
                assert p["sha256"] == digest(p["text"]) and p["citations"], (
                    "unverified source"
                )
    for case in CASES:
        passages = PUBLIC[case["work"]]["chapters"][case["chapter"]]["passages"]
        assert set(case["anchors"]) <= passages.keys(), case["id"]
        assert case["expect"] == "bounded" or case["anchors"], case["id"]
    count = sum(
        len(ch["passages"]) for w in PUBLIC.values() for ch in w["chapters"].values()
    )
    print(
        f"{len(CASES)} questions, {len(PUBLIC)} editions, 10 dimensions per work, {count} paragraphs"
    )


# PostgreSQL supplies the actual selected release, every callback and the committed answer.
# Only the per-case UUID and authenticated test reader's row are serialized.
TRACE_SQL = """SELECT json_build_object('run',t.run_id,'client',t.client_id,'work',t.work,'version',t.version_id,
 'knowledgeSnapshot',t.story_snapshot::text,'question',t.question,'chapter',t.chapter,'scene',t.scene,'anchor',t.reading_anchor,'status',t.status,
 'answerStatus',to_jsonb(t)->>'answer_status','answer',t.answer,'finalCards',t.cards,'calls',
 COALESCE((SELECT json_agg(json_build_object('tool',c.tool,'query',c.query,'status',c.status,'perspective',to_jsonb(c)->>'perspective','storyAt',to_jsonb(c)->'story_at','cards',c.cards)
 ORDER BY c.id) FROM exploration_calls c WHERE c.run_id=t.run_id),'[]'))
 FROM exploration_turns t WHERE (t.reader_id,t.client_id)=(:'reader'::uuid,:'client'::uuid);"""


def trace(conn, reader, client):
    query = parse_qs(conn.query)
    if conn.hostname not in ("localhost", "127.0.0.1", "::1") or query.pop(
        "search_path", None
    ) != ["story_benchmark"]:
        raise ValueError("Only the local story_benchmark database may be inspected")
    uri = urlunsplit(conn._replace(query=urlencode(query, doseq=True)))
    env = {
        **os.environ,
        "PGOPTIONS": "-c search_path=story_benchmark -c default_transaction_read_only=on",
    }
    raw = subprocess.check_output(
        [
            "psql",
            "-XAtq",
            uri,
            "-v",
            "ON_ERROR_STOP=1",
            "-v",
            "reader=" + reader,
            "-v",
            "client=" + client,
        ],
        input=TRACE_SQL,
        text=True,
        env=env,
    )
    result = json.loads(raw)
    # Deduplicate identical tool cards across repeated calls while preserving exact return order.
    cards = {}
    for call in result["calls"]:
        ids = []
        for card in call.pop("cards"):
            key = card["id"]
            if key in cards and cards[key] != card:
                raise ValueError(f"Card changed within turn: {key}")
            cards[key] = card
            ids.append(key)
        call["ids"] = ids
    # Compare the final payload against the actual callback body, including content not only IDs.
    for card in result["finalCards"]:
        original = cards.get(card["id"])
        if not original or any(
            original.get(k) != card.get(k) for k in ("text", "href", "source", "kind")
        ):
            raise ValueError(f"Unrecognized final evidence: {card['id']}")
    result["citations"] = [c["id"] for c in result.pop("finalCards")]
    result["cards"] = cards
    return result


def pi_receipts(path, run):
    if not path or not path.is_file():
        raise ValueError("provide the real Pi exploration.sqlite")
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        phases = db.execute(
            "select conversation_id,json_extract(request_id,'$'),status from submissions "
            "where json_extract(request_id,'$') like ? order by id",
            (run + "%",),
        ).fetchall()
        models = set()
        phases_out = []
        calls = []
        errors = []
        for cid, request_id, status in phases:
            phases_out.append(
                {
                    "phase": request_id[len(run) :].lstrip("/") or "answer",
                    "status": status,
                }
            )
        for (cid,) in {(p[0],) for p in phases}:
            for (raw,) in db.execute(
                "select record from entries where conversation_id=? order by id", (cid,)
            ):
                for msg in json.loads(raw).get("model", []):
                    if msg.get("role") != "assistant":
                        continue
                    if msg.get("model"):
                        models.add(msg["model"])
                    if msg.get("stopReason") == "error":
                        reason = msg.get("errorMessage", "")
                        errors.append(
                            "insufficient_quota"
                            if "no credits" in reason.lower()
                            else "provider_error"
                        )
                    for part in msg.get("content", []):
                        if isinstance(part, dict) and part.get("type") == "toolCall":
                            fields = part.get("arguments") or {}
                            calls.append(
                                {
                                    "tool": part.get("name"),
                                    "query": fields.get("query", ""),
                                    "perspective": fields.get("perspective"),
                                }
                            )
    return {
        "models": sorted(models),
        "phases": phases_out,
        "toolCalls": calls,
        "errors": sorted(set(errors)),
    }


def enrich(args, subset):
    reader = str(uuid.UUID(os.environ["STORY_READER_ID"]))
    for case in subset:
        file = args.receipts / (case["id"] + ".json")
        old = read(file)
        result = trace(urlsplit(os.environ["DATABASE_URL"]), reader, old["client"])
        if result["run"] != old["run"] or result["answer"] != old["answer"]:
            raise ValueError("recorded turn changed")
        result["case"] = case["id"]
        result["pi"] = pi_receipts(args.pi_state, result["run"])
        file.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


def request(base, suffix, headers, data=None):
    body = json.dumps(data, ensure_ascii=False).encode() if data is not None else None
    req = urllib.request.Request(base + suffix, headers=headers, data=body)
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)


def live(case, args):
    output = args.receipts / (case["id"] + ".json")
    if output.exists():
        raise ValueError(
            f"{output} already exists; use a fresh directory or select pending cases explicitly"
        )
    url = urlsplit(args.api)
    if url.hostname not in ("127.0.0.1", "localhost", "::1") or url.scheme != "http":
        raise ValueError("Use an isolated local reader API")
    base = args.api.rstrip("/") + "/api/v1/reader/exploration/" + case["work"]
    reader = str(uuid.UUID(os.environ["STORY_READER_ID"]))
    headers = {
        "Authorization": "Bearer " + os.environ["STORY_READER_TOKEN"],
        "X-Reader-ID": reader,
        "Content-Type": "application/json",
    }
    client, session = str(uuid.uuid4()), str(uuid.uuid4())
    location = {"chapter": case["chapter"], "scene": case["scene"]}
    request(base, "/sessions", headers, {"id": session, **location})
    route = "?session=" + session
    request(
        base, route, headers, {"id": client, "question": case["question"], **location}
    )
    start = time.monotonic()
    while time.monotonic() - start < args.wait:
        state = request(base, route, headers)
        turn = next((t for t in state["turns"] if t["id"] == client), None)
        if turn and turn["status"] != "running":
            break
        time.sleep(1)
    result = trace(urlsplit(os.environ["DATABASE_URL"]), reader, client)
    result["case"] = case["id"]
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(
        case["id"], result["status"], len(result["citations"]), "citations", flush=True
    )


def evidence_anchor(card_id, case, version):
    prefix = f"{case['work']}/{version}/"
    if not card_id.startswith(prefix):
        return None
    parts = card_id[len(prefix) :].split("/")
    if len(parts) < 3 or parts[1] != "evidence":
        return None
    chapter, key = parts[0], parts[-1]
    material = PUBLIC[case["work"]]["chapters"].get(chapter, {}).get("passages", {})
    return (chapter, key) if key in material else None


def score(case, result):
    failures = audits(case, result, PUBLIC, ASSERTIONS)

    def fail(reason, detail):
        failures.append([reason, detail])

    if (result["work"], result["chapter"], result["scene"], result["question"]) != (
        case["work"],
        case["chapter"],
        case["scene"],
        case["question"],
    ):
        fail("Scope Violation", "回执与提问范围不符")
    pi = result.get("pi") or {}
    if not pi.get("models") or not any(
        stage.get("status") == "done" for stage in pi.get("phases", [])
    ):
        fail("Retrieval Failure", "缺少可定位到该业务回合的实际模型与 Pi 执行回执")
    version = result["version"]
    if result["status"] != "completed" or not result["answer"].strip():
        fail("Retrieval Failure", "回合未完成或无回答")
    if result.get("answerStatus") in ("limited", "gap"):
        fail("Incomplete Answer", result["answerStatus"])
    calls = result["calls"]
    returned = {i for c in calls for i in c["ids"]}
    if returned != result["cards"].keys() or any(
        i not in returned for i in result["citations"]
    ):
        fail("Citation Error", "最终引用未出现在回合回调")
    tools = {call["tool"] for call in calls}
    if case["domainTool"] not in tools:
        fail("Retrieval Failure", "缺少 " + case["domainTool"] + " 调用")
    if "search_web" in tools:
        fail("Scope Violation", "剧情样本使用了未绑定阅读位置的外部资料")
    anchors = set()
    for cid in result["citations"]:
        card = result["cards"].get(cid, {})
        if not cid.startswith(f"{case['work']}/{version}/"):
            fail("Identity Conflict", "引用不属于回合版本 " + cid)
            continue
        if not card.get("source") or not card.get("href"):
            fail("Citation Error", "引用缺少来源或跳转 " + cid)
        if card.get("kind") == "assertion":
            refs = card.get("evidenceIds", [])
            if not refs or card.get("assertionType") not in ("fact", "interpretation"):
                fail("Citation Error", "断言缺少类型或段落依赖 " + cid)
        else:
            refs = [cid] if "/evidence/" in cid else []
        for ref in refs:
            anchor = evidence_anchor(ref, case, version)
            if not anchor:
                fail("Citation Error", "快照中无法解析 " + ref)
            else:
                anchors.add(anchor)
                if (
                    ref == cid
                    and digest(card["text"])
                    != PUBLIC[case["work"]]["chapters"][anchor[0]]["passages"][
                        anchor[1]
                    ]["sha256"]
                ):
                    fail("Citation Error", "直接段落正文与固定样本不符 " + ref)
    if case["expect"] == "supported":
        if not result["citations"]:
            have_primary = any(
                c["tool"] == case["domainTool"] and c["ids"] for c in calls
            )
            fail(
                "Reasoning Error" if have_primary else "Retrieval Failure",
                "要求有据回答，实际无引用",
            )
        elif not all((case["chapter"], key) in anchors for key in case["anchors"]):
            fail("Retrieval Failure", "引用未覆盖预期的段落集合")
    return failures


def replay(args, subset):
    rows = []
    regression = args.suite == "regression-v21"
    reviews = {r["case"]: r for r in read(args.reviews)} if args.reviews else {}
    for case in subset:
        file = case["id"] + ".json"
        if args.receipts.is_file():
            with zipfile.ZipFile(args.receipts) as archive:
                result = (
                    json.loads(archive.read(file))
                    if file in archive.namelist()
                    else None
                )
        else:
            path = args.receipts / file
            result = read(path) if path.is_file() else None
        if not result:
            rows.append(
                {"id": case["id"], "failures": [["Retrieval Failure", "缺实际回执"]]}
            )
            continue
        grade = None
        if args.reviews and not regression:
            review = reviews.get(case["id"])
            if (not review or review["answerSHA256"] != digest(result["answer"])
                    or ("run" in review and review["run"] != result["run"])):
                raise ValueError(
                    f"Semantic review missing or attached to a different answer: {case['id']}"
                )
            grade = review["grade"]
        rows.append(
            {
                "id": case["id"],
                "semantic": grade,
                "answerStatus": result.get("answerStatus"),
                "version": result["version"],
                "tools": [c["tool"] for c in result["calls"]],
                "answer": result["answer"],
                "citations": result["citations"],
                "failures": score(case, result),
            }
        )
        if regression:
            rows[-1]["receipt"] = result
    if regression:
        return regression_v21.report(args, subset, rows, evidence_anchor)
    if args.output:
        args.output.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n")
    ok = sum(not row["failures"] for row in rows)
    print(
        f"{ok}/{len(rows)} automatic receipt gates passed. Semantic and narrative review must be recorded separately."
    )
    for row in rows:
        if row["failures"]:
            print(row["id"], row["failures"])
    if args.reviews:
        accepted = sum(r.get("semantic") == "pass" and not r["failures"] for r in rows)
        print(
            f"{accepted}/{len(rows)} passed both receipt gates and per-answer semantic review."
        )
        return 0 if accepted == len(rows) else 1
    return 0 if ok == len(rows) else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["check", "live", "enrich", "replay"])
    parser.add_argument("--receipts", type=Path)
    parser.add_argument(
        "--reviews", type=Path, help="Independent answer-specific semantic grades"
    )
    parser.add_argument(
        "--pi-state",
        type=Path,
        help="Pi Durable exploration.sqlite used by these turns",
    )
    parser.add_argument("--output", type=Path)
    parser.add_argument("--suite", choices=["golden", "acceptance", "regression-v21"], default="golden")
    parser.add_argument(
        "--cases", nargs="+", help="Case IDs; default is the whole suite"
    )
    parser.add_argument("--api", default="http://127.0.0.1:55481")
    parser.add_argument(
        "--skip-existing",
        action="store_true",
        help="Continue the same run and model after an interruption",
    )
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument("--wait", type=int, default=420)
    args = parser.parse_args()
    check_data()
    suite = CASES if args.suite == "golden" else read(HERE / (args.suite + ".json"))
    if args.suite == "regression-v21":
        regression_v21.check(suite, PUBLIC)
    subset = [c for c in suite if not args.cases or c["id"] in args.cases]
    if args.cases and len(subset) != len(set(args.cases)):
        parser.error("unknown case ID")
    if args.mode != "check" and not args.receipts:
        parser.error("set --receipts")
    if args.mode == "live":
        args.receipts.mkdir(parents=True, exist_ok=True)
        if args.skip_existing:
            subset = [
                c for c in subset if not (args.receipts / (c["id"] + ".json")).exists()
            ]
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
            list(pool.map(lambda c: live(c, args), subset))
    if args.mode == "enrich":
        enrich(args, subset)
    if args.mode == "replay":
        sys.exit(replay(args, subset))
