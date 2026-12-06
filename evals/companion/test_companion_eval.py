import copy
from io import BytesIO
import time
import unittest

import fixtures
import judge
import rules
from run import latency
from stream import TurnStream, read_frames


class CompanionEvalTest(unittest.TestCase):
    def setUp(self):
        self.cases, self.replay, _ = fixtures.load()
        self.case = self.cases[0]

    def result(self):
        return {"errors": [], **copy.deepcopy(self.replay["cases"][self.case["id"]])}

    def test_full_replay_has_explicit_context_and_grounded_criteria(self):
        kinds = {case["position"]["contextKind"] for case in self.cases}
        self.assertEqual(kinds, {"chapter", "scene", "work"})
        self.assertEqual(self.case["question"], "帮我顺一下这集的前因后果")
        self.assertEqual(self.replay["origin"], "synthetic protocol goldens")
        results = {}
        for case in self.cases:
            result = {"errors": [], **self.replay["cases"][case["id"]]}
            rules.evaluate(case, result)
            self.assertEqual(result["errors"], [])
            results[case["id"]] = result
        self.assertTrue(judge.gate(self.cases, results)["passed"])

    def test_first_visible_delta_counts_before_checkpoint_and_survives_utf8_offsets(self):
        turn = TurnStream("a")
        delta = lambda offset, text, at: {"type": "delta", "at": at,
                                         "data": {"fromByte": offset, "attempt": 1, "delta": text}}
        turn.apply(delta(0, "猫", .8))
        turn.apply(delta(3, "猫", 1.1))
        self.assertEqual(turn.first_prose, .8)
        self.assertEqual(turn.turn["answer"], "猫猫")
        turn.reconnect()
        self.assertEqual(turn.turn["answer"], "")

    def test_read_frames_does_not_accept_partial_eof(self):
        now = time.monotonic()
        valid = BytesIO(b'id: 1\r\nevent: stage\r\ndata: {"seq":"1"}\r\n\r\n')
        self.assertEqual(next(read_frames(valid, now, now + 1))["id"], "1")
        with self.assertRaises(EOFError):
            list(read_frames(BytesIO(b"event: delta\ndata: incomplete"), now, now + 1))

    def test_malformed_or_out_of_edition_citation_fails(self):
        for href, predicate in [("javascript:alert(1)", lambda _: True),
                                ("/work/another/chapter/example", lambda _: False)]:
            result = self.result()
            result["turn"]["cards"] = [{"id": "c1", "kind": "evidence",
                                        "title": "线索", "text": "长相正常的出处", "source": "作品", "href": href}]
            rules.evaluate(self.case, result, {"link": predicate, "media": lambda _: False})
            self.assertTrue(any("citation" in item for item in result["errors"]))

    def test_polling_must_equal_terminal(self):
        result = self.result()
        result["turn"] = {**result["turn"], "answer": "替换后的答案"}
        rules.evaluate(self.case, result)
        self.assertIn("SSE terminal state and polling snapshot differ", result["errors"])

    def test_failed_and_slow_cases_cannot_leave_latency_denominator(self):
        for sample in ({}, {"ttftSeconds": 2.0, "completionSeconds": 5}, {"ttftSeconds": 1, "completionSeconds": 9}):
            result = latency([self.case], {self.case["id"]: sample}, True)
            self.assertEqual(result["localTtft"]["denominator"], 1)
            self.assertFalse(result["passed"])

    def test_fact_veto_and_missing_scores_fail_quality_gate(self):
        result = self.result()
        self.assertTrue(judge.gate([self.case], {self.case["id"]: result})["passed"])
        result["judge"]["factPass"] = False
        self.assertFalse(judge.gate([self.case], {self.case["id"]: result})["passed"])
        self.assertFalse(judge.gate([self.case], {self.case["id"]: {}})["passed"])
        result["judge"]["evidenceIds"] = ["ghost"]
        with self.assertRaisesRegex(ValueError, "unknown"):
            judge.validate(result["judge"], self.case["id"], {"criterion-1"})

    def test_reader_origin_is_local(self):
        self.assertEqual(fixtures.local_http("http://127.0.0.1:14321/"), "http://127.0.0.1:14321")
        for url in ("https://folio.example", "http://remote.example", "http://remote.example@127.0.0.1"):
            with self.assertRaises(ValueError):
                fixtures.local_http(url)
