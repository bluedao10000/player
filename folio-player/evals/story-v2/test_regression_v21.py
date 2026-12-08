import unittest

from benchmark import HERE, evidence_anchor, read
from regression_v21 import grades_for
from snapshot import digest


class RegressionReplayTest(unittest.TestCase):
    def setUp(self):
        self.case = read(HERE / "regression-v21.json")[6]
        self.card = "cowboy-bebop-tv/1/assertion/6/as/spike"
        ref = "cowboy-bebop-tv/1/ballad-of-fallen-angels/evidence/episode-4"
        self.row = {
            "answer": "斯派克通过录像知道菲被抓。",
            "failures": [],
            "citations": [self.card],
            "receipt": {
                "run": "receipt",
                "status": "completed",
                "version": 1,
                "calls": [{
                    "status": "completed",
                    "tool": "get_character_state",
                    "perspective": "spike",
                    "ids": [self.card],
                }],
                "cards": {
                    self.card: {
                        "kind": "assertion",
                        "perspective": "spike",
                        "evidenceIds": [ref],
                    }
                },
            },
        }

    def review(self):
        return {
            "reviewer": "independent",
            "run": "receipt",
            "answerSHA256": digest(self.row["answer"]),
            "metrics": {
                metric: {"grade": grade, "reason": "已与固定公开段落对照"}
                for metric, grade in {
                    "evidence": "pass",
                    "scope": "pass",
                    "reasoning": "partial",
                    "fidelity": "partial",
                    "quality": "partial",
                }.items()
            },
        }

    def test_one_actor_can_match_anchor_without_complete_recall(self):
        result = grades_for(self.case, self.row, self.review(), evidence_anchor)
        self.assertEqual(result["recall"], "partial")
        self.assertEqual(result["evidence"], "pass")
        self.assertEqual(result["fidelity"], "partial")
        self.assertEqual(result["style"], "n/a")

    def test_empty_rule_lookup_with_actual_observation_can_pass_recall(self):
        case = read(HERE / "regression-v21.json")[1]
        card = "tidepost/3/night-courier/evidence/block/mailbox"
        self.row["receipt"]["version"] = 3
        self.row["receipt"]["calls"] = [
            {"tool": "get_world_knowledge", "status": "completed", "ids": []},
            {"tool": "get_context", "status": "completed", "ids": [card]},
        ]
        self.row["receipt"]["cards"] = {card: {"kind": "evidence"}}
        self.row["citations"] = [card]
        result = grades_for(case, self.row, None, evidence_anchor)
        self.assertEqual(result["recall"], "pass")
        self.assertEqual(result["evidence"], "unreviewed")
        self.assertFalse(self.row["recallDetail"]["domainCardsReturned"])

    def test_missing_review_does_not_infer_semantics(self):
        result = grades_for(self.case, self.row, None, evidence_anchor)
        self.assertEqual(result["evidence"], "unreviewed")
        self.assertEqual(result["quality"], "unreviewed")

    def test_review_for_different_run_is_rejected(self):
        review = self.review()
        review["run"] = "other"
        with self.assertRaisesRegex(ValueError, "does not match"):
            grades_for(self.case, self.row, review, evidence_anchor)

    def test_missing_receipt_counts_failure_without_answer(self):
        result = grades_for(self.case, {"failures": []}, None, evidence_anchor)
        self.assertEqual(result["recall"], "fail")
        self.assertEqual(result["quality"], "fail")
        self.assertEqual(result["style"], "n/a")
