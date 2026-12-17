"""Validate a development capture and prepare a blinded review packet."""

import argparse
import hashlib
import json
import os
import re
import secrets
from collections import Counter
from pathlib import Path


HERE = Path(__file__).resolve().parent
VARIANTS = ("A", "B", "C", "D", "E")
MODES = {"roleplay", "companion"}
PAIRS = ("AB", "BC", "CD", "DE", "AC", "AD", "AE")
SHA256 = re.compile(r"[0-9a-f]{64}")
PRIVATE_LABEL = re.compile(
    r"""\b(?:variant|model|case_id|receipt|scores?|settings_sha256)["']?\s*[:=：]"""
    r"|\b[A-E]\s*[组版]"
    r"|(?:实验组|版本)\s*[:=：]?\s*[A-E]\b"
    r"|(?:评分|得分)\s*[:=：]\s*\d",
    re.IGNORECASE,
)


def read_fixture(path):
    raw = path.read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def is_sha256(value):
    return isinstance(value, str) and SHA256.fullmatch(value) is not None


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


def load_capture(path, cases, cases_hash, cuts_hash):
    rows = {}
    run_model = None
    run_settings = None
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
                        row = json.loads(line)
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


def check_public_text(rows, cases, cuts, contexts, model):
    markers = {model, *(case["id"] for case in cases), *cuts}
    for cut in cuts.values():
        markers.update(card["id"] for card in cut["cards"])
        markers.update((cut["scene"]["id"], cut["source"]))
    for row in rows.values():
        receipt_id = row["receipt"]["id"]
        if len(receipt_id) >= 4:
            markers.add(receipt_id)
        markers.update(row[key] for key in ("request_sha256", "cases_sha256", "cuts_sha256"))
        markers.add(row["request_sha256"][:12])
        if row["receipt"].get("settings_sha256"):
            markers.add(row["receipt"]["settings_sha256"])
    tokens = "|".join(re.escape(marker) for marker in sorted(markers) if marker)
    private_value = re.compile(r"(?<![\w-])(?:" + tokens + r")(?![\w-])", re.ASCII)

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


def build_packets(cases, cuts, rubric, rows, model, settings):
    contexts = {case["id"]: visible_context(case, cuts, rubric) for case in cases}
    check_public_text(rows, cases, cuts, contexts, model)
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
    return review, {"model": model, "settings_sha256": settings, "comparisons": key}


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
    args = parser.parse_args()
    try:
        cases_file, cases_hash = read_fixture(HERE / "cases.json")
        cuts, cuts_hash = read_fixture(HERE / "cuts.json")
        rubric, _ = read_fixture(HERE / "rubric.json")
        cases = cases_file["development_cases"]
        check_cases(cases)
        rows, model, settings = load_capture(args.capture, cases, cases_hash, cuts_hash)
        review, key = build_packets(cases, cuts, rubric, rows, model, settings)
        write_packets(args.review, args.key, review, key)
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"导出失败：{error}\n")
    print(f"已验证 {len(rows)} 轮记录并导出 {len(review)} 组四轮对比。")


if __name__ == "__main__":
    main()
