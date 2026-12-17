"""Validate a development capture and prepare a blinded review packet."""

import argparse
import hashlib
import json
import os
import re
import secrets
from collections import Counter
from pathlib import Path

from metrics import RECEIPT_METRICS, check_metric, price_per_million, summarize


HERE = Path(__file__).resolve().parent
VARIANTS = ("A", "B", "C", "D", "E")
MODES = {"roleplay", "companion"}
CUT_ANCHORS = {"S1-01", "S1-06", "S1-07a", "S1-07b"}
PAIRS = ("AB", "BC", "CD", "DE", "AC", "AD", "AE")
SHA256 = re.compile(r"[0-9a-f]{64}")
PRIVATE_LABEL = re.compile(
    r"""\b(?:id|variant|model|receipt|source|version|revision|scores?|[a-z_]+_id|[a-z_]+_(?:sha256|hash))["']?\s*[:=：]"""
    r"|\b[A-E]\s*[组版]"
    r"|(?:实验组|版本)\s*[:=：]?\s*[A-E]\b"
    r"|(?:评分|得分|版本)\s*[:=：]\s*\d"
    r"|(?:评语|出处)\s*[:=：]",
    re.IGNORECASE,
)
PRIVATE_METADATA = {
    "id", "chapter", "scene", "character", "source", "url", "work_slug", "version",
    "revision", "reviewer", "reviewed_at", "provenance", "locator", "edition",
}


def unique_keys(pairs):
    result = {}
    seen = set()
    for key, value in pairs:
        name = key.lower()
        if name in seen:
            raise ValueError(f"JSON 键重复：{key}")
        seen.add(name)
        result[key] = value
    return result


def read_fixture(path, pinned_hash=None):
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if pinned_hash is not None and digest != pinned_hash:
        raise ValueError("审核文件原始字节与固定校验和不符")
    document = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys)
    return document, digest


def is_sha256(value):
    return isinstance(value, str) and SHA256.fullmatch(value) is not None


def load_cuts(bundle_path=None, pinned_hash=None):
    if bundle_path is None and pinned_hash is None:
        cuts, cuts_hash = read_fixture(HERE / "cuts.json")
        return cuts, cuts_hash, None
    if bundle_path is None or not is_sha256(pinned_hash):
        raise ValueError("--bundle 和 --bundle-sha256 须一起提供，校验和须为小写 SHA-256")
    bundle, digest = read_fixture(bundle_path, pinned_hash)
    if (
        not isinstance(bundle, dict) or bundle.get("kind") != "reviewed-local-control"
        or type(bundle.get("schema_version")) is not int or bundle["schema_version"] != 1
    ):
        raise ValueError("审核文件类型或格式版本不符")
    bindings, cuts = bundle.get("bindings"), bundle.get("cuts")
    if not isinstance(bindings, dict) or bindings.keys() != CUT_ANCHORS:
        raise ValueError("审核文件 bindings 须恰好包含四个开发位置")
    if not isinstance(cuts, dict) or cuts.keys() != CUT_ANCHORS:
        raise ValueError("审核文件 cuts 须恰好包含四个开发位置")
    for anchor, cut in cuts.items():
        if (
            not isinstance(cut, dict)
            or not isinstance(cut.get("source"), str)
            or not isinstance(cut.get("scene"), dict)
            or not isinstance(cut["scene"].get("knowledge"), list)
            or any(not isinstance(cut.get(field), list) for field in ("cards", "facts"))
        ):
            raise ValueError(f"审核文件 {anchor} 的 cuts 结构不符")
    return cuts, digest, bundle


def check_cases(cases):
    if Counter(case["mode"] for case in cases) != {"roleplay": 6, "companion": 6}:
        raise ValueError("题集须有两个入口各六题")
    by_id = {case["id"]: case for case in cases}
    if len(by_id) != len(cases) or set(by_id) != {
        f"{prefix}{i:02}" for prefix in ("R", "Q") for i in range(1, 7)
    }:
        raise ValueError("题集 ID 缺失或重复")
    for case in cases:
        if len(case["turns"]) != 4 or any(
            not isinstance(turn["reader"], str) or not turn["reader"].strip()
            for turn in case["turns"]
        ):
            raise ValueError("每题须有四轮非空问句")
    first, second = by_id["R02"], by_id["R03"]
    first_questions = [turn["reader"] for turn in first["turns"]]
    second_questions = [turn["reader"] for turn in second["turns"]]
    differences = [
        index for index, (a, b) in enumerate(zip(first_questions, second_questions), 1) if a != b
    ]
    if (
        cases.index(first) >= cases.index(second)
        or first["mode"] != "roleplay" or second["mode"] != first["mode"]
        or first["anchor"] != second["anchor"]
        or differences != [2]
        or {case["id"]: case["paired_with"] for case in cases if case.get("paired_with")}
        != {"R02": "R03", "R03": "R02"}
    ):
        raise ValueError("R02/R03 须共用首轮与后两轮问句，并在第二轮分叉")


def load_capture(path, cases, cases_hash, cuts_hash, bundle_hash=None):
    if bundle_hash is not None and (not is_sha256(bundle_hash) or cuts_hash != bundle_hash):
        raise ValueError("已绑定运行的 cuts 与 bundle 须使用同一小写 SHA-256")
    rows = {}
    run_model = None
    run_settings = None
    run_replay = None
    shared_fields = (
        "question", "answer", "model", "receipt", "request_sha256",
        "trace", "elapsed_ms", "mood", "cue",
    )
    with path.open(encoding="utf-8") as capture:
        line_number = 0
        for variant in VARIANTS:
            for case in cases:
                case_id = case["id"]
                for turn, reader in enumerate(case["turns"], 1):
                    line_number += 1
                    line = capture.readline()
                    where = f"第 {line_number} 行（{variant}/{case_id}/{turn}）"
                    if not line:
                        raise ValueError(f"{where} 缺失")
                    try:
                        row = json.loads(line, object_pairs_hook=unique_keys)
                    except ValueError as error:
                        raise ValueError(f"{where} 不是有效 JSON") from error
                    expected = {
                        "variant": variant,
                        "case_id": case_id,
                        "mode": case["mode"],
                        "anchor": case["anchor"],
                        "turn": turn,
                        "question": reader["reader"],
                        "cases_sha256": cases_hash,
                        "cuts_sha256": cuts_hash,
                    }
                    if not isinstance(row, dict) or any(
                        row.get(field) != value for field, value in expected.items()
                    ) or type(row["turn"]) is not int:
                        raise ValueError(f"{where} 的题目、顺序或资料校验和不符")
                    if (
                        (bundle_hash is None and "bundle_sha256" in row)
                        or (bundle_hash is not None and row.get("bundle_sha256") != bundle_hash)
                    ):
                        raise ValueError(f"{where} 的审核文件校验和不符")
                    replay = row.get("replay", "")
                    if replay not in ("", "isolated-sql") or (replay and bundle_hash is None):
                        raise ValueError(f"{where} 的回放模式不符")
                    if run_replay is None:
                        run_replay = replay
                    if replay != run_replay:
                        raise ValueError(f"{where} 的回放模式不符")
                    if row.get("error_type") != "":
                        raise ValueError(f"{where} 有失败或阻塞，须保留原始记录供复核")
                    receipt = row.get("receipt")
                    if (
                        not isinstance(receipt, dict)
                        or not isinstance(receipt.get("id"), str) or not receipt["id"].strip()
                        or not isinstance(row.get("model"), str) or not row["model"].strip()
                        or receipt.get("model") != row["model"]
                        or not isinstance(row.get("answer"), str) or not row["answer"].strip()
                        or not is_sha256(row.get("request_sha256"))
                    ):
                        raise ValueError(f"{where} 缺少有效的回答、回执、模型或请求校验和")
                    check_metric(row, "elapsed_ms", where)
                    for field in RECEIPT_METRICS:
                        check_metric(receipt, field, where)
                    settings = receipt.get("settings_sha256", "")
                    if settings != "" and not is_sha256(settings):
                        raise ValueError(f"{where} 的模型设置校验和无效")
                    if run_model is None:
                        run_model, run_settings = row["model"], settings
                    if (row["model"], settings) != (run_model, run_settings):
                        raise ValueError(f"{where} 的模型或设置与首行不一致")
                    reused = (case_id, turn) == ("R03", 1)
                    if (
                        type(row.get("model_calls")) is not int
                        or row["model_calls"] != int(not reused)
                        or (row.get("reused_from") or "") != ("R02" if reused else "")
                    ):
                        raise ValueError(f"{where} 的模型调用数或分叉来源不符")
                    if reused:
                        first = rows[variant, "R02", 1]
                        if any(row.get(field) != first.get(field) for field in shared_fields):
                            raise ValueError(f"{where} 未完整复用 R02 首轮")
                    rows[variant, case_id, turn] = row
        if capture.readline():
            raise ValueError("运行记录超过预期的 240 行")
    return rows, run_model, run_settings or None


def visible_context(case, cuts, rubric):
    anchor = case["anchor"]
    cut = cuts[anchor]
    if case["mode"] == "roleplay":
        evidence = [
            (item["kind"], item["text"]) for item in cut["scene"]["knowledge"]
            if item["kind"] in {"witnessed", "heard", "inferred"}
        ]
        evidence.extend(
            (card["knowledge"], card["text"]) for card in cut["cards"]
            if card["kind"] == "fact" and card["knowledge"] in {"witnessed", "heard", "inferred"}
        )
    else:
        evidence = [("fact", fact) for fact in cut["facts"]]
        evidence.extend(
            (card["kind"], card["text"]) for card in cut["cards"]
            if card["kind"] in {"fact", "reading", "meme"}
        )
    labels = {
        "witnessed": "目击", "heard": "听说", "inferred": "推测",
        "fact": "可见事实", "reading": "解读", "meme": "梗义",
    }
    return {
        "scene": rubric["anchors"][anchor]["stop_after"],
        "evidence": [
            {"kind": labels[kind], "text": source} for kind, source in dict.fromkeys(evidence)
        ],
    }


def private_metadata_values(value):
    if isinstance(value, dict):
        for field, nested in value.items():
            if isinstance(nested, str) and nested and (
                field in PRIVATE_METADATA or field.endswith(("_id", "_sha256", "_hash"))
            ):
                yield nested
                if is_sha256(nested):
                    yield nested[:12]
            elif isinstance(nested, (dict, list)):
                yield from private_metadata_values(nested)
    elif isinstance(value, list):
        for item in value:
            yield from private_metadata_values(item)


def check_public_text(rows, cases, cuts, contexts, model, bundle=None, rubric=None):
    markers = {model, *(case["id"] for case in cases), *cuts}
    markers.update(private_metadata_values(cuts))
    if bundle is not None:
        markers.add(bundle["kind"])
        metadata = {field: value for field, value in bundle.items() if field != "cuts"}
        markers.update(private_metadata_values(metadata))
    if rubric is not None:
        markers.update(private_metadata_values(rubric["anchors"]))
    for row in rows.values():
        receipt_id = row["receipt"]["id"]
        if len(receipt_id) >= 4:
            markers.add(receipt_id)
        if row.get("replay"):
            markers.add(row["replay"])
        digests = (
            row["request_sha256"], row["cases_sha256"], row["cuts_sha256"],
            row.get("bundle_sha256"), row["receipt"].get("settings_sha256"),
        )
        for digest in digests:
            if digest:
                markers.update((digest, digest[:12]))
    tokens = "|".join(re.escape(marker) for marker in sorted(markers) if marker)
    private_value = re.compile(r"(?<![\w-])(?:" + tokens + r")(?![\w-])", re.ASCII | re.IGNORECASE)

    def check(value, where):
        if (
            not isinstance(value, str) or not value.strip()
            or value.strip() in VARIANTS
            or private_value.search(value) or PRIVATE_LABEL.search(value)
        ):
            raise ValueError(f"{where} 的评委可见文本需要保管人检查，可能泄露标识或评分")

    for location, row in rows.items():
        check(row["question"], f"{location} 问句")
        check(row["answer"], f"{location} 回答")
        if row["mode"] == "roleplay" and row.get("cue", "") != "":
            check(row["cue"], f"{location} 动作")
    for case_id, context in contexts.items():
        check(context["scene"], f"{case_id} 场景")
        for item in context["evidence"]:
            check(item["text"], f"{case_id} 可见材料")


def review_turn(left, right):
    turn = {"reader": left["question"], "left": left["answer"], "right": right["answer"]}
    for side, row in (("left", left), ("right", right)):
        if row["mode"] == "roleplay" and row.get("cue"):
            turn[f"{side}_cue"] = row["cue"]
    return turn


def build_packets(cases, cuts, rubric, rows, model, settings, *, bundle=None, prices=None):
    contexts = {case["id"]: visible_context(case, cuts, rubric) for case in cases}
    check_public_text(rows, cases, cuts, contexts, model, bundle, rubric)
    review = []
    key = {}
    random = secrets.SystemRandom()
    for first, second in PAIRS:
        fork_order = random.sample((first, second), 2)
        for case in cases:
            case_id = case["id"]
            left, right = fork_order if case.get("paired_with") else random.sample((first, second), 2)
            code = secrets.token_hex(12)
            key[code] = {"case_id": case_id, "left": left, "right": right}
            review.append({
                "comparison": code,
                "mode": case["mode"],
                **contexts[case_id],
                "turns": [
                    review_turn(rows[left, case_id, turn], rows[right, case_id, turn])
                    for turn in range(1, len(case["turns"]) + 1)
                ],
            })
    random.shuffle(review)
    first_row = next(iter(rows.values()))
    private = {
        "model": model, "settings_sha256": settings, "comparisons": key,
        "scope": "reviewed-local-control" if "bundle_sha256" in first_row else "fixture-control",
        "metrics": summarize(rows, model, prices),
    }
    if "bundle_sha256" in first_row:
        private["bundle_sha256"] = first_row["bundle_sha256"]
    if first_row.get("replay"):
        private["replay"] = first_row["replay"]
    return review, private


def write_packets(review_path, key_path, review, key):
    if review_path.resolve() == key_path.resolve():
        raise ValueError("盲评包和版本对照表需要不同路径")
    created = []
    try:
        for path, payload in ((key_path, key), (review_path, review)):
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            created.append(path)
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                json.dump(payload, output, ensure_ascii=False, indent=2)
                output.write("\n")
    except BaseException:
        for path in created:
            path.unlink()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path, help="运行器生成的单份 JSONL")
    parser.add_argument("review", type=Path, help="评委可见的 JSON，新文件")
    parser.add_argument("key", type=Path, help="独立保管人私存的 JSON，新文件")
    parser.add_argument("--bundle", type=Path, help="本地审核文件")
    parser.add_argument("--bundle-sha256", help="独立保存的本地审核文件小写 SHA-256")
    parser.add_argument("--input-usd-per-million", help="每百万输入 token 的美元单价")
    parser.add_argument("--output-usd-per-million", help="每百万输出 token 的美元单价")
    args = parser.parse_args()
    try:
        cases_file, cases_hash = read_fixture(HERE / "cases.json")
        cuts, cuts_hash, bundle = load_cuts(args.bundle, args.bundle_sha256)
        rubric, _ = read_fixture(HERE / "rubric.json")
        cases = cases_file["development_cases"]
        check_cases(cases)
        rows, model, settings = load_capture(args.capture, cases, cases_hash, cuts_hash, args.bundle_sha256)
        raw_prices = (args.input_usd_per_million, args.output_usd_per_million)
        prices = None
        if any(price is not None for price in raw_prices):
            if any(price is None for price in raw_prices):
                raise ValueError("估算成本须同时提供输入和输出单价")
            prices = tuple(price_per_million(price) for price in raw_prices)
        review, key = build_packets(cases, cuts, rubric, rows, model, settings, bundle=bundle, prices=prices)
        write_packets(args.review, args.key, review, key)
    except (ArithmeticError, OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"导出失败：{error}\n")
    print(f"已验证 {len(rows)} 轮记录并导出 {len(review)} 组四轮对比。")


if __name__ == "__main__":
    main()
