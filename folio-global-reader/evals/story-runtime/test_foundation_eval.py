import sqlite3
import json
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from assess_foundation import batch_feedback, check_human_votes, span
from run_foundation import diagnostics
from grade import digest


class FoundationEvaluationTest(unittest.TestCase):
    def test_human_ballots_bind_to_delivered_text_and_preserve_missing(self):
        task = {"run": "r", "answerSHA256": digest("delivered")}
        vote = {**task, "reviewer": "reader-one", "factGrade": "pass", "factReason": "the citation supports it",
                "storyGrade": "fail", "storyReason": "the payoff omits the second character"}
        self.assertEqual(check_human_votes([task], []), 0)
        self.assertEqual(check_human_votes([task], [vote]), 1)
        for invalid in [[vote, vote], [{**vote, "answerSHA256": "old"}], [{**vote, "storyReason": " "}], [{**vote, "answer": "altered"}]]:
            with self.assertRaises(ValueError):
                check_human_votes([task], invalid)

    def test_whole_pack_feedback_is_bound_without_creating_per_question_grades(self):
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            rows = [{"run": "r", "answerSHA256": digest("answer")}]
            pack = directory / "early.json"
            pack.write_text(json.dumps(rows))
            feedback = {"scope": "whole-pack", "pack": pack.name, "packSHA256": sha256(pack.read_bytes()).hexdigest(),
                        "turns": rows, "verbatim": "Pass"}
            (directory / "human-feedback.json").write_text(json.dumps(feedback))
            self.assertEqual(batch_feedback(directory, rows)["verbatim"], "Pass")
            with self.assertRaises(ValueError):
                batch_feedback(directory, [])
            pack.write_text("[]")
            with self.assertRaises(ValueError):
                batch_feedback(directory, rows)

    def test_unmeasured_latency_remains_unknown(self):
        self.assertEqual(span([None]), {"measured": 0, "p50": None, "p95NearestRank": None})
        self.assertEqual(span([1, 3, None]), {"measured": 2, "p50": 2, "p95NearestRank": 3})

    def test_unrecorded_task_has_no_invented_stage_failures(self):
        with TemporaryDirectory() as temp:
            state = Path(temp)
            with sqlite3.connect(state / "exploration.sqlite") as db:
                db.execute("CREATE TABLE documents(id,kind,key_value)")
                db.execute("CREATE TABLE document_revisions(document_id,seq,kind,content)")
            self.assertIsNone(diagnostics(state, "no-checkpoint"))
