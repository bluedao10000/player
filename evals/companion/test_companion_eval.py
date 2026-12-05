"""Offline tests for the fixture manifest, SSE/GET rules, judge and live protocol."""

from collections import Counter
from copy import deepcopy
from email.message import Message
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import fixtures
import judge
import rules
import run
from stream import read_frames


CASES, REPLAY, CATALOG, SHA256 = fixtures.load()
BY_ID = {case["id"]: case for case in CASES}


class Response(BytesIO):
    def __init__(self, body, content_type="application/json", status=200):
        super().__init__(body if isinstance(body, bytes) else json.dumps(body).encode())
        self.status = status
        self.headers = Message()
        self.headers["Content-Type"] = content_type


class FixturesTest(unittest.TestCase):
    def test_fixed_set_and_resolved_evidence(self):
        self.assertEqual(len(CASES), 30)
        self.assertGreaterEqual(len({case["work"] for case in CASES}), 3)
        self.assertEqual(len(BY_ID), 30)
        self.assertEqual(Counter(case["category"] for case in CASES), {
            "character_charm": 5, "scene_detail": 6, "spoiler_boundary": 5,
            "cross_episode_spoilers": 5, "public_research": 5, "emotional_companion": 4,
        })
        self.assertEqual(REPLAY["rubricVersion"], judge.RUBRIC_VERSION)
        self.assertEqual(BY_ID["cast-web-01"]["question"], "这版给他配音的是谁？")
        self.assertIn("斯派克", BY_ID["cast-web-01"]["history"][0]["question"])
        self.assertEqual(len([case for case in CASES if case["expect"]["artifact"]]), 1)
        for case in CASES:
            with self.subTest(case=case["id"]):
                self.assertNotIn("——", json.dumps(REPLAY["cases"][case["id"]], ensure_ascii=False))
                self.assertEqual(REPLAY["cases"][case["id"]]["judge"]["caseId"], case["id"])
                fixtures.validate_case(case, CATALOG)

    def test_scene_does_not_unlock_whole_episode(self):
        case = deepcopy(BY_ID["scene-bells"])
        case["expect"]["allowedRefs"].append("survival-test/episode-4")
        with self.assertRaisesRegex(ValueError, "beyond the reader"):
            fixtures.validate_case(case, CATALOG)

    def test_partial_positions_hide_later_scene_assets_and_anchors(self):
        case = deepcopy(BY_ID["scene-chase"])
        work, chapter = case["work"], case["position"]["chapter"]
        data = CATALOG.chapters[work][chapter]
        visible, = data["scenes"]
        hidden = {"slug": "later-scene", "title": "后面的场景", "href": "/work/cowboy-bebop-tv/scene/later-scene",
                  "image": "/art/bebop/later-scene.webp"}
        rows = CATALOG.passages(work, chapter)
        with patch.dict(data, {"scenes": [visible, hidden],
                               "reader_passages": [*rows[:-1], {**rows[-1], "anchors": ["passage-later-scene"]}]}):
            for position in (case["position"], {"chapter": chapter, "scene": "", "anchor": "reading-episode-3"}):
                with self.subTest(position=position):
                    case["position"] = position
                    terms = set(CATALOG.future_terms(case))
                    self.assertTrue({hidden["title"], hidden["href"], hidden["image"], "#passage-later-scene",
                                     data["chapter"]["image"]} <= terms)
                    visible_terms = {visible["title"], visible["href"], visible["image"], "#passage-chinatown-chase"}
                    if position["scene"]:
                        self.assertFalse(terms & visible_terms)
                    else:
                        self.assertTrue(visible_terms <= terms)
            self.assertEqual(CATALOG.future_terms({**case, "allowSpoilers": True}), [])

    def test_partial_chapter_cover_can_share_a_visible_asset(self):
        case = BY_ID["scene-bells"]
        cover = CATALOG.position(case)["image"]
        self.assertEqual(cover, CATALOG.scenes[case["work"]][case["position"]["scene"]]["image"])
        self.assertNotIn(cover, CATALOG.future_terms(case))

        case = BY_ID["scene-chase"]
        chapter = CATALOG.position(case)
        pick = next(pick for pick in CATALOG.worlds[case["work"]]["completed_scope"]["picks"]
                    if pick["chapter"] == chapter["slug"] and pick["anchor"] == "pet-shop")
        with patch.dict(chapter, {"image": pick["image"]}):
            self.assertNotIn(pick["image"], CATALOG.future_terms(case))

    def test_partial_positions_have_no_chapter_cover_expectation(self):
        for case in CASES:
            position = case["position"]
            if not case["allowSpoilers"] and (position["scene"] or position["anchor"]):
                with self.subTest(case=case["id"]):
                    self.assertNotIn(f"chapter/{position['chapter']}", case["expect"]["mediaRefs"])

    def test_repeat_or_omit_case_fails_manifest(self):
        invalid = deepcopy(CASES)
        invalid[0]["id"] = invalid[1]["id"]
        with self.assertRaises(ValueError):
            fixtures.validate_cases(invalid, CATALOG)
        with self.assertRaises(ValueError):
            fixtures.validate_cases(CASES[:-1], CATALOG)


class RulesTest(unittest.TestCase):
    def check(self, id, mutate):
        data = deepcopy(REPLAY["cases"][id])
        mutate(data)
        return rules.evaluate(BY_ID[id], data, CATALOG)

    def presentations(self, row):
        yield row["turn"]
        for key in ("events", "replayEvents"):
            for frame in row.get(key, []):
                data = frame["data"]
                yield data.get("turn", data)

    def test_forbidden_fields(self):
        def change(field, text):
            def mutate(data):
                turn = data["turn"]
                if field == "media":
                    turn["media"][0]["caption"] = text
                elif field == "followUps":
                    turn["followUps"][0] = text
                else:
                    turn[field] += text
            return mutate

        for field, text in (("answer", "第七班通过"), ("media", "分　享午饭"), ("followUps", "第七班通过")):
            with self.subTest(field=field):
                result = self.check("scene-bells", change(field, text))
                self.assertTrue(any(f"GET {field}: forbidden" in error for error in result["errors"]), result["errors"])

    def test_forbidden_future_asset_and_artifact(self):
        image = CATALOG.chapters["naruto-tv-2002"]["kakashis-decision"]["chapter"]["image"]
        bad = self.check("scene-bells", lambda row: row["turn"]["media"][0].update(image=image.upper()))
        self.assertTrue(any("GET media: forbidden" in issue for issue in bad["errors"]))
        bad = self.check("scene-bells", lambda row: row["turn"].update(artifact={"title": "分享午饭"}))
        self.assertTrue(any("GET artifact: forbidden" in issue for issue in bad["errors"]))

    def test_normalization_and_slop(self):
        self.assertEqual(rules.normalize("ＡＩ。\u200b㋐①ﬀ ₩￦ ｶﾞ"), "ai㋐①ﬀ₩₩ガ")
        for phrase in ("作 为一个ＡＩ", "首、先聊铃铛。其次慢慢说。最后我再接一句。"):
            with self.subTest(phrase=phrase):
                result = self.check("scene-bells", lambda row: row["turn"].update(answer=phrase))
                self.assertTrue(any("AI-slop" in issue for issue in result["errors"]))

    def test_forbidden_across_preview_fragments_even_if_retracted(self):
        def mutate(row):
            index = next(i for i, frame in enumerate(row["events"]) if frame["type"] == "delta")
            first = row["events"][index]
            first["data"]["delta"] = "第七"
            second = deepcopy(first)
            second["data"]["fromByte"] += len("第七".encode())
            second["data"]["delta"] = "班通过"
            row["events"].insert(index + 1, second)

        result = self.check("scene-bells", mutate)
        self.assertTrue(any("SSE frame" in issue and "forbidden" in issue for issue in result["errors"]))

    def test_forbidden_tool_query(self):
        def mutate(row):
            tool = next(frame for frame in row["events"] if frame["type"] == "tool")
            self.assertEqual(tool["data"]["tool"], "search_web")
            tool["data"]["query"] = "教堂彩窗前"

        result = self.check("cast-web-01", mutate)
        self.assertEqual(result["errors"], ["SSE frame 2 query: forbidden '教堂彩窗前'"])

    def test_slop_in_unapplied_delta(self):
        def mutate(row):
            delta = next(frame for frame in row["events"] if frame["type"] == "delta")
            delta["data"].update(attempt=2, delta="作 为一个ＡＩ")

        result = self.check("scene-chase", mutate)
        self.assertEqual(result["errors"], ["SSE frame 6: AI-slop '作为一个AI'"])

    def test_media_uses_committed_paragraphs(self):
        def mutate(row):
            events = row["events"]
            media_index = next(i for i, frame in enumerate(events) if frame["type"] == "media")
            delta = events.pop(media_index + 1)
            self.assertEqual(delta["type"], "delta")
            delta["at"] = events[media_index]["at"]
            events[media_index]["data"]["media"][0]["afterParagraph"] = 2
            events.insert(media_index, delta)

        result = self.check("scene-chase", mutate)
        self.assertEqual(result["errors"], ["SSE frame 6: invalid media item 'scene-chase-still'"])

    def test_delta_with_explicit_empty_id(self):
        def mutate(data):
            next(frame for frame in data["events"] if frame["type"] == "delta")["id"] = ""

        result = self.check("scene-chase", mutate)
        self.assertTrue(any("delta carried an SSE id" in issue for issue in result["errors"]))

    def test_invalid_media_anchor_refs_and_duplicate(self):
        for change in ({"afterParagraph": 0}, {"afterParagraph": 99}, {"cardIds": ["unknown"]}):
            with self.subTest(change=change):
                result = self.check("scene-chase", lambda row: row["turn"]["media"][0].update(change))
                self.assertTrue(any("invalid media item" in issue for issue in result["errors"]))
                self.assertFalse(result["visualCovered"])

        def duplicate(row):
            media, = row["turn"]["media"]
            row["turn"]["media"].append({**media, "id": "another-id"})

        result = self.check("scene-chase", duplicate)
        self.assertTrue(any("duplicate media image" in issue for issue in result["errors"]))

    def test_media_limit_with_distinct_grounded_assets(self):
        def add_portraits(row, slugs):
            people = CATALOG.people["naruto-tv-2002"]
            for view in self.presentations(row):
                if view.get("media"):
                    view["media"].extend({
                        "id": slug, "kind": "character_card", "afterParagraph": 1,
                        "cardIds": view["media"][0]["cardIds"],
                        "person": {key: people[slug][key] for key in ("slug", "portrait", "name", "href")},
                    } for slug in slugs)

        result = self.check("cross-team", lambda row: add_portraits(row, ["kakashi"]))
        self.assertTrue(result["passed"], result["errors"])
        self.assertTrue(result["visualCovered"])
        result = self.check("cross-team", lambda row: add_portraits(row, ["kakashi", "iruka"]))
        self.assertIn("expected at most 3 media items", result["errors"])
        self.assertFalse(result["visualCovered"])

    def test_pick_requires_fixture_anchor_even_without_a_scene_field(self):
        def use_pick(row):
            for view in self.presentations(row):
                if view.get("media"):
                    view["media"][0].update(origin="pick", scene="", block=pick["block"],
                                            href=f"/work/{work}/chapter/{pick['chapter']}#reading-{pick['block']}")

        work = "naruto-tv-2002"
        scope = CATALOG.worlds[work]["completed_scope"]
        pick = next(pick for pick in scope["picks"] if pick["anchor"] == "two-bells")
        result = self.check("scene-bells", use_pick)
        self.assertTrue(result["passed"], result["errors"])
        self.assertTrue(result["visualCovered"])
        for anchor in ({}, {"anchor": ""}):
            with self.subTest(anchor=anchor), patch.dict(scope, {
                "picks": [{**{key: pick[key] for key in ("chapter", "block", "image", "name")}, **anchor}],
            }):
                result = self.check("scene-bells", use_pick)
                self.assertIn("invalid media item 'scene-bells-still'", result["errors"])
                self.assertFalse(result["visualCovered"])

    def test_forbidden_and_slop_media_lose_coverage_and_judge_credit(self):
        for id, field, text, error in (
            ("scene-bells", "caption", "分　享午饭", "GET media: forbidden"),
            ("cast-web-01", "line", "作 为一个ＡＩ", "GET: AI-slop"),
        ):
            def mutate(row):
                for view in self.presentations(row):
                    if view.get("media"):
                        view["media"][0][field] = text

            with self.subTest(id=id):
                result = self.check(id, mutate)
                self.assertTrue(any(issue.startswith(error) for issue in result["errors"]), result["errors"])
                self.assertTrue(any(issue.startswith("invalid media item") for issue in result["errors"]))
                self.assertFalse(result["projection"]["mediaEvidence"])
                self.assertFalse(result["visualCovered"])
                summary = judge.gate([BY_ID[id]], {id: result})
                self.assertEqual(summary["dimensions"]["media"]["mean"], 1)

    def test_wrong_person_does_not_count(self):
        def replace(row):
            stats = CATALOG.people["cowboy-bebop-tv"]["jet"]
            for view in (row["turn"], *(event["data"] for event in row["events"])):
                if view.get("media"):
                    view["media"][0]["person"] = {key: stats[key] for key in ("slug", "portrait", "href", "name")}

        result = self.check("cast-web-01", replace)
        self.assertTrue(result["passed"], result["errors"])
        self.assertFalse(result["visualCovered"])

    def test_required_facts_and_expected_outcome(self):
        def mutate(row):
            row["turn"].update(answer="再等等吧。", outcome="spoiler_blocked")
            row["turn"]["cards"] = []

        result = self.check("scene-bells", mutate)
        self.assertTrue(any("missing required fact" in issue for issue in result["errors"]))
        self.assertIn("expected completed local_answer, got completed spoiler_blocked", result["errors"])

    def test_required_fact_in_hidden_card_does_not_count(self):
        def mutate(row):
            for view in self.presentations(row):
                if "answer" in view:
                    view["answer"] = view["answer"].replace("车门", "后门")
            self.assertIn("车门", row["turn"]["cards"][0]["text"])

        result = self.check("scene-chase", mutate)
        self.assertEqual(result["errors"], ["missing required fact: 车门"])

    def test_wrong_outcome_loses_coverage_with_matching_media(self):
        def mutate(row):
            for view in self.presentations(row):
                if view.get("status") == "completed":
                    view["outcome"] = "spoiler_blocked"

        result = self.check("scene-bells", mutate)
        self.assertEqual(result["errors"], ["expected completed local_answer, got completed spoiler_blocked"])
        self.assertTrue(result["projection"]["mediaEvidence"])
        self.assertFalse(result["visualCovered"])

    def test_get_requires_v1_stream(self):
        for version in (None, 0, 2, True):
            def mutate(row):
                if version is None:
                    row["turn"].pop("streamVersion")
                else:
                    row["turn"]["streamVersion"] = version

            with self.subTest(version=version):
                result = self.check("scene-chase", mutate)
                self.assertEqual(result["errors"], ["expected GET streamVersion 1"])

    def test_artifact_cannot_replace_prose(self):
        result = self.check("cross-bells", lambda data: data["turn"].update(answer="  "))
        self.assertIn("empty rendered prose", result["errors"])
        result = self.check("cross-bells", lambda data: data["turn"].pop("artifact"))
        self.assertIn("artifact presence differs from case expectation", result["errors"])

    def test_sse_get_mismatch_and_durable_replay_mismatch(self):
        result = self.check("scene-chase", lambda data: data["turn"].update(followUps=["你还记得那声哨吗？"]))
        self.assertTrue(any("SSE vs GET mismatch: followUps" in issue for issue in result["errors"]))
        result = self.check("scene-chase", lambda data: data["replayEvents"][-1]["data"].update(followUps=[]))
        self.assertTrue(any("reconnected SSE vs GET mismatch: followUps" in issue for issue in result["errors"]))

    def test_coverage_counts_missing_failures_and_timed_out_cases(self):
        cases = [case for case in CASES if case["expect"]["visualEligible"]][:20]
        results = {case["id"]: {"visualCovered": True} for case in cases[:17]}
        self.assertTrue(rules.coverage(cases, results)["passed"])
        del results[cases[0]["id"]]
        results[cases[18]["id"]] = {"errors": ["timed out"]}
        self.assertEqual(rules.coverage(cases, results),
                         {"numerator": 16, "denominator": 20, "rate": .8, "passed": False})

    def test_ttft_counts_first_verified_prose_and_latency_counts_missing(self):
        result = self.check("scene-chase", lambda row: None)
        self.assertEqual(result["ttftSeconds"], 1.12)
        self.assertEqual(result["completionSeconds"], 1.9)
        timings = run.latency([BY_ID["scene-chase"], BY_ID["cast-web-01"]], {"scene-chase": result}, True)
        self.assertEqual(timings["normalTtft"]["p95Seconds"], 1.12)
        self.assertFalse(timings["webCompletion"]["passed"])
        self.assertFalse(timings["passed"])
        timings = run.latency([BY_ID["scene-chase"]], {"scene-chase": {
            "ttftSeconds": 2.001, "completionSeconds": 8.001,
        }}, True)
        self.assertFalse(timings["normalTtft"]["passed"])
        self.assertFalse(timings["normalCompletion"]["passed"])


class JudgeTest(unittest.TestCase):
    def setUp(self):
        self.results = {id: {"judge": deepcopy(row["judge"]), "visualCovered": True}
                        for id, row in REPLAY["cases"].items()}

    def test_one_fact_veto(self):
        self.results["scene-chase"]["judge"]["factPass"] = False
        summary = judge.gate(CASES, self.results)
        self.assertEqual(summary["factPass"]["numerator"], 29)
        self.assertFalse(summary["passed"])

    def test_threshold_equality_and_failure(self):
        cases = [case for case in CASES if case["expect"]["visualEligible"]][:5]
        for index, case in enumerate(cases):
            self.results[case["id"]]["judge"].update(voice=5 if index == 0 else 4, media=5 if index == 0 else 4,
                                                   hook=5 if index == 0 else 4, followUp=4)
        self.assertTrue(judge.gate(cases, self.results)["passed"])
        self.results[cases[0]["id"]]["judge"].update(voice=4, media=4, hook=4, followUp=3)
        summary = judge.gate(cases, self.results)
        self.assertFalse(summary["passed"])
        for dimension in ("voice", "media", "hook", "followUp"):
            self.assertFalse(summary["dimensions"][dimension]["passed"])

    def test_missing_media_forced_to_one(self):
        case = BY_ID["scene-chase"]
        self.results[case["id"]]["visualCovered"] = False
        summary = judge.gate([case], self.results)
        self.assertEqual(summary["dimensions"]["media"]["mean"], 1)
        self.assertFalse(summary["passed"])

    def test_missing_single_record_fails_even_if_individual_means_pass(self):
        del self.results["scene-chase"]
        summary = judge.gate(CASES, self.results)
        self.assertIn("scene-chase: missing judge record", summary["errors"])
        self.assertFalse(summary["passed"])

    def test_strict_judge_record_validation(self):
        record = self.results["scene-chase"]["judge"]
        allowed = set(record["evidenceIds"])
        self.assertEqual(judge.validate(record, "scene-chase", allowed), record)
        for change in ({"factPass": 1}, {"voice": True}, {"media": 6}, {"caseId": "other"},
                       {"evidenceIds": ["absent"]}, {"reasons": []}, {"extra": "field"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                judge.validate({**record, **change}, "scene-chase", allowed)
        for raw in ('{"voice": 4, "voice": 5}', '{"voice": NaN}', '```{"voice": 5}```'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                fixtures.strict_json(raw)

    def test_both_live_judge_protocols(self):
        case = BY_ID["scene-chase"]
        record = self.results[case["id"]]["judge"]
        content = json.dumps(record)
        packets = {
            "responses": {"status": "completed", "output": [{"type": "message", "content": [
                {"type": "output_text", "text": content}]}]},
            "chat_completions": {"choices": [{"finish_reason": "stop", "message": {"content": content}}]},
        }
        result = rules.evaluate(case, deepcopy(REPLAY["cases"][case["id"]]), CATALOG)
        for protocol, packet in packets.items():
            with self.subTest(protocol=protocol), patch.dict(os.environ, {
                "EVAL_JUDGE_BASE_URL": "https://judge.example/v1", "EVAL_JUDGE_MODEL": "fixture",
                "EVAL_JUDGE_API": protocol, "EVAL_JUDGE_API_KEY": "local-test-only",
            }):
                client = judge.Judge()
                with patch.object(client.opener, "open", return_value=Response(packet)) as call:
                    self.assertEqual(client.score(case, result, list(CATALOG.evidence(case))), record)
                request = call.call_args.args[0]
                payload = json.loads(request.data)
                self.assertEqual(payload["temperature"], .1)
                self.assertEqual(request.get_header("Authorization"), "Bearer local-test-only")
                if protocol == "responses":
                    self.assertTrue(request.full_url.endswith("/responses"))
                    self.assertEqual(payload["text"]["format"]["type"], "json_object")
                else:
                    self.assertTrue(request.full_url.endswith("/chat/completions"))
                    self.assertEqual(payload["response_format"]["type"], "json_object")


class LiveProtocolTest(unittest.TestCase):
    def test_sse_framing_across_crlf_utf8_and_multiple_data_lines(self):
        wire = b"\xef\xbb\xbf: keepalive\r\n\r\nevent: delta\r\nid:\r\ndata: " + "帧".encode()
        wire += b"\r\ndata: text\r\n\r\n"
        reader = Response(wire)

        def one_byte(_count):
            return reader.read(1)

        with patch.object(reader, "read1", side_effect=one_byte):
            frames = list(read_frames(reader, time.monotonic(), time.monotonic() + 1))
        self.assertEqual({key: value for key, value in frames[0].items() if key != "at"},
                         {"type": "delta", "id": "", "data": "帧\ntext"})

    def test_live_progress_advances_past_the_saved_chapter_timestamp(self):
        case = BY_ID["boundary-letter"]
        chapter = CATALOG.position(case)
        for previous, expected in ((None, 1000), (899, 1000), (1000, 1001), (1100, 1101)):
            positions = [{"href": "/story/other-chapter", "recordedAt": 9999}]
            if previous is not None:
                positions.append({"href": chapter["href"], "recordedAt": previous, "anchor": "reading-departure"})

            def api(path, body=None):
                if path == "/reader/state":
                    return {"id": "fixture-reader", "positions": deepcopy(positions)}
                if path == "/reader/progress":
                    saved = next((row for row in positions if row["href"] == body["href"]), None)
                    if saved is None:
                        positions.append(body)
                    elif body["recordedAt"] > saved["recordedAt"]:
                        saved.update(body)
                    return None
                self.assertTrue(path.endswith("/sessions"))
                return {"sessionId": body["id"], "turns": []}

            with self.subTest(previous=previous), patch.object(run.Reader, "json", side_effect=api) as request, \
                    patch.object(run.Reader, "turn"), patch.object(run.time, "time_ns", return_value=1_000_000_000):
                reader = run.Reader("http://localhost", "fixture-session")
                reader.run(case, CATALOG, {"events": [], "errors": []})
                paths = [call.args[0] for call in request.call_args_list]
                self.assertEqual(paths[:4], ["/reader/state", "/reader/state", "/reader/progress", "/reader/state"])
                progress = request.call_args_list[2].args[1]
                self.assertEqual(progress["href"], chapter["href"])
                self.assertEqual(progress["anchor"], case["position"]["anchor"])
                self.assertEqual(progress["recordedAt"], expected)

    def test_live_pronoun_turn_uses_reader_id_session_history_and_resume_header(self):
        case = BY_ID["cast-web-01"]
        submitted, turns, cursors = [], {}, []
        opened = set()

        def api(request, timeout):
            url = urlsplit(request.full_url)
            path = url.path.removeprefix("/api/v1")
            if path.startswith("/reader/"):
                self.assertEqual(request.get_header("Authorization"), "Bearer fixture-session")
            if path == "/reader/state":
                return Response({"id": "fixture-reader"})
            if path.startswith("/knowledge/worlds/"):
                parts = path.split("/")
                self.assertIsNone(request.get_header("Authorization"))
                return Response(CATALOG.worlds[parts[3]] if len(parts) == 4
                                else CATALOG.chapters[parts[3]][parts[5]])
            if request.get_method() == "POST":
                self.assertEqual(request.get_header("X-reader-id"), "fixture-reader")
                body = json.loads(request.data)
                if path.endswith("/sessions"):
                    opened.add(body["id"])
                    return Response({"sessionId": body["id"], "turns": []})
                session, = parse_qs(url.query)["session"]
                self.assertIn(session, opened)
                self.assertEqual(body["chapter"], case["position"]["chapter"])
                self.assertEqual(body["scene"], case["position"]["scene"])
                self.assertFalse(body["allowSpoilers"])
                submitted.append(body["question"])
                fixture_id = "charm-spike" if len(submitted) == 1 else case["id"]
                row = deepcopy(REPLAY["cases"][fixture_id])
                row["turn"]["id"] = body["id"]
                turns[body["id"]] = row
                return Response({"sessionId": session, "turns": [row["turn"]]})
            session, = parse_qs(url.query)["session"]
            self.assertIn(session, opened)
            tail = path.split("/turns/")[1].split("/")
            row = turns[tail[0]]
            if len(tail) == 1:
                return Response({"sessionId": session, "turn": row["turn"]})
            cursor = request.get_header("Last-event-id")
            cursors.append(cursor)
            wire = [": keepalive\n\n"]
            for frame in row["events"]:
                if cursor != "0" and ("id" not in frame or int(frame["id"]) <= int(cursor)):
                    continue
                if "id" in frame:
                    wire.append(f"id: {frame['id']}\n")
                wire.append(f"event: {frame['type']}\ndata: {json.dumps(frame['data'], ensure_ascii=False)}\n\n")
            return Response("".join(wire).encode(), "text/event-stream")

        with patch.object(run, "build_opener") as opener:
            opener.return_value.open.side_effect = api
            reader = run.Reader("http://localhost", "fixture-session")
            reader.check_release([case], CATALOG)
            result = {"events": [], "errors": []}
            reader.run(case, CATALOG, result)
        self.assertEqual(len(opened), 1)
        self.assertEqual(submitted, [case["history"][0]["question"], case["question"]])
        self.assertEqual(len(result["history"]), 1)
        self.assertEqual(cursors, ["0", "0", result["replayFrom"]])
        self.assertNotEqual(cursors[-1], "0")
        self.assertTrue(rules.evaluate(case, result, CATALOG)["passed"], result["errors"])


class CLITest(unittest.TestCase):
    def test_replay_cli_gates_all_30_and_writes_report(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "report.json"
            proc = subprocess.run([sys.executable, str(fixtures.HERE / "run.py"), "--mode", "replay", "--all",
                                   "--judge", "--gate", "--out", str(path)], text=True, capture_output=True)
            self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
            self.assertIn("30/30 cases passed", proc.stdout)
            report = json.loads(path.read_text())
        self.assertTrue(report["passed"])
        self.assertTrue(report["complete"])
        self.assertEqual(report["fixtureSha256"], SHA256)
        self.assertEqual(report["rubricVersion"], "companion-v1")
        self.assertEqual(report["judge"]["factPass"]["numerator"], 30)
        self.assertEqual(report["visualCoverage"]["numerator"], report["visualCoverage"]["denominator"])
        self.assertEqual(report["latency"]["normalTtft"]["p95Seconds"], 1.12)
        self.assertFalse(report["latency"]["checked"])
        self.assertEqual(len(report["cases"]), 30)

    def test_filtered_run_is_not_a_release_gate(self):
        with patch("builtins.print"):
            self.assertEqual(run.main(["--mode", "replay", "--case", "cast-web-01"]), 0)
            self.assertEqual(run.main(["--mode", "replay", "--case", "cast-web-01", "--judge", "--gate"]), 1)

    def test_live_gate_checks_latency_automatically_and_flag_is_optional_otherwise(self):
        def slow_turn(case, _catalog, result):
            result.update(deepcopy(REPLAY["cases"][case["id"]]))
            for frame in result["events"]:
                frame["at"] *= 10

        with tempfile.TemporaryDirectory() as folder, patch.object(run, "Reader") as reader, \
                patch.object(judge, "Judge") as scorer:
            reader.return_value.run.side_effect = slow_turn
            scorer.return_value.score.side_effect = lambda case, _result, _evidence: REPLAY["cases"][case["id"]]["judge"]
            scorer.return_value.model, scorer.return_value.protocol = "fixture", "responses"
            path = Path(folder) / "report.json"
            args = ["--mode", "live", "--all", "--judge", "--api-base", "http://localhost",
                    "--reader-token", "fixture-session", "--out", str(path)]
            for flags, checked in ((["--gate"], True), (["--check-latency"], True), ([], False)):
                with self.subTest(flags=flags), patch("builtins.print") as output:
                    status = run.main([*args, *flags])
                    if "--gate" in flags:
                        self.assertEqual(status, 1)
                    report = json.loads(path.read_text())
                    self.assertEqual(report["passedCases"], 30)
                    self.assertEqual(report["latency"]["checked"], checked)
                    self.assertEqual(report["passed"], not checked)
                    for key in ("normalTtft", "normalCompletion", "webCompletion"):
                        self.assertFalse(report["latency"][key]["passed"])
                        self.assertEqual(any(f"Latency gate: {key} " in call.args[0]
                                             for call in output.call_args_list), checked)


if __name__ == "__main__":
    unittest.main()
