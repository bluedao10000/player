import hashlib
import json
import tempfile
import unittest
from collections import Counter
from pathlib import Path

import blind


class BlindTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture, cls.cases_hash = blind.read_fixture(blind.HERE / "cases.json")
        cls.cases = fixture["development_cases"]
        cls.cuts, cls.cuts_hash = blind.read_fixture(blind.HERE / "cuts.json")
        cls.rubric, _ = blind.read_fixture(blind.HERE / "rubric.json")

    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.directory = Path(workspace.name)
        self.capture = self.directory / "capture.jsonl"
        self.rows = {}
        answers = (
            "我会听完再开口。", "凭传闻不能下定论。", "我想先问清楚。",
            "先等一会儿。", "要看她怎么说。",
        )
        for variant, answer in zip(blind.VARIANTS, answers):
            for case in self.cases:
                case_id = case["id"]
                for turn, reader in enumerate(case["turns"], 1):
                    reused = (case_id, turn) == ("R03", 1)
                    identity = "R02" if reused else case_id
                    serial = f"{variant}-{identity}-{turn}"
                    receipt = {"id": "receipt-" + serial, "model": "pinned-model-v1", "text": answer}
                    self.rows[variant, case_id, turn] = {
                        "variant": variant, "case_id": case_id, "mode": case["mode"],
                        "anchor": case["anchor"], "turn": turn, "question": reader["reader"],
                        "answer": answer, "model": receipt["model"], "receipt": receipt,
                        "model_calls": 0 if reused else 1, "reused_from": "R02" if reused else "",
                        "cases_sha256": self.cases_hash, "cuts_sha256": self.cuts_hash,
                        "request_sha256": hashlib.sha256(serial.encode()).hexdigest(),
                        "error_type": "", "trace": {"private": "internal-trace"},
                        "score": "internal-score",
                    }

    def load(self):
        self.capture.write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in self.rows.values()),
            encoding="utf-8",
        )
        return blind.load_capture(self.capture, self.cases, self.cases_hash, self.cuts_hash)

    def test_pairs_are_complete_and_metadata_stays_private(self):
        blind.check_cases(self.cases)
        self.rows["A", "R01", 1].update(cue="猫猫垂下眼。", mood="internal-mood")
        rows, model, settings = self.load()
        review, key = blind.build_packets(self.cases, self.cuts, self.rubric, rows, model, settings)
        self.assertEqual(len(review), 84)
        self.assertEqual(len(key["comparisons"]), 84)
        self.assertEqual(sum(row["model_calls"] for row in rows.values()), 235)
        seen = Counter()
        forks = {}
        for item in review:
            self.assertEqual(set(item), {"comparison", "mode", "scene", "evidence", "turns"})
            entry = key["comparisons"][item["comparison"]]
            pair = tuple(sorted((entry["left"], entry["right"])))
            seen[entry["case_id"], pair] += 1
            if entry["case_id"] in ("R02", "R03"):
                side = entry["left"]
                self.assertEqual(forks.setdefault(pair, side), side)
            self.assertEqual(len(item["turns"]), 4)
            for index, turn in enumerate(item["turns"], 1):
                fields = {"reader", "left", "right"}
                for side in ("left", "right"):
                    row = rows[entry[side], entry["case_id"], index]
                    self.assertEqual(turn["reader"], row["question"])
                    self.assertEqual(turn[side], row["answer"])
                    if row.get("cue"):
                        fields.add(f"{side}_cue")
                        self.assertEqual(turn[f"{side}_cue"], row["cue"])
                self.assertEqual(set(turn), fields)
        self.assertEqual(seen, {
            (case["id"], tuple(pair)): 1 for case in self.cases
            for pair in ("AB", "AC", "AD", "AE", "BC", "CD", "DE")
        })
        public = json.dumps(review, ensure_ascii=False)
        for term in ("pinned-model-v1", "R02", "S1-06", "internal-trace", "internal-score", "internal-mood"):
            self.assertNotIn(term, public)
        self.assertEqual(key["model"], "pinned-model-v1")

    def test_rejects_missing_reordered_changed_or_failed_rows(self):
        target = ("A", "R01", 1)
        original = self.rows[target].copy()
        for field, value in (
            ("turn", 2), ("question", "别的问题"), ("model", "other-model"),
            ("cuts_sha256", "0" * 64), ("error_type", "timeout"), ("model_calls", 0),
        ):
            with self.subTest(field=field):
                self.rows[target] = {**original, field: value}
                with self.assertRaises(ValueError):
                    self.load()
        self.rows[target] = original
        self.rows.pop(("E", "Q06", 4))
        with self.assertRaisesRegex(ValueError, "缺失"):
            self.load()
        self.rows.pop(target)
        self.rows[target] = original
        with self.assertRaisesRegex(ValueError, "题目、顺序"):
            self.load()

    def test_rejects_changed_branch_or_model_settings(self):
        target = ("C", "R03", 1)
        row = self.rows[target]
        row["receipt"] = {**row["receipt"], "id": "different"}
        with self.assertRaisesRegex(ValueError, "未完整复用"):
            self.load()
        row["receipt"] = self.rows["C", "R02", 1]["receipt"].copy()
        row["cue"] = "猫猫垂下眼。"
        with self.assertRaisesRegex(ValueError, "未完整复用"):
            self.load()
        row.pop("cue")
        self.rows["C", "R03", 2]["receipt"]["settings_sha256"] = "a" * 64
        with self.assertRaisesRegex(ValueError, "模型或设置"):
            self.load()

    def test_rejects_answer_containing_unblinding_metadata(self):
        target = ("B", "R01", 1)
        for marker in ('"variant":"B"', "pinned-model-v1", "引用 s1-01-voices。", "R02", "评分：5"):
            with self.subTest(marker=marker):
                self.rows[target]["answer"] = f"你刚才说过 {marker}。"
                rows, model, settings = self.load()
                with self.assertRaisesRegex(ValueError, "可能泄露"):
                    blind.build_packets(self.cases, self.cuts, self.rubric, rows, model, settings)
        self.rows[target]["answer"] = "我会听完再开口。"
        self.rows[target]["cue"] = "R01。"
        rows, model, settings = self.load()
        with self.assertRaisesRegex(ValueError, "动作.*可能泄露"):
            blind.build_packets(self.cases, self.cuts, self.rubric, rows, model, settings)

    def test_existing_outputs_are_preserved(self):
        review = self.directory / "review.json"
        key = self.directory / "key.json"
        review.write_text("existing", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            blind.write_packets(review, key, [], {})
        self.assertEqual(review.read_text(encoding="utf-8"), "existing")
        self.assertFalse(key.exists())
        review.unlink()
        blind.write_packets(review, key, [], {})
        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            blind.write_packets(review, key, [1], {"hidden": "changed"})
        self.assertEqual(json.loads(key.read_text(encoding="utf-8")), {})


if __name__ == "__main__":
    unittest.main()
