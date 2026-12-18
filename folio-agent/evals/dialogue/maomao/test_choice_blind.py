import copy
import json
import tempfile
import unittest
from pathlib import Path

import choice_blind as blind


class ChoiceBlindTests(unittest.TestCase):
    def setUp(self):
        self.probes, self.probes_hash = blind.read_fixture(blind.HERE / "probes.json")
        self.cuts_hash = "2" * 64
        self.settings_hash = "3" * 64
        self.requests, self.results = [], []
        for probe in self.probes:
            for variant, answer in zip(blind.VARIANTS, ("我先看看。", "嗯，知道了。", "你接着说。", "先歇一歇。")):
                identity = {
                    "probe": probe["id"], "variant": variant, "anchor": probe["anchor"],
                    "probes_sha256": self.probes_hash, "cuts_sha256": self.cuts_hash,
                }
                request = {
                    **identity, "mode": "requests", "system": "以角色身份回答。",
                    "input": {"Reader": probe["reader"], "context": variant},
                }
                request["request_sha256"] = blind.request_hash(request)
                self.requests.append(request)
                self.results.append({
                    **identity, "mode": "adapter", "request_sha256": request["request_sha256"],
                    "answer": answer, "cue": "", "mood": "calm", "elapsed_ms": 1,
                    "receipt": {
                        "id": f"private-receipt-{len(self.results) + 1}", "model": "test-model",
                        "text": json.dumps({"line": answer}, ensure_ascii=False),
                        "settings_sha256": self.settings_hash,
                    },
                })

    def verify(self, results):
        return blind.check_run(self.requests, results, self.probes, self.probes_hash, self.cuts_hash)

    def test_only_reviewed_pinned_adapter_is_scorable(self):
        scenarios = (
            ("adapter", "test-model", self.settings_hash, True, True),
            ("adapter", "test-model", self.settings_hash, False, False),
            ("adapter", "test-model", "", True, False),
            ("simulate", "offline-simulation", "", True, False),
            ("adapter", "offline-simulation", self.settings_hash, True, False),
        )
        for mode, model, settings, reviewed, scorable in scenarios:
            with self.subTest(mode=mode, model=model, pinned=bool(settings), reviewed=reviewed):
                results = copy.deepcopy(self.results)
                for row in results:
                    row["mode"] = mode
                    row["receipt"].update(model=model, settings_sha256=settings)
                actual_mode, (actual_model, actual_settings) = self.verify(results)
                review, key = blind.build_packets(
                    self.probes, results, actual_mode, actual_model, actual_settings, reviewed_bundle=reviewed,
                )
                self.assertEqual(key["scorable"], scorable)
                if scorable:
                    self.assertNotIn("notice", review)
                else:
                    self.assertIn("不可计入", review["notice"])

    def test_receipts_cannot_repeat_or_move_between_groups(self):
        duplicate = copy.deepcopy(self.results)
        duplicate[1]["receipt"]["id"] = duplicate[0]["receipt"]["id"]
        with self.assertRaisesRegex(ValueError, "回执标识重复"):
            self.verify(duplicate)

        swapped = copy.deepcopy(self.results)
        swapped[0]["receipt"], swapped[1]["receipt"] = swapped[1]["receipt"], swapped[0]["receipt"]
        with self.assertRaisesRegex(ValueError, "已接受回复与回执内容不符"):
            self.verify(swapped)

    def test_anonymized_packet_has_only_dialogue_and_output(self):
        mode, (model, settings) = self.verify(self.results)
        review, key = blind.build_packets(self.probes, self.results, mode, model, settings, reviewed_bundle=True)
        expected = {probe["id"]: probe for probe in self.probes}
        self.assertEqual(set(review), {"probes", "pairs"})
        self.assertEqual(len(review["probes"]), len(expected))
        for page in review["probes"]:
            self.assertEqual(set(page), {"code", "history", "reader", "answers"})
            match = key["mapping"][page["code"]]
            probe = expected.pop(match["probe"])
            self.assertEqual(page["history"], probe["history"])
            self.assertEqual(page["reader"], probe["reader"])
            self.assertCountEqual(match["variants"], blind.VARIANTS)
            for variant, answer in zip(match["variants"], page["answers"], strict=True):
                row = next(row for row in self.results if row["probe"] == probe["id"] and row["variant"] == variant)
                self.assertEqual(answer, {name: row[name] for name in ("answer", "cue", "mood")})

    def test_paired_probes_share_reply_positions(self):
        mode, (model, settings) = self.verify(self.results)
        review, key = blind.build_packets(self.probes, self.results, mode, model, settings)
        public_codes = {page["code"] for page in review["probes"]}
        paired_ids = []
        for left, right in review["pairs"]:
            self.assertTrue({left, right} <= public_codes)
            first, second = key["mapping"][left], key["mapping"][right]
            self.assertEqual(first["variants"], second["variants"])
            paired_ids.append({first["probe"], second["probe"]})
        self.assertCountEqual(paired_ids, [
            {"quiet", "public"}, {"later-quiet", "later-public"}, {"withdraw-quiet", "withdraw-public"},
        ])

    def test_missing_row_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "truncated.jsonl"
            path.write_text("".join(json.dumps(row) + "\n" for row in self.results[:-1]), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "应有 40 行，实际有 39 行"):
                blind.read_rows(path, 40, blind.RESULT_FIELDS)


if __name__ == "__main__":
    unittest.main()
