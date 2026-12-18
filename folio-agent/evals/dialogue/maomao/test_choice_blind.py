import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import choice_blind as blind


class ChoiceBlindTests(unittest.TestCase):
    def setUp(self):
        self.probes, self.probes_hash = blind.read_fixture(blind.HERE / "probes.json")
        self.cuts_hash = "2" * 64
        self.settings_hash = "3" * 64
        self.requests, self.results = self.make_rows(self.probes, self.probes_hash, self.cuts_hash)

    def make_rows(self, probes, probes_hash, cuts_hash, *, stage=False):
        requests, results = [], []
        variants = blind.STAGE_VARIANTS if stage else blind.VARIANTS
        for probe in probes:
            for variant, answer in zip(variants, ("我先看看。", "嗯，知道了。", "你接着说。", "先歇一歇。")):
                identity = {
                    "probe": probe["id"], "variant": variant, "anchor": probe["anchor"],
                    "probes_sha256": probes_hash, "cuts_sha256": cuts_hash,
                }
                request = {
                    **identity, "mode": "requests", "system": "以角色身份回答。",
                    "input": {"Reader": probe["reader"], "context": variant},
                }
                if stage:
                    request["system"] = f'{variant} 的演绎指示\nScene JSON: {{"Opening":"宴席"}}'
                    request["input"]["context"] = probe["history"]
                request["request_sha256"] = blind.request_hash(request)
                requests.append(request)
                results.append({
                    **identity, "mode": "adapter", "request_sha256": request["request_sha256"],
                    "answer": answer, "cue": "", "mood": "calm", "elapsed_ms": 1,
                    "receipt": {
                        "id": f"private-receipt-{len(results) + 1}", "model": "test-model",
                        "text": json.dumps({"line": answer}, ensure_ascii=False),
                        "settings_sha256": self.settings_hash,
                    },
                })
        return requests, results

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

    def test_cli_exports_both_probe_sets(self):
        modes = (
            (False, "probes.json", 40, [
                {"quiet", "public"}, {"later-quiet", "later-public"}, {"withdraw-quiet", "withdraw-public"},
            ]),
            (True, "stage_probes.json", 16, [{"cover", "expose"}, {"repair-cover", "repair-expose"}]),
        )
        _, cuts_hash, _ = blind.load_cuts()
        for stage, fixture, size, pairs in modes:
            with self.subTest(stage=stage), tempfile.TemporaryDirectory() as directory:
                probes, probes_hash = blind.read_fixture(blind.HERE / fixture)
                requests, results = self.make_rows(probes, probes_hash, cuts_hash, stage=stage)
                self.assertEqual(len(results), size)
                paths = [Path(directory) / name for name in ("requests", "capture", "review", "key")]
                for path, rows in zip(paths, (requests, results)):
                    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
                subprocess.run(
                    [sys.executable, "-B", blind.__file__, *paths, *(["--stage"] if stage else [])],
                    check=True, capture_output=True,
                )
                review, key = (json.loads(path.read_text(encoding="utf-8")) for path in paths[2:])
                self.assertFalse(key["scorable"])
                self.assertEqual(len(review["probes"]), len(probes))
                self.assertTrue(all(len(page["answers"]) == size // len(probes) for page in review["probes"]))
                paired_ids = []
                for left, right in review["pairs"]:
                    first, second = key["mapping"][left], key["mapping"][right]
                    self.assertEqual(first["variants"], second["variants"])
                    paired_ids.append({first["probe"], second["probe"]})
                self.assertCountEqual(paired_ids, pairs)

    def test_stage_rejects_changed_material_and_identical_system(self):
        probes, probes_hash = blind.read_fixture(blind.HERE / "stage_probes.json")
        requests, results = self.make_rows(probes, probes_hash, self.cuts_hash, stage=True)
        changes = (
            ("input", {**requests[1]["input"], "context": []}, "input 不一致"),
            ("system", requests[1]["system"].replace("宴席", "走廊"), "Scene JSON 缺失或不一致"),
            ("system", "另一条演绎指示", "Scene JSON 缺失或不一致"),
            ("system", requests[0]["system"], "system 相同"),
        )
        for field, value, error in changes:
            with self.subTest(error=error):
                changed = {**requests[1], field: value}
                changed["request_sha256"] = blind.request_hash(changed)
                changed_result = {**results[1], "request_sha256": changed["request_sha256"]}
                with self.assertRaisesRegex(ValueError, error):
                    blind.check_run(
                        [requests[0], changed, *requests[2:]], [results[0], changed_result, *results[2:]],
                        probes, probes_hash, self.cuts_hash, stage=True,
                    )
        with self.assertRaisesRegex(ValueError, "材料校验和不符"):
            blind.check_run(requests, results, probes, probes_hash, "4" * 64, stage=True)


if __name__ == "__main__":
    unittest.main()
