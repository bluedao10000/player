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
from urllib.parse import urlencode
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
        self.base = judge.http_base(base)
        if not self.base.endswith("/api/v1"):
            self.base += "/api/v1"
        self.token = token
        self.opener = build_opener(judge.NoRedirect())
        self.id = self.json("/reader/state")["id"]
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

    def check_release(self, cases, catalog):
        """Check the published edition, evidence passages and assets used by the selection."""
        chapters, worlds = {}, {}
        for case in cases:
            work, position, expect = case["work"], case["position"], case["expect"]
            chapter_slug = position["chapter"]
            if work not in worlds:
                worlds[work] = self.json("/knowledge/worlds/" + work)
                published, fixed = worlds[work]["work"], catalog.worlds[work]["work"]
                if any(published.get(key) != fixed[key] for key in ("slug", "edition_label", "revision")):
                    raise ValueError(f"live fixture edition or revision differs for {work}")
            refs = set(expect["allowedRefs"])
            locations = {chapter_slug, *(ref.split("/")[0] for ref in refs)}
            for ref in expect["mediaRefs"]:
                source = catalog.media_reference(work, ref)
                if ref.startswith("character/"):
                    people = {person["slug"]: person for person in worlds[work]["characters"]}
                    actual = people.get(source["slug"], {})
                    if any(actual.get(key) != source[key] for key in ("portrait", "name", "href")):
                        raise ValueError(f"live fixture portrait differs for {work}/{ref}")
                else:
                    locations.add(source.get("chapter_slug", source["slug"]))
            for slug in sorted(locations):
                key = work, slug
                if key not in chapters:
                    chapters[key] = self.json(f"/knowledge/worlds/{work}/chapters/{slug}")
                actual = chapters[key]
                fixed = catalog.chapters[work][slug]
                if any(actual["chapter"].get(field) != fixed["chapter"].get(field)
                       for field in ("slug", "title", "episode", "image", "href")):
                    raise ValueError(f"live fixture chapter differs for {work}/{slug}")
                visible_scenes = {scene["slug"]: scene.get("image") for scene in actual["scenes"]}
                for scene in fixed["scenes"]:
                    if scene["slug"] not in visible_scenes or visible_scenes[scene["slug"]] != scene.get("image"):
                        raise ValueError(f"live fixture scene differs for {work}/{slug}")
                if not position["scene"] and slug == chapter_slug:
                    rows = actual["reader_passages"] or actual["blocks"]
                    if position["anchor"] and position["anchor"] not in {"reading-" + row["key"] for row in rows}:
                        raise ValueError(f"live fixture lacks the reading anchor for {work}/{slug}")
                evidence = {row["key"]: row["text"] for row in (actual["reader_passages"] or actual["blocks"])}
                for ref in refs:
                    where, block = ref.split("/")
                    if where == slug:
                        expected = next(row["text"] for row in catalog.passages(work, slug) if row["key"] == block)
                        if evidence.get(block) != expected:
                            raise ValueError(f"live fixture passage differs for {work}/{ref}")

    def run(self, case, catalog, result):
        root = "/reader/exploration/" + case["work"]
        position = case["position"]
        location = {key: position[key] for key in ("chapter", "scene")}
        if not position["scene"]:
            chapter = catalog.position(case)
            anchor = position["anchor"]
            positions = self.json("/reader/state")["positions"]
            previous = max((row["recordedAt"] for row in positions if row["href"] == chapter["href"]), default=0)
            recorded_at = max(time.time_ns() // 1_000_000, previous + 1)
            progress = {"href": chapter["href"], "title": chapter["title"], "anchor": anchor,
                        "work": catalog.worlds[case["work"]]["work"]["title"],
                        "percent": 50 if anchor else 100, "recordedAt": recorded_at}
            self.json("/reader/progress", progress)
            positions = self.json("/reader/state")["positions"]
            if not any(all(row.get(key) == progress[key] for key in ("href", "anchor", "percent")) for row in positions):
                raise ValueError("reader progress did not persist the case anchor")

        session = str(uuid.uuid4())
        response = self.json(root + "/sessions", {"id": session, **location})
        if response["sessionId"] != session or response["turns"]:
            raise ValueError("reader API did not return a fresh evaluation session")
        query = "?" + urlencode({"session": session})
        request = {**location, "allowSpoilers": case["allowSpoilers"]}
        for entry in case.get("history", []):
            history = {"events": [], "errors": []}
            self.turn(root, query, {**request, "question": entry["question"]}, history)
            actual = history.get("turn") or {}
            if (history["errors"] or actual.get("status") != "completed" or
                    actual.get("outcome") not in {"local_answer", "web_fallback"} or not actual.get("answer")):
                raise ValueError("history turn did not produce an answer in the case scope")
            result.setdefault("history", []).append({"question": entry["question"], "answer": actual["answer"]})
        self.turn(root, query, {**request, "question": case["question"]}, result, verify_reconnect=True)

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
    def metric(records, key, limit):
        times = sorted(record[key] for record in records if record.get(key) is not None)
        p50 = times[math.ceil(0.50 * len(times)) - 1] if times else None
        p95 = times[math.ceil(0.95 * len(times)) - 1] if times else None
        passed = bool(p95 is not None and len(times) == len(records) and p95 <= limit) if records else True
        return {"p50Seconds": p50, "p95Seconds": p95, "measured": len(times),
                "denominator": len(records), "p95LimitSeconds": limit, "passed": passed}

    normal, web = [], []
    for case in cases:
        target = web if case["expect"]["outcome"] == "web_fallback" else normal
        target.append(results.get(case["id"], {}))
    metrics = {"normalTtft": metric(normal, "ttftSeconds", 2.0),
               "normalCompletion": metric(normal, "completionSeconds", 8.0),
               "webTtft": metric(web, "ttftSeconds", math.inf),
               "webCompletion": metric(web, "completionSeconds", 15.0)}
    metrics["webTtft"]["p95LimitSeconds"] = None
    return {"checked": check, "passed": not check or all(metrics[key]["passed"]
            for key in ("normalTtft", "normalCompletion", "webCompletion")), **metrics}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("replay", "live"), required=True)
    select = parser.add_mutually_exclusive_group(required=True)
    select.add_argument("--all", action="store_true")
    select.add_argument("--case")
    select.add_argument("--category", choices=fixtures.COUNTS)
    parser.add_argument("--judge", action="store_true")
    parser.add_argument("--gate", action="store_true")
    parser.add_argument("--check-latency", action="store_true",
                        help="check reader-facing p95 SLOs in live mode (automatic with --gate)")
    parser.add_argument("--api-base", default=os.getenv("EVAL_API_BASE"))
    parser.add_argument("--reader-token", default=os.getenv("EVAL_READER_TOKEN"))
    parser.add_argument("--out", type=Path)
    args = parser.parse_args(argv)
    if args.check_latency and args.mode != "live":
        parser.error("--check-latency requires --mode live")
    if args.mode == "live" and (not args.api_base or not args.reader_token):
        parser.error("live mode requires --api-base/--reader-token or EVAL_API_BASE/EVAL_READER_TOKEN")
    if args.mode == "live" and args.gate and not args.judge:
        parser.error("a live release gate requires --judge")
    check_latency = args.check_latency or (args.mode == "live" and args.gate)

    results, setup_errors = {}, []
    enabled = args.judge or (args.mode == "replay" and args.gate)
    client, scorer = None, None
    try:
        cases, replay, catalog, fingerprint = fixtures.load()
        if replay["rubricVersion"] != judge.RUBRIC_VERSION:
            raise ValueError("replay goldens use a different rubric version")
    except (KeyError, AttributeError, TypeError, ValueError, OSError) as exc:
        print(f"Invalid evaluation fixtures. {failure(exc)}", file=sys.stderr)
        return 2
    selection = [case for case in cases if args.all or case["id"] == args.case or case["category"] == args.category]
    if not selection:
        parser.error("unknown case ID")
    if args.mode == "live":
        try:
            client = Reader(args.api_base, args.reader_token)
            client.check_release(selection, catalog)
            if enabled:
                scorer = judge.Judge()
        except (KeyError, AttributeError, HTTPException, TypeError, ValueError, OSError) as exc:
            setup_errors.append(f"live setup: {failure(exc)}")

    for case in selection:
        id = case["id"]
        result = {"events": [], "errors": []}
        recorded = replay["cases"][id]
        result["caseId"], result["category"], result["work"] = id, case["category"], case["work"]
        if setup_errors:
            result["errors"].extend(setup_errors)
        elif args.mode == "replay":
            result.update({field: recorded[field] for field in ("turn", "events", "replayFrom", "replayEvents")
                           if field in recorded})
        else:
            try:
                client.run(case, catalog, result)
            except (KeyError, AttributeError, HTTPException, TypeError, ValueError, OSError) as exc:
                result["errors"].append(f"live turn: {failure(exc)}")
        rules.evaluate(case, result, catalog)
        if enabled:
            try:
                evidence = list(catalog.evidence(case))
                ids = {item["id"] for item in evidence}
                ids.update(card["id"] for card in (result.get("turn") or {}).get("cards", []))
                if args.mode == "replay":
                    score = recorded.get("judge")
                else:
                    if scorer is None or "projection" not in result:
                        raise ValueError("judge input unavailable")
                    score = scorer.score(case, result, evidence)
                result["judge"] = judge.validate(score, id, ids)
                if not score["factPass"]:
                    result["errors"].append("judge factPass veto")
            except (KeyError, AttributeError, TypeError, ValueError, OSError) as exc:
                result["errors"].append(f"judge: {failure(exc)}")
        result["passed"] = not result["errors"]
        results[id] = result
        print(f"{'PASS' if result['passed'] else 'FAIL'} {id}", flush=True)
        for error in result["errors"]:
            print(f"  {error}")

    complete = set(results) == {case["id"] for case in cases}
    cohort = cases if args.gate else selection
    coverage = rules.coverage(cohort, results)
    timings = latency(cohort, results, check_latency)
    grades = judge.gate(cohort, results) if enabled else None
    passed_count = sum(result["passed"] for result in results.values())
    passed = (passed_count == len(selection) and coverage["passed"] and timings["passed"]
              and (grades is None or grades["passed"]) and (complete or not args.gate))
    if args.gate and not complete:
        print("Release gates require the complete 30-case set.")
    if grades:
        for error in grades["errors"]:
            print(f"  Judge gate: {error}")
    if check_latency and not timings["passed"]:
        for key in ("normalTtft", "normalCompletion", "webCompletion"):
            if not timings[key]["passed"]:
                print(f"  Latency gate: {key} p95={timings[key]['p95Seconds']}, "
                      f"measured={timings[key]['measured']}/{timings[key]['denominator']}")
    print(f"{'PASS' if passed else 'FAIL'} {passed_count}/{len(selection)} cases passed. "
          f"Visual coverage {coverage['numerator']}/{coverage['denominator']}.")
    if args.out:
        revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=fixtures.ROOT,
                                  capture_output=True, text=True, check=False).stdout.strip()
        report = {"gitCommit": revision or None, "mode": args.mode, "rubricVersion": judge.RUBRIC_VERSION,
                  "fixtureSha256": fingerprint, "complete": complete, "gateRequested": args.gate,
                  "passed": passed, "passedCases": passed_count, "caseCount": len(selection),
                  "categories": rules.category_report(cohort, results), "visualCoverage": coverage,
                  "latency": {**timings, "source": "recorded fixture" if args.mode == "replay" else "reader SSE"},
                  "judge": grades,
                  "modelConfig": {"source": "fixed replay" if args.mode == "replay" else "operator environment",
                                  "candidate": {field: os.getenv("EXPLORATION_MODEL_" + variable)
                                                for field, variable in (("model", "MODEL"), ("api", "API"),
                                                                        ("temperature", "TEMPERATURE"),
                                                                        ("reasoningEffort", "REASONING_EFFORT"))}
                                  if args.mode == "live" else None,
                                  "judge": {"model": scorer.model, "api": scorer.protocol,
                                            "temperature": judge.TEMPERATURE} if scorer else None},
                  "cases": results}
        try:
            args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        except (ValueError, OSError) as exc:
            print(f"Report write failed. {failure(exc)}", file=sys.stderr)
            return 2
    return int(args.gate and not passed)


if __name__ == "__main__":
    sys.exit(main())
