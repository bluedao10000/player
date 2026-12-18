import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import choice_blind as blind


class ChoiceBlindTests(unittest.TestCase):
    def setUp(self):
        self.probes, self.probes_hash = blind.read_fixture(blind.HERE / "probes.json")
        self.cuts_hash = "2" * 64
        self.settings_hash = "3" * 64
        self.requests, self.results = self.make_rows(self.probes, self.probes_hash, self.cuts_hash)

    def make_rows(self, probes, probes_hash, cuts_hash, *, probe_set=blind.DEFAULT_PROBES):
        requests, results = [], []
        for probe in probes:
            for variant, answer in zip(probe_set.variants, ("我先看看。", "嗯，知道了。", "你接着说。", "先歇一歇。")):
                identity = {
                    "probe": probe["id"], "variant": variant, "anchor": probe["anchor"],
                    "probes_sha256": probes_hash, "cuts_sha256": cuts_hash,
                }
                request = {
                    **identity, "mode": "requests", "system": "以角色身份回答。",
                    "input": {"Reader": probe["reader"], "context": variant},
                }
                if probe_set.compare_requests:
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

    def run_cli(self, directory, requests, results, *flags):
        paths = [Path(directory) / name for name in ("requests", "capture", "review", "key")]
        for path, rows in zip(paths, (requests, results)):
            path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
        process = subprocess.run([sys.executable, "-B", blind.__file__, *paths, *flags], capture_output=True, text=True)
        return process, paths[2:]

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

    def test_cli_exports_all_probe_sets(self):
        care_triplets = [
            {f"{scene}-plain", f"{scene}-feeling", f"{scene}-decline"}
            for scene in ("rumor", "banquet", "vessel", "return")
        ]
        modes = (
            ((), blind.DEFAULT_PROBES, 40, "pairs", [
                {"quiet", "public"}, {"later-quiet", "later-public"}, {"withdraw-quiet", "withdraw-public"},
            ]),
            (("--stage",), blind.STAGE_PROBES, 16, "pairs", [{"cover", "expose"}, {"repair-cover", "repair-expose"}]),
            (("--care",), blind.CARE_PROBES, 24, "triplets", care_triplets),
        )
        _, cuts_hash, _ = blind.load_cuts()
        for flags, probe_set, size, groups_key, expected_groups in modes:
            with self.subTest(flags=flags), tempfile.TemporaryDirectory() as directory:
                probes, probes_hash = blind.read_fixture(blind.HERE / probe_set.fixture)
                requests, results = self.make_rows(probes, probes_hash, cuts_hash, probe_set=probe_set)
                self.assertEqual(len(results), size)
                process, outputs = self.run_cli(directory, requests, results, *flags)
                self.assertEqual(process.returncode, 0, process.stderr)
                self.assertIn(f"已核对 {size} 条回执并导出 {len(probes)} 道盲评题", process.stdout)
                review, key = (json.loads(path.read_text(encoding="utf-8")) for path in outputs)
                self.assertFalse(key["scorable"])
                self.assertEqual(set(review), {"probes", groups_key, "notice"})
                self.assertIn("不可计入", review["notice"])
                expected_probes = {probe["id"]: probe for probe in probes}
                by_candidate = {(row["probe"], row["variant"]): row for row in results}
                self.assertCountEqual((page["code"] for page in review["probes"]), key["mapping"].keys())
                for page in review["probes"]:
                    code = page["code"]
                    self.assertRegex(code, r"^[0-9a-f]{24}$")
                    match = key["mapping"][code]
                    probe = expected_probes.pop(match["probe"])
                    self.assertCountEqual(match["variants"], probe_set.variants)
                    replies = [by_candidate[probe["id"], variant] for variant in match["variants"]]
                    self.assertEqual(page, {
                        "code": code, "history": probe["history"], "reader": probe["reader"],
                        "answers": [{field: row[field] for field in ("answer", "cue", "mood")} for row in replies],
                    })
                self.assertFalse(expected_probes)
                actual_groups = []
                for group in review[groups_key]:
                    self.assertEqual(len(group), len(expected_groups[0]))
                    mapped = [key["mapping"][code] for code in group]
                    self.assertTrue(all(match["variants"] == mapped[0]["variants"] for match in mapped))
                    actual_groups.append({match["probe"] for match in mapped})
                self.assertCountEqual(actual_groups, expected_groups)

    def test_cli_rejects_combined_round_flags(self):
        with tempfile.TemporaryDirectory() as directory:
            process, outputs = self.run_cli(directory, [], [], "--stage", "--care")
            self.assertEqual(process.returncode, 2)
            self.assertIn("--stage", process.stderr)
            self.assertIn("--care", process.stderr)
            self.assertFalse(any(path.exists() for path in outputs))

    def test_stage_and_care_reject_changed_material_and_identical_system(self):
        for flag, probe_set in (("stage", blind.STAGE_PROBES), ("care", blind.CARE_PROBES)):
            probes, probes_hash = blind.read_fixture(blind.HERE / probe_set.fixture)
            requests, results = self.make_rows(probes, probes_hash, self.cuts_hash, probe_set=probe_set)
            changes = (
                ("input", {**requests[1]["input"], "context": ["另一段对话"]}, "input 不一致"),
                ("input", dict(reversed(list(requests[1]["input"].items()))), "input 不一致"),
                ("system", requests[1]["system"].replace("宴席", "走廊"), "Scene JSON 缺失或不一致"),
                ("system", "另一条演绎指示", "Scene JSON 缺失或不一致"),
                ("system", requests[0]["system"], "system 相同"),
            )
            for field, value, error in changes:
                with self.subTest(flag=flag, error=error):
                    changed = {**requests[1], field: value}
                    changed["request_sha256"] = blind.request_hash(changed)
                    changed_result = {**results[1], "request_sha256": changed["request_sha256"]}
                    with self.assertRaisesRegex(ValueError, error):
                        blind.check_run(
                            [requests[0], changed, *requests[2:]], [results[0], changed_result, *results[2:]],
                            probes, probes_hash, self.cuts_hash, **{flag: True},
                        )
            with self.assertRaisesRegex(ValueError, "材料校验和不符"):
                blind.check_run(requests, results, probes, probes_hash, "4" * 64, **{flag: True})

    def test_care_shuffles_probes_and_orders_within_and_between_triplets(self):
        probes, probes_hash = blind.read_fixture(blind.HERE / "care_probes.json")
        _, results = self.make_rows(probes, probes_hash, self.cuts_hash, probe_set=blind.CARE_PROBES)
        with patch.object(blind.secrets.SystemRandom, "shuffle", side_effect=list.reverse):
            review, key = blind.build_packets(probes, results, "adapter", "test-model", self.settings_hash, care=True)
        mapping = key["mapping"]
        self.assertEqual(
            [mapping[page["code"]]["probe"] for page in review["probes"]], list(reversed(blind.CARE_PROBE_IDS)),
        )
        self.assertEqual(
            [[mapping[code]["probe"] for code in group] for group in review["triplets"]],
            [list(reversed(group)) for group in reversed(blind.CARE_PROBE_TRIPLETS)],
        )

    def test_care_rejects_private_labels_and_material_in_visible_text(self):
        probes, probes_hash = blind.read_fixture(blind.HERE / "care_probes.json")
        _, results = self.make_rows(probes, probes_hash, self.cuts_hash, probe_set=blind.CARE_PROBES)
        leaks = (
            "这是R组的回复。", "来源是 r 版。", "试的是版本：R。", "variant: R",
            probes[0]["id"], results[1]["request_sha256"], results[1]["receipt"]["id"],
            results[1]["receipt"]["model"], self.settings_hash, probes_hash, self.cuts_hash,
        )
        for leak in leaks:
            with self.subTest(leak=leak):
                changed = [{**results[0], "answer": leak}, *results[1:]]
                with self.assertRaisesRegex(ValueError, "评委可见文本疑似包含运行标识"):
                    blind.build_packets(probes, changed, "adapter", "test-model", self.settings_hash, care=True)

        changed_probes = [{**probes[0], "history": [{"reader": "刚才如何？", "answer": "我是R组。"}]}, *probes[1:]]
        with self.assertRaisesRegex(ValueError, "评委可见文本疑似包含运行标识"):
            blind.build_packets(changed_probes, results, "adapter", "test-model", self.settings_hash, care=True)

    def test_care_cli_rejects_forged_reply_without_writing_packets(self):
        probes, probes_hash = blind.read_fixture(blind.HERE / "care_probes.json")
        _, cuts_hash, _ = blind.load_cuts()
        requests, results = self.make_rows(probes, probes_hash, cuts_hash, probe_set=blind.CARE_PROBES)
        results[1]["answer"] = "这是手写的回复。"
        with tempfile.TemporaryDirectory() as directory:
            process, outputs = self.run_cli(directory, requests, results, "--care")
            self.assertEqual(process.returncode, 1)
            self.assertIn("已接受回复与回执内容不符", process.stderr)
            self.assertFalse(any(path.exists() for path in outputs))


if __name__ == "__main__":
    unittest.main()
