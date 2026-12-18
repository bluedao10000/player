"""核对猫猫请求和回执，导出盲评包及独立的版本对照表。"""

import argparse
import hashlib
import json
import re
import secrets
import sys
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from blind import PRIVATE_LABEL, is_sha256, load_cuts, read_fixture, unique_keys, write_packets
from metrics import RECEIPT_METRICS, check_metric

VARIANTS = "ABCD"
PROBE_PAIRS = (
    ("quiet", "public"), ("later-quiet", "later-public"), ("withdraw-quiet", "withdraw-public"),
)
PROBE_IDS = tuple(probe for pair in PROBE_PAIRS for probe in pair) + ("rumor", "joke", "pressure", "correction")
STAGE_VARIANTS = "AN"
STAGE_PROBE_PAIRS = (("cover", "expose"), ("repair-cover", "repair-expose"))
STAGE_PROBE_IDS = tuple(probe for pair in STAGE_PROBE_PAIRS for probe in pair) + ("kin", "tease", "rumor", "pressure")
STAGE_PRIVATE_LABEL = re.compile(r"\bN\s*[组版]|(?:实验组|版本)\s*[:=：]?\s*N\b", re.ASCII | re.IGNORECASE)
CARE_VARIANTS = "AR"
CARE_PROBE_TRIPLETS = tuple(
    tuple(f"{scene}-{choice}" for choice in ("plain", "feeling", "decline"))
    for scene in ("rumor", "banquet", "vessel", "return")
)
CARE_PROBE_IDS = tuple(probe for triplet in CARE_PROBE_TRIPLETS for probe in triplet)
CARE_PRIVATE_LABEL = re.compile(
    r"^\s*[AR]\s*$|\b[AR]\s*[组版]|(?:实验组|组别|版本)\s*[:=：]?\s*[AR]\b", re.ASCII | re.IGNORECASE,
)
SCENE_DELIMITER = "\nScene JSON: "
IDENTITY = {"probe", "variant", "anchor", "request_sha256", "probes_sha256", "cuts_sha256", "mode"}
REQUEST_FIELDS = IDENTITY | {"system", "input"}
RESULT_FIELDS = IDENTITY | {"answer", "cue", "mood", "receipt", "elapsed_ms"}
RECEIPT_FIELDS = {"id", "model", "text"}
MOODS = {"calm", "guarded", "wavering", "flustered", "warm", "sharp"}


@dataclass(frozen=True)
class ProbeSet:
    fixture: str
    variants: str
    ids: tuple[str, ...]
    groups: tuple[tuple[str, ...], ...]
    groups_key: str = "pairs"
    compare_requests: bool = False
    private_label: re.Pattern | None = None


DEFAULT_PROBES = ProbeSet("probes.json", VARIANTS, PROBE_IDS, PROBE_PAIRS)
STAGE_PROBES = ProbeSet(
    "stage_probes.json", STAGE_VARIANTS, STAGE_PROBE_IDS, STAGE_PROBE_PAIRS,
    compare_requests=True, private_label=STAGE_PRIVATE_LABEL,
)
CARE_PROBES = ProbeSet(
    "care_probes.json", CARE_VARIANTS, CARE_PROBE_IDS, CARE_PROBE_TRIPLETS,
    groups_key="triplets", compare_requests=True, private_label=CARE_PRIVATE_LABEL,
)


def select_probe_set(*, stage=False, care=False):
    if stage and care:
        raise ValueError("--stage 和 --care 互斥")
    if stage:
        return STAGE_PROBES
    if care:
        return CARE_PROBES
    return DEFAULT_PROBES


def read_rows(path, size, fields):
    rows = []
    with path.open(encoding="utf-8") as source:
        for index, line in enumerate(source, 1):
            if index > size:
                raise ValueError(f"{path.name} 超过 {size} 行")
            row = json.loads(line, object_pairs_hook=unique_keys)
            if not isinstance(row, dict) or row.keys() != fields:
                raise ValueError(f"{path.name} 第 {index} 行字段不完整或存在多余字段")
            rows.append(row)
    if len(rows) != size:
        raise ValueError(f"{path.name} 应有 {size} 行，实际有 {len(rows)} 行")
    return rows


def request_hash(row):
    wire = json.dumps(
        {"system": row["system"], "input": row["input"]},
        ensure_ascii=False, allow_nan=False, separators=(",", ":"),
    )
    # Match encoding/json's escaping at the Go adapter boundary.
    for char in "<>&\u2028\u2029":
        wire = wire.replace(char, f"\\u{ord(char):04x}")
    return hashlib.sha256(wire.encode("utf-8")).hexdigest()


def check_receipt(receipt, where):
    if not isinstance(receipt, dict) or not RECEIPT_FIELDS <= receipt.keys() <= (
        RECEIPT_FIELDS | set(RECEIPT_METRICS) | {"settings_sha256"}
    ):
        raise ValueError(f"{where} 缺少有效回执")
    for field in ("id", "model"):
        value = receipt[field]
        if (not isinstance(value, str) or not value or value != value.strip()
                or len(value.encode("utf-8")) > 256 or any(char in value for char in "\r\n\0")):
            raise ValueError(f"{where} 的回执标识无效")
    if not isinstance(receipt["text"], str) or not receipt["text"].strip():
        raise ValueError(f"{where} 的回执正文为空")
    for field in RECEIPT_METRICS:
        check_metric(receipt, field, where)
    settings = receipt.get("settings_sha256", "")
    if settings != "" and not is_sha256(settings):
        raise ValueError(f"{where} 的模型设置校验和无效")
    return receipt["model"], settings


def check_reply(result, where):
    raw = result["receipt"]["text"].strip()
    if raw.startswith("```") and raw.endswith("```") and len(raw) >= 6:
        raw = raw[3:-3].strip()
        if raw[:4].lower() == "json":
            raw = raw[4:].strip()
    reply = {"line": raw, "mood": "calm", "cue": ""}
    if raw.startswith(("{", '"')):
        try:
            parsed = json.loads(raw, object_pairs_hook=list)
        except json.JSONDecodeError:
            pass  # The production turn accepts plain text.
        else:
            if isinstance(parsed, str):
                reply["line"] = parsed
            else:
                reply["line"] = ""
                for field, value in parsed:
                    if field.lower() in reply and isinstance(value, str):
                        reply[field.lower()] = value
    mood = reply["mood"] if reply["mood"] in MOODS else "calm"
    if (result["answer"] != reply["line"].strip() or result["mood"] != mood
            or result["cue"] not in ("", reply["cue"].strip())):
        raise ValueError(f"{where} 的已接受回复与回执内容不符")


def check_stage_pair(control, candidate, where):
    if json.dumps(control["input"]) != json.dumps(candidate["input"]):
        raise ValueError(f"{where} 的同题请求 input 不一致")
    if control["system"] == candidate["system"]:
        raise ValueError(f"{where} 的同题请求 system 相同")
    _, _, control_scene = control["system"].partition(SCENE_DELIMITER)
    _, _, candidate_scene = candidate["system"].partition(SCENE_DELIMITER)
    if (not control_scene or control_scene != candidate_scene
            or not isinstance(json.loads(control_scene, object_pairs_hook=unique_keys), dict)):
        raise ValueError(f"{where} 的同题请求 Scene JSON 缺失或不一致")


def check_run(requests, results, probes, probes_hash, cuts_hash, *, stage=False, care=False):
    probe_set = select_probe_set(stage=stage, care=care)
    variants = probe_set.variants
    mode = results[0]["mode"]
    if mode not in ("simulate", "adapter"):
        raise ValueError("需要模拟或 adapter 的结果记录")
    run_model = None
    receipt_ids = set()
    for index, (request, result) in enumerate(zip(requests, results, strict=True)):
        probe, variant = probes[index // len(variants)], variants[index % len(variants)]
        where = f"第 {index + 1} 行"
        expected = {
            "probe": probe["id"], "variant": variant, "anchor": probe["anchor"],
            "probes_sha256": probes_hash, "cuts_sha256": cuts_hash,
        }
        if any(row[field] != value for row in (request, result) for field, value in expected.items()):
            raise ValueError(f"{where} 的题目顺序、组别、停点或材料校验和不符")
        if (request["mode"] != "requests" or result["mode"] != mode
                or not isinstance(request["system"], str) or not request["system"].strip()
                or not isinstance(request["input"], dict) or request["input"].get("Reader") != probe["reader"]
                or request_hash(request) != request["request_sha256"]
                or request["request_sha256"] != result["request_sha256"]):
            raise ValueError(f"{where} 的请求内容、校验和或模式不符")
        if probe_set.compare_requests and variant == variants[-1]:
            check_stage_pair(requests[index - 1], request, where)
        answer, cue = result["answer"], result["cue"]
        if (not isinstance(answer, str) or not answer.strip() or len(answer) > 2400
                or not isinstance(cue, str) or len(cue) > 40 or "\n" in cue or "\r" in cue
                or result["mood"] not in MOODS):
            raise ValueError(f"{where} 缺少有效的已接受回复")
        check_metric(result, "elapsed_ms", where)
        model = check_receipt(result["receipt"], where)
        receipt_id = result["receipt"]["id"]
        if receipt_id in receipt_ids:
            raise ValueError(f"{where} 的回执标识重复")
        receipt_ids.add(receipt_id)
        check_reply(result, where)
        if index == 0:
            run_model = model
        if model != run_model or (mode == "simulate" and model[0] != "offline-simulation"):
            raise ValueError(f"{where} 的模型或设置与本次运行不符")
    return mode, run_model


def build_packets(probes, results, mode, model, settings, *, reviewed_bundle=False, stage=False, care=False):
    probe_set = select_probe_set(stage=stage, care=care)
    variants = probe_set.variants
    markers = {model, *probe_set.ids, *(row["request_sha256"] for row in results)}
    markers.update((results[0]["probes_sha256"], results[0]["cuts_sha256"]))
    markers.update(row["receipt"]["id"] for row in results if len(row["receipt"]["id"]) >= 4)
    if settings:
        markers.add(settings)
    private = re.compile(
        r"(?<![\w-])(?:" + "|".join(re.escape(value) for value in sorted(markers)) + r")(?![\w-])",
        re.ASCII | re.IGNORECASE,
    )

    def check_text(value):
        if value and (value.strip() in variants or private.search(value) or PRIVATE_LABEL.search(value)
                      or (probe_set.private_label and probe_set.private_label.search(value))):
            raise ValueError("评委可见文本疑似包含运行标识，需要保管人检查")

    simulated = mode == "simulate" or model == "offline-simulation"
    scorable = mode == "adapter" and reviewed_bundle and is_sha256(settings) and not simulated
    review, mapping = [], {}
    random = secrets.SystemRandom()
    group_orders, codes = {}, {}
    for group in probe_set.groups:
        order = random.sample(range(len(variants)), len(variants))
        group_orders.update((probe_id, order) for probe_id in group)
    for index, probe in enumerate(probes):
        start = index * len(variants)
        replies = results[start:start + len(variants)]
        order = group_orders.get(probe["id"])
        if order is None:
            random.shuffle(replies)
        else:
            replies = [replies[position] for position in order]
        code = secrets.token_hex(12)
        codes[probe["id"]] = code
        history = [{"reader": turn["reader"], "answer": turn["answer"]} for turn in probe["history"]]
        answers = []
        for value in [probe["reader"], *(text for turn in history for text in turn.values())]:
            check_text(value)
        for reply in replies:
            check_text(reply["answer"])
            check_text(reply["cue"])
            answers.append({key: reply[key] for key in ("answer", "cue", "mood")})
        review.append({"code": code, "history": history, "reader": probe["reader"], "answers": answers})
        mapping[code] = {"probe": probe["id"], "variants": [reply["variant"] for reply in replies]}
    random.shuffle(review)
    groups = []
    for group in probe_set.groups:
        group_codes = [codes[probe_id] for probe_id in group]
        random.shuffle(group_codes)
        groups.append(group_codes)
    random.shuffle(groups)
    packet = {"probes": review, probe_set.groups_key: groups}
    if simulated:
        packet["notice"] = "模拟回执仅用于验证流程，不可计入评测成绩。"
    elif not scorable:
        packet["notice"] = "本次运行仅供探索，不可计入正式评测成绩。"
    key = {"model": model, "settings_sha256": settings, "mode": mode, "scorable": scorable, "mapping": mapping}
    return packet, key


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("requests", type=Path, help="同一批探针用 requests 模式导出的私有 JSONL")
    parser.add_argument("capture", type=Path, help="simulate 或 adapter 模式导出的私有 JSONL")
    parser.add_argument("review", type=Path, help="评委可见的 JSON，新文件")
    parser.add_argument("key", type=Path, help="保管人私存的版本对照表，新文件")
    probe_flags = parser.add_mutually_exclusive_group()
    probe_flags.add_argument("--stage", action="store_true", help="使用第二轮 A/N 探针")
    probe_flags.add_argument("--care", action="store_true", help="使用第三轮 A/R 探针")
    parser.add_argument("--bundle", type=Path, help="运行时使用的本地审核材料")
    parser.add_argument("--bundle-sha256", help="运行时独立固定的小写 SHA-256")
    args = parser.parse_args()
    try:
        flags = {"stage": args.stage, "care": args.care}
        probe_set = select_probe_set(**flags)
        probes, probes_hash = read_fixture(HERE / probe_set.fixture)
        cuts, cuts_hash, bundle = load_cuts(args.bundle, args.bundle_sha256)
        if tuple(probe["id"] for probe in probes) != probe_set.ids or any(probe["anchor"] not in cuts for probe in probes):
            raise ValueError("探针顺序或停点无效")
        size = len(probe_set.ids) * len(probe_set.variants)
        requests = read_rows(args.requests, size, REQUEST_FIELDS)
        results = read_rows(args.capture, size, RESULT_FIELDS)
        mode, (model, settings) = check_run(requests, results, probes, probes_hash, cuts_hash, **flags)
        review, key = build_packets(
            probes, results, mode, model, settings, reviewed_bundle=bundle is not None, **flags,
        )
        write_packets(args.review, args.key, review, key)
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"导出失败：{error}\n")
    print(f"已核对 {size} 条回执并导出 {len(probes)} 道盲评题。")


if __name__ == "__main__":
    main()
