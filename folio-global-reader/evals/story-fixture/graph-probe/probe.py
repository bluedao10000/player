"""Capture one pre-registered, three-question run in the isolated graph study."""

import argparse
import concurrent.futures
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "story-v2"))
from benchmark import PUBLIC, enrich, live, read, request

QUESTIONS = HERE / "questions.json"
FROZEN = "c5f14570f83a36eadb7bb49cc4b8800a003becd176fb147db59ef2c0c77bb3ca"
EDGE_SQL = """
WITH heads AS (
  SELECT DISTINCT ON (version_id,stable_key) id,version_id,stable_key FROM story_assertions
  WHERE published_xid IS NOT NULL AND pg_visible_in_snapshot(published_xid,:'snap'::pg_snapshot)
  ORDER BY version_id,stable_key,id DESC
)
SELECT json_build_object('session',(SELECT session_id FROM exploration_turns WHERE run_id=:'run'::uuid AND reader_id=:'reader'::uuid),'visibleHeads',(SELECT count(*) FROM heads),
 'edges',COALESCE((SELECT json_agg(json_build_object(
  'kind',edge.kind,'source',s.payload,'target',t.payload,'evidenceOrdinal',edge.evidence_ordinal)
  ORDER BY s.id,edge.ordinal)
 FROM story_assertion_links edge JOIN heads sh ON sh.id=edge.assertion_id
 JOIN heads th ON th.id=edge.target_id
 JOIN story_revision_details s ON s.id=sh.id JOIN story_revision_details t ON t.id=th.id
 WHERE sh.version_id=:'version'::bigint),'[]'::json));
"""


def add_graph(case, args):
    path = args.receipts / (case["id"] + ".json")
    receipt = read(path)
    psql_uri = "postgresql://folio_story@127.0.0.1:55483/story_replay?sslmode=disable"
    raw = subprocess.check_output(
        [
            "psql",
            "-XAtq",
            psql_uri,
            "-v",
            "ON_ERROR_STOP=1",
            "-v",
            "run=" + receipt["run"],
            "-v",
            "reader=" + os.environ["STORY_READER_ID"],
            "-v",
            "snap=" + receipt["knowledgeSnapshot"],
            "-v",
            "version=" + str(receipt["version"]),
        ],
        input=EDGE_SQL,
        text=True,
        env={
            **os.environ,
            "PGOPTIONS": "-c search_path=story_benchmark -c default_transaction_read_only=on",
        },
    )
    graph = json.loads(raw)
    session = graph.pop("session")
    state = request(
        args.api,
        "/api/v1/reader/exploration/" + case["work"] + "?session=" + session,
        {"Authorization": "Bearer " + os.environ["STORY_READER_TOKEN"]},
    )
    turn = next(t for t in state["turns"] if t["id"] == receipt["client"])
    if (
        turn["answer"] != receipt["answer"]
        or [c["id"] for c in turn["cards"]] != receipt["citations"]
    ):
        raise ValueError(
            "Reader-facing answer or citations do not match committed turn"
        )
    receipt["readerResponse"] = {
        k: turn[k] for k in ("id", "status", "answer", "cards")
    }
    for edge in graph["edges"]:
        if not edge["kind"] or not edge["source"]["id"] or not edge["target"]["id"]:
            raise ValueError("Edge has no identity")
        for endpoint in ("source", "target"):
            assertion = edge[endpoint]
            passages = []
            for ref in assertion["evidence"]:
                k = ref["key"].split("/")[-1]
                p = PUBLIC[case["work"]]["chapters"][ref["chapter"]]["passages"][k]
                source = " / ".join(
                    c["url"] + " · " + c["locator"] for c in p["citations"]
                )
                if ref["key"].startswith("evidence/block/"):
                    source += " · " + ref["chapter"] + "/" + k
                digest = hashlib.sha256(
                    (p["text"] + "\0" + source).encode()
                ).hexdigest()
                if digest != ref["digest"]:
                    raise ValueError("Endpoint evidence digest mismatch")
                passages.append(
                    {
                        "chapter": ref["chapter"],
                        "key": ref["key"],
                        "text": p["text"],
                        "digest": digest,
                        "source": source,
                        "sources": p["citations"],
                    }
                )
            assertion["passages"] = passages
    receipt["publishedGraphAtTurnSnapshot"] = graph
    path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n")


def replay(parent):
    seen = set()
    for case in read(QUESTIONS):
        for stage, count, heads in (("before", 0, 28), ("after", 1, 34)):
            receipt = read(parent / stage / (case["id"] + ".json"))
            if receipt["run"] in seen:
                raise ValueError("Reused run")
            seen.add(receipt["run"])
            assert all(
                receipt[k] == case[k] for k in ("question", "work", "chapter", "scene")
            )
            assert receipt["status"] == "completed" and receipt["knowledgeSnapshot"]
            assert receipt["pi"]["models"] == ["volcengine/kimi-k3.1-pro"] and any(
                p["status"] == "done" for p in receipt["pi"]["phases"]
            )
            view = receipt["readerResponse"]
            assert (
                view["id"] == receipt["client"] and view["answer"] == receipt["answer"]
            )
            assert [c["id"] for c in view["cards"]] == receipt["citations"]
            returned = {cid for call in receipt["calls"] for cid in call["ids"]}
            assert (
                returned == receipt["cards"].keys()
                and set(receipt["citations"]) <= returned
            )
            graph = receipt["publishedGraphAtTurnSnapshot"]
            assert graph["visibleHeads"] == heads and len(graph["edges"]) == count
            valid = {}
            prefix = f"{case['work']}/{receipt['version']}/"
            for edge in graph["edges"]:
                source, target = edge["source"], edge["target"]
                assert source["work"] == target["work"] == case["work"]
                assert source["version"] == target["version"] == receipt["version"]
                proof = source["evidence"][edge["evidenceOrdinal"]]
                assert any(
                    (e["kind"], e["id"], e["evidence"])
                    == (edge["kind"], target["id"], proof)
                    for e in source["links"]
                )
                valid[prefix + "assertion/" + str(source["id"])] = (
                    edge["kind"],
                    prefix + "assertion/" + str(target["id"]),
                    prefix + proof["chapter"] + "/" + proof["key"],
                )
                for a in (source, target):
                    for ref, para in zip(a["evidence"], a["passages"]):
                        expected = PUBLIC[case["work"]]["chapters"][ref["chapter"]][
                            "passages"
                        ][ref["key"].split("/")[-1]]
                        assert (ref["chapter"], ref["key"]) == (
                            para["chapter"],
                            para["key"],
                        )
                        assert (
                            para["text"] == expected["text"]
                            and para["sources"] == expected["citations"]
                        )
                        assert (
                            hashlib.sha256(
                                (para["text"] + "\0" + para["source"]).encode()
                            ).hexdigest()
                            == ref["digest"]
                            == para["digest"]
                        )
                    assert len(a["passages"]) == len(a["evidence"])
            observed = set()
            for cid, card in receipt["cards"].items():
                for link in card.get("links", []):
                    assert valid[cid] == (
                        link["kind"],
                        link["targetId"],
                        link["evidenceId"],
                    )
                    assert link["evidenceId"] in card["evidenceIds"]
                    observed.add(cid)
            print(
                case["id"],
                stage,
                "database edges",
                count,
                "returned",
                len(observed),
                "cited",
                len(observed & set(receipt["citations"])),
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["before", "after", "replay"])
    parser.add_argument("--pi-state", type=Path)
    parser.add_argument(
        "--output", type=Path, help="Fresh parent directory for before/after captures"
    )
    args = parser.parse_args()
    args.api = "http://127.0.0.1:55485"
    args.wait = 240
    args.receipts = (args.output or HERE) / args.stage
    if hashlib.sha256(QUESTIONS.read_bytes()).hexdigest() != FROZEN:
        raise SystemExit("Question set changed")
    if args.stage == "replay":
        replay(args.output or HERE)
        return
    if not args.pi_state:
        parser.error("--pi-state is required for a live run")
    url = urlsplit(os.environ["DATABASE_URL"])
    if (url.hostname, url.port, url.path, url.query) != (
        "127.0.0.1",
        55483,
        "/story_replay",
        "sslmode=disable&search_path=story_benchmark",
    ):
        raise SystemExit("Only the isolated graph study database is allowed")
    args.receipts.mkdir(parents=True, exist_ok=False)
    cases = read(QUESTIONS)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda c: live(c, args), cases))
    enrich(args, cases)
    for case in cases:
        add_graph(case, args)


if __name__ == "__main__":
    main()
