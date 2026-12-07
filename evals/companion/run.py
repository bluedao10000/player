#!/usr/bin/env python3
"""Run the Golden Companion Eval against fixed traces or an isolated Go reader API."""

import argparse
from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener
import uuid

import fixtures
import judge
import rules
from stream import TERMINALS, TurnStream, read_frames


TURN_TIMEOUT = 60
HTTP_TIMEOUT = 20
MAX_BODY = 4_000_000


class Reader:
    def __init__(self, base, token):
        self.base = fixtures.local_http(base)
        if not self.base.endswith("/api/v1"):
            self.base += "/api/v1"
        self.token = token
        self.opener = build_opener(judge.NoRedirect())
        self.id = self.json("/reader/state")["id"]
        self.publications = {}
        if not fixtures.string(self.id):
            raise ValueError("reader state returned no account ID")

    def request(self, path, body=None, cursor=None, timeout=HTTP_TIMEOUT):
        headers = {"Accept": "text/event-stream" if cursor is not None else "application/json"}
        if path.startswith("/reader/"):
            headers["Authorization"] = "Bearer " + self.token
        if body is not None:
            headers.update({"X-Reader-ID": self.id, "Content-Type": "application/json"})
        if cursor is not None:
            headers["Last-Event-ID"] = cursor
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        return self.opener.open(Request(self.base + path, data=data, headers=headers), timeout=timeout)

    def json(self, path, body=None):
        with self.request(path, body) as response:
            if response.status == 204:
                return None
            raw = response.read(MAX_BODY + 1)
            if len(raw) > MAX_BODY:
                raise ValueError("reader response too large")
            return fixtures.strict_json(raw)

    def publication(self, case):
        """Resolve asset and citation identity against this run's published edition."""
        slug = case["work"]
        root = "/work/" + slug
        if slug not in self.publications:
            overview = self.json("/knowledge/worlds/" + slug)
            work = overview["work"]
            chapters = overview.get("chapters")
            if chapters is None:
                chapters = [c for line in overview["storylines"] for c in line["chapters"]]
            members = {c["slug"]: c for c in chapters}
            scenes = {s["slug"]: s for s in overview["scenes"]}
            people = {p["slug"]: p for p in overview["characters"]}
            pages = {chapter: self.json(f"/knowledge/worlds/{slug}/chapters/{chapter}") for chapter in members}
            self.publications[slug] = (work, members, scenes, people, pages)
        work, members, scenes, people, pages = self.publications[slug]
        pos = case["position"]
        if case["edition"] not in work["edition_label"] or pos["chapter"] and pos["chapter"] not in members:
            raise ValueError("published release does not match the case edition or location")
        if pos["scene"] and scenes.get(pos["scene"], {}).get("chapter_slug") != pos["chapter"]:
            raise ValueError("scene is unavailable in the fixture chapter")

        local_paths = {root, *(entry["href"] for entries in (members, scenes, people) for entry in entries.values())}
        local_paths.update(root + "/chapter/" + chapter for chapter in members)
        local_paths.update(root + "/scene/" + scene for scene in scenes)

        def link(href):
            url = urlsplit(href)
            return url.scheme == "https" or url.path in local_paths

        def media(item):
            kind = item["kind"]
            if kind == "still":
                chapter, scene = item["chapter"], item.get("scene")
                if chapter not in members or scene and scenes.get(scene, {}).get("chapter_slug") != chapter or not link(item["href"]):
                    return False
                images = {members[chapter].get("image")}
                if scene:
                    images.add(scenes[scene].get("image"))
                images.update(art.get("image") for art in pages[chapter].get("accepted_art") or [])
                return item["image"] in images
            if kind in {"person", "relation", "scene"}:
                source = item.get("sourceHref", "")
                if not source.startswith("/") or not link(source):
                    return False
                if kind == "scene":
                    scene = scenes.get(item.get("scene"))
                    chapter = item.get("chapter")
                    if chapter not in pages or (scene and scene.get("chapter_slug") != chapter):
                        return False
                    passages = pages[chapter].get("reader_passages") or pages[chapter].get("blocks") or []
                    quote = item.get("quote")
                    if not quote or not any(quote in p["text"] and (p["key"] == item.get("block") or
                            "passage-" + item.get("scene", "") in p.get("anchors", ())) for p in passages):
                        return False
                    art = item.get("art")
                    if not art:
                        return True
                    image = art.get("image")
                    return (bool(scene and image == scene.get("image")) or
                            any(image == pick.get("image") and item.get("block") == pick.get("block")
                                for pick in pages[chapter].get("accepted_art") or []))
                cast = [item.get("person")] if kind == "person" else item.get("people", [])
                return (len(cast) == (1 if kind == "person" else 2) and all(p and p["slug"] in people and
                        p["name"] == people[p["slug"]].get("name") and p["href"] == people[p["slug"]].get("href")
                        and p.get("art", {}).get("image") == people[p["slug"]].get("portrait") for p in cast))
            cast = [item.get("person")] if kind == "character_card" else item.get("people", []) if kind == "cast_strip" else []
            return bool(cast) and all(p and p["slug"] in people and
                all(p[k] == people[p["slug"]].get(k) for k in ("portrait", "href", "name")) for p in cast)

        topics = members[pos["chapter"]].get("companion_topics") if pos["chapter"] else work.get("companion_topics")
        return {"link": link, "media": media, "packAvailable": bool(topics),
                "chapterCount": len(members), "edition": work["edition_label"], "revision": work["revision"]}

    def run(self, case, result):
        root = "/reader/exploration/" + case["work"]
        location = case["position"]
        session = str(uuid.uuid4())
        response = self.json(root + "/sessions", {"id": session, **location})
        if response["sessionId"] != session or response["turns"] or response.get("contextKind") != location["contextKind"]:
            raise ValueError("reader API did not return a fresh session at the requested position")
        query = "?" + urlencode({"session": session})
        for question in case.get("history", []):
            history = {"events": [], "errors": []}
            self.turn(root, query, {**location, "question": question}, history)
            actual = history.get("turn") or {}
            if history["errors"] or actual.get("status") != "completed" or not actual.get("answer"):
                raise ValueError("history turn did not complete")
            result.setdefault("history", []).append({"question": question, "answer": actual["answer"]})
        self.turn(root, query, {**location, "allowSpoilers": case.get("allowSpoilers", False),
                               "question": case["question"]}, result, verify_reconnect=True)

    def turn(self, root, query, request, result, verify_reconnect=False):
        turn_id = result["turnId"] = str(uuid.uuid4())
        path = root + "/turns/" + turn_id
        stream = TurnStream(turn_id)
        started = time.monotonic()
        response = self.json(root + query, {"id": turn_id, **request})
        if not any(turn.get("id") == turn_id for turn in response["turns"]):
            raise ValueError("POST response did not contain the submitted turn")
        try:
            for attempt in range(3):
                try:
                    self.capture(path + "/events" + query, stream, result["events"], started)
                except (EOFError, HTTPException, OSError) as exc:
                    if isinstance(exc, HTTPError) or attempt == 2 or time.monotonic() >= started + TURN_TIMEOUT:
                        raise
                if stream.terminal_at is not None:
                    break
                if attempt < 2 and time.monotonic() < started + TURN_TIMEOUT:
                    result.setdefault("reconnectBefore", []).append(len(result["events"]) + 1)
                    stream.reconnect()
                    time.sleep(0.1)
                else:
                    raise TimeoutError("SSE stream did not reach a terminal event")
        except (AttributeError, EOFError, HTTPException, KeyError, ValueError, TypeError, OSError) as exc:
            result["errors"].append(f"live SSE: {failure(exc)}")
        try:
            result["turn"] = self.json(path + query)["turn"]
        except (AttributeError, HTTPException, KeyError, ValueError, TypeError, OSError) as exc:
            result["errors"].append(f"final GET: {failure(exc)}")
        if verify_reconnect and not result["errors"]:
            # Replay the durable suffix on a new connection after measuring the
            # original run, starting at its first checkpoint (or cursor zero).
            resume = TurnStream(turn_id)
            for frame in result["events"]:
                if frame["type"] in TERMINALS:
                    break
                resume.apply(frame)
                if frame["type"] == "checkpoint":
                    break
            resume.reconnect()
            resume.last_at = 0
            result["replayFrom"] = resume.turn["seq"]
            result["replayEvents"] = []
            try:
                self.capture(path + "/events" + query, resume, result["replayEvents"], time.monotonic())
            except (AttributeError, EOFError, HTTPException, KeyError, ValueError, TypeError, OSError) as exc:
                result["errors"].append(f"durable SSE replay: {failure(exc)}")

    def capture(self, path, stream, events, started):
        deadline = started + TURN_TIMEOUT
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("SSE deadline exceeded")
        with self.request(path, cursor=stream.turn["seq"], timeout=min(HTTP_TIMEOUT, remaining)) as response:
            if response.headers.get_content_type() != "text/event-stream":
                raise ValueError("reader returned a non-SSE content type")
            for frame in read_frames(response, started, deadline):
                events.append(frame)
                stream.apply(frame)


def failure(exc):
    if isinstance(exc, HTTPError):
        exc.close()
        return f"HTTP {exc.code}"
    if isinstance(exc, TimeoutError):
        return "timed out before a complete turn"
    if isinstance(exc, EOFError):
        return "stream ended inside an SSE frame"
    if isinstance(exc, (HTTPException, OSError)):
        return "connection or I/O failure"
    if type(exc) is ValueError:
        return str(exc)
    return "invalid or incomplete response"


def latency(cases, results, check):
    def metric(group, key):
        times = sorted(results[c["id"]][key] for c in group if results[c["id"]].get(key) is not None)
        return {"p50Seconds": times[math.ceil(.5*len(times))-1] if times else None,
                "p95Seconds": times[math.ceil(.95*len(times))-1] if times else None,
                "measured": len(times), "denominator": len(group)}

    local = [case for case in cases if case["searches"] == 0]
    web = [case for case in cases if case["searches"]]
    ttft = metric(local, "ttftSeconds")
    completion = metric(local, "completionSeconds")
    slow = [case["id"] for case in local if results[case["id"]].get("ttftSeconds", float("inf")) is None
            or results[case["id"]].get("ttftSeconds", float("inf")) >= 2]
    passed = not local or not slow and completion["measured"] == len(local) and completion["p50Seconds"] <= 8
    return {"checked": check, "passed": not check or passed, "slowLocalCases": slow,
            "localTtft": ttft, "localCompletion": completion, "webTtft": metric(web, "ttftSeconds"),
            "webCompletion": metric(web, "completionSeconds")}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("replay", "live"), required=True)
    select = parser.add_mutually_exclusive_group(required=True)
    select.add_argument("--all", action="store_true")
    select.add_argument("--case")
    select.add_argument("--category")
    parser.add_argument("--judge", action="store_true")
    parser.add_argument("--gate", action="store_true")
    parser.add_argument("--check-latency", action="store_true")
    parser.add_argument("--api-base", default=os.getenv("EVAL_API_BASE"))
    parser.add_argument("--reader-token", default=os.getenv("EVAL_READER_TOKEN"))
    parser.add_argument("--out", type=Path)
    args = parser.parse_args(argv)
    if args.check_latency and args.mode != "live":
        parser.error("--check-latency requires live mode")
    if args.mode == "live" and (not args.api_base or not args.reader_token or args.gate and not args.judge):
        parser.error("live requires a local API and reader token; live gate also requires --judge")
    if args.gate and not args.all:
        parser.error("the gate requires the complete corpus")
    try:
        cases, replay, fingerprint = fixtures.load()
        if replay["rubricVersion"] != judge.RUBRIC_VERSION:
            raise ValueError("replay rubric version mismatch")
        client = Reader(args.api_base, args.reader_token) if args.mode == "live" else None
        scorer = judge.Judge() if client and args.judge else None
    except (ValueError, KeyError, TypeError, OSError, HTTPException) as exc:
        print(f"setup: {failure(exc)}", file=sys.stderr)
        return 2
    selected = [c for c in cases if args.all or args.case == c["id"] or args.category == c["category"]]
    if not selected:
        parser.error("unknown case or category")
    results = {}
    judging = args.judge or args.gate

    def write_report(complete):
        recorded = [c for c in selected if c["id"] in results]
        metrics = latency(recorded, results, client is not None and (args.check_latency or args.gate))
        grades = judge.gate(recorded, results) if judging and recorded else None
        passed = complete and all(r["passed"] for r in results.values()) and metrics["passed"] and (
            not judging or grades["passed"])
        report = {"mode": args.mode, "source": "local reader SSE" if client else replay["origin"],
                  "rubricVersion": judge.RUBRIC_VERSION, "fixtureSha256": fingerprint, "complete": complete,
                  "passed": passed, "caseCount": len(selected), "passedCases": sum(r["passed"] for r in results.values()),
                  "latency": metrics, "judge": grades, "judgeModel": scorer.model if scorer else None, "results": results}
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            temporary = args.out.with_suffix(".tmp")
            temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
            temporary.replace(args.out)
        return report

    for case in selected:
        id = case["id"]
        result = {"caseId": id, "work": case["work"], "category": case["category"], "events": [], "errors": []}
        publication = None
        try:
            if client:
                publication = client.publication(case)
                result["publication"] = {key: val for key, val in publication.items() if not callable(val)}
                if args.gate and not publication["packAvailable"]:
                    result["errors"].append("active companion pack is missing")
                client.run(case, result)
            else:
                result.update({key: value for key, value in replay["cases"][id].items() if key != "judge"})
            rules.evaluate(case, result, publication)
            if judging:
                evidence = [{"id": f"criterion-{i}", "text": fact, "sources": case["sources"]}
                            for i, fact in enumerate(case["keyFacts"], 1)]
                if publication is not None:
                    evidence.append({
                        "id": "published-edition",
                        "text": f'本次读取到的作品发布版本为「{publication["edition"]}」。',
                        "sources": ["/work/" + case["work"]],
                    })
                ids = {item["id"] for item in evidence}
                ids.update(card["id"] for card in result["turn"]["cards"])
                score = scorer.score(case, result, evidence, ids) if scorer else replay["cases"][id]["judge"]
                try:
                    result["judge"] = judge.validate(score, id, ids)
                except ValueError as exc:
                    if not scorer or isinstance(score, dict) and score.get("factPass") is False:
                        raise
                    result["judgeFormatRetry"] = str(exc)
                    score = scorer.score(case, result, evidence, ids, str(exc))
                    result["judge"] = judge.validate(score, id, ids)
                if not score["factPass"]:
                    result["errors"].append("judge factPass veto")
        except (ValueError, KeyError, TypeError, OSError, HTTPException) as exc:
            result["errors"].append(failure(exc))
        result["passed"] = not result["errors"]
        results[id] = result
        print(f'{"PASS" if result["passed"] else "FAIL"} {id} '
              f'TTFT={result.get("ttftSeconds")} done={result.get("completionSeconds")}', flush=True)
        for error in result["errors"]:
            print(f"  {error}", flush=True)
        write_report(False)
    report = write_report(True)
    print(json.dumps({k: report[k] for k in ("passed", "caseCount", "passedCases", "latency", "judge")}, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
