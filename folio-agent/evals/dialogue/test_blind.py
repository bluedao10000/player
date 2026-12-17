import copy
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

    def load(self, cuts_hash=None, bundle_hash=None):
        self.capture.write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in self.rows.values()),
            encoding="utf-8",
        )
        return blind.load_capture(self.capture, self.cases, self.cases_hash, cuts_hash or self.cuts_hash, bundle_hash)

    def write_bundle(self, payload):
        path = self.directory / "bundle.json"
        payload = {
            "schema_version": 1, "kind": "reviewed-local-control",
            "bindings": {anchor: {} for anchor in self.cuts}, **payload,
        }
        raw = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode()
        path.write_bytes(raw)
        return path, hashlib.sha256(raw).hexdigest()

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

    def test_bundle_is_pinned_and_never_mixed_with_fixture_rows(self):
        path, digest = self.write_bundle({"cuts": self.cuts})
        with self.assertRaisesRegex(ValueError, "一起提供"):
            blind.load_cuts(path)
        with self.assertRaisesRegex(ValueError, "一起提供"):
            blind.load_cuts(pinned_hash=digest)
        with self.assertRaisesRegex(ValueError, "小写"):
            blind.load_cuts(path, digest.upper())
        path.write_bytes(path.read_bytes().rstrip())
        with self.assertRaisesRegex(ValueError, "原始字节"):
            blind.load_cuts(path, digest)
        path, digest = self.write_bundle({"cuts": self.cuts, "schema_version": True})
        with self.assertRaisesRegex(ValueError, "类型或格式版本"):
            blind.load_cuts(path, digest)
        path, digest = self.write_bundle({"cuts": self.cuts, "bindings": {}})
        with self.assertRaisesRegex(ValueError, "bindings.*四个开发位置"):
            blind.load_cuts(path, digest)
        path, digest = self.write_bundle({"cuts": {"S1-06": self.cuts["S1-06"]}})
        with self.assertRaisesRegex(ValueError, "四个开发位置"):
            blind.load_cuts(path, digest)

        target = ("E", "Q06", 4)
        self.rows[target]["bundle_sha256"] = None
        with self.assertRaisesRegex(ValueError, "审核文件校验和"):
            self.load()
        for row in self.rows.values():
            row.update(bundle_sha256=digest, cuts_sha256=digest)
        self.load(digest, digest)
        self.rows[target].pop("bundle_sha256")
        with self.assertRaisesRegex(ValueError, "审核文件校验和"):
            self.load(digest, digest)
        self.rows[target]["bundle_sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "审核文件校验和"):
            self.load(digest, digest)
        self.rows[target].update(bundle_sha256=digest, cuts_sha256=self.cuts_hash)
        with self.assertRaisesRegex(ValueError, "资料校验和"):
            self.load(digest, digest)

    def test_optional_sql_replay_requires_consistent_binding(self):
        target = ("A", "R01", 1)
        self.rows[target]["replay"] = "isolated-sql"
        with self.assertRaisesRegex(ValueError, "回放模式"):
            self.load()
        digest = "1" * 64
        for row in self.rows.values():
            row.update(bundle_sha256=digest, cuts_sha256=digest, replay="isolated-sql")
        self.load(digest, digest)
        self.rows[target].pop("replay")
        with self.assertRaisesRegex(ValueError, "回放模式"):
            self.load(digest, digest)

    def test_only_reviewed_projection_is_public(self):
        cuts = copy.deepcopy(self.cuts)
        cuts["S1-06"]["facts"].append("这句已审定，可供伴读评委查看。")
        cuts["S1-06"]["cards"][0]["id"] = "f12"
        bundle = {
            "cuts": cuts, "reviewer": "private-reviewer", "work_slug": "private-edition",
            "extra_material": "internal-unreleased-text",
            "bindings": {anchor: {"chapter": "private-chapter", "notes": "internal-note"} for anchor in cuts},
        }
        path, digest = self.write_bundle(bundle)
        loaded_cuts, cuts_hash, loaded_bundle = blind.load_cuts(path, digest)
        for row in self.rows.values():
            row.update(bundle_sha256=digest, cuts_sha256=digest)
        rows, model, settings = self.load(cuts_hash, digest)
        review, key = blind.build_packets(
            self.cases, loaded_cuts, self.rubric, rows, model, settings, bundle=loaded_bundle,
        )
        public = json.dumps(review, ensure_ascii=False)
        self.assertIn("这句已审定，可供伴读评委查看。", public)
        for marker in (digest, "private-reviewer", "private-edition", "internal-unreleased-text",
                       "private-chapter", "internal-note", "bundle_sha256", "metrics"):
            self.assertNotIn(marker, public)
        self.assertEqual(key["bundle_sha256"], digest)
        for marker in (digest, digest[:12], "private-reviewer", "private-chapter", "f12", "评语：再写一遍"):
            with self.subTest(marker=marker):
                rows["A", "R01", 1]["answer"] = f"你刚刚说 {marker}。"
                with self.assertRaisesRegex(ValueError, "可能泄露"):
                    blind.build_packets(
                        self.cases, loaded_cuts, self.rubric, rows, model, settings, bundle=loaded_bundle,
                    )

    def test_rejects_invalid_metrics_and_changed_shared_metrics(self):
        target = ("A", "R01", 1)
        row = self.rows[target]
        for record, field in ((row, "elapsed_ms"), (row["receipt"], "ttft_ms"),
                              (row["receipt"], "input_tokens"), (row["receipt"], "output_tokens")):
            for value in (-1, "5", False, 1.5, None):
                with self.subTest(field=field, value=value):
                    record[field] = value
                    with self.assertRaisesRegex(ValueError, field):
                        self.load()
            record[field] = 0
        self.load()
        self.rows["A", "R03", 1]["receipt"]["ttft_ms"] = 1
        with self.assertRaisesRegex(ValueError, "未完整复用"):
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
