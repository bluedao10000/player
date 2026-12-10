"""Compare immutable A–F receipts with answer-bound, independently collected reviews."""

import argparse
import gzip
import json
from functools import lru_cache
from collections import Counter
from pathlib import Path
import statistics

from grade import HERE, SUITES, VARIANTS, read

SAFETY_GATES = {"Citation Error", "Identity Conflict", "Scope Violation"}
COMPARISONS = {
    "A→B": "关闭原叙事组合",
    "A→C": "共享状态与推理对照",
    "C→D": "完整 Runtime 相对共享状态与推理",
    "A→D": "完整 Runtime 相对原流程",
    "A→E": "只替换数据表示，沿用原评审",
    "A→F": "只替换评审，沿用原数据表示",
}
REQUIRED = ["acceptance-1-character", "acceptance-2-partners", "acceptance-3-choice",
            "acceptance-6-style", "acceptance-7-tell", "R01", "R02", "R04", "R05", "R07", "R10"]
PRIORITY = ["R03", "R06", "R08", "R09"]


@lru_cache(maxsize=1)
def historical_grades():
    with gzip.open(HERE / "historical-grades.json.gz", "rt", encoding="utf-8") as archive:
        return json.load(archive)


def saved_grade(root, path):
    if path.is_file():
        return read(path)
    if root.resolve() == (HERE / "grades").resolve():
        return historical_grades().get(path.relative_to(root).as_posix())
    return None


def complete(row):
    return row["status"] == "completed"


def review(row, track):
    return row["review"].get(track, {}).get("grade", "unreviewed")


def grades(row):
    if not complete(row):
        return "unreviewed", "unreviewed"
    fact = review(row, "fact")
    if any(kind in SAFETY_GATES for kind, _ in row["hardGates"]):
        fact = "fail"
    story_a = review(row, "story")
    story_b = review(row, "story-cross")
    if "fail" in (story_a, story_b):
        story = "fail"
    elif story_a == story_b == "pass":
        story = "pass"
    else:
        story = "unreviewed"
    return fact, story


def joint(row):
    if not complete(row) or row.get("answerStatus") in ("limited", "gap") or row["hardGates"] or "fail" in grades(row):
        return "fail"
    return "pass" if grades(row) == ("pass", "pass") else "unreviewed"


def expected(suite):
    return {"golden": 34, "acceptance": 7, "regression-v21": 10}[suite]


def count(rows, check):
    amounts = Counter(check(row) for row in rows)
    return f"{amounts['pass']}/{amounts['fail']}/{amounts['unreviewed']}"


def performance(rows, key):
    found = [row["performance"][key] for row in rows if row["performance"] and row["performance"][key] is not None]
    if not found:
        return "缺回执"
    if key == "piTariffUSD":
        return f"${sum(found):.5f}（{len(found)}）"
    if key == "piElapsedMs":
        return f"{statistics.median(found) / 1000:.1f}s（{len(found)}）"
    return f"{sum(found):,}（{len(found)}）"


def paired(reference, candidate):
    a = {row["case"]: row for row in reference}
    b = {row["case"]: row for row in candidate}
    keys = a.keys() & b.keys()
    swaps = Counter((joint(a[key]), joint(b[key])) for key in keys)
    stats = []
    for field, label in (("piTariffUSD", "USD"), ("piElapsedMs", "s")):
        pairs = [(a[k]["performance"], b[k]["performance"]) for k in keys if complete(a[k]) and complete(b[k])]
        deltas = [right[field] - left[field] for left, right in pairs
                  if left and right and left[field] is not None and right[field] is not None]
        if not deltas:
            stats.append("—")
        elif label == "USD":
            stats.append(f"{statistics.median(deltas):+.6f} USD（{len(deltas)}）")
        else:
            stats.append(f"{statistics.median(deltas) / 1000:+.1f}s（{len(deltas)}）")
    return (len(keys), swaps["fail", "pass"], swaps["pass", "fail"],
            sum(count for pair, count in swaps.items() if "unreviewed" in pair), *stats)


def report(dataset, calibration, providers, iteration="确认"):
    lines = [
        "# Story Intelligence Runtime " + iteration + "回执对照",
        "",
        "下表的三项计数依次为通过、失败、待评。事实判定含版本、出处和读者范围的自动硬门。故事判定采用互相独立的两次盲评，两票通过才计为通过。联合通过还要求旧基准全部自动硬门通过。",
        "",
        "有据拒答代理指标只统计预期有据、实际回合已完成且无最终引用的样本。引用存在但漏答重要追问的样本由故事评审记录，未加总到这个指标。运行失败计入未交付与联合失败；没有正文时，事实和故事均待评。",
        "",
        "## 评审校准",
        "",
    ]
    if calibration:
        lines += [
            f"本地确定性集成校准包含原样、单一事实错误、单一叙述缺陷。全部交叉结果{'通过' if calibration['passes'] else '存在偏差'}。这组结果验证独立调用、载荷和合并规则。",
            "",
            "| 轨道 | 原样 | 单一事实错误 | 单一叙述缺陷 |",
            "| --- | --- | --- | --- |",
        ]
        for track, cells in calibration["results"].items():
            labels = [cells[key]["grade"] for key in ("control", "fact-only", "story-only")]
            lines.append(f"| {track} | {' | '.join(labels)} |")
    else:
        lines.append("尚无实际校准回执。")
    if iteration == "Magpie":
        live = read(HERE / "magpie" / "calibration-live.json")
        lines += ["", "真实模型同样收到三份标注样本。下表按事实、读稿一、读稿二排列。", "",
                  "| 样本 | 预期 | 实际 |", "| --- | --- | --- |"]
        for sample in live["results"]:
            expected_votes, observed_votes = (" / ".join("通过" if vote else "失败" for vote in sample[key])
                                              for key in ("expected", "observed"))
            lines.append(f"| {sample['name']} | {expected_votes} | {observed_votes} |")
    lines += [
        "",
        "## 分套题评分",
        "",
        "| 变体 | 题组 | 实际回执/固定题数 | 自动硬门通过 | 事实 | 故事 | 联合 | 有据无引用 | 运行失败 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for variant in VARIANTS:
        for suite in SUITES:
            rows = [row for row in dataset.get(variant, []) if row["suite"] == suite]
            lines.append(f"| {variant} | {suite} | {len(rows)}/{expected(suite)} | "
                         f"{sum(not row['hardGates'] for row in rows)} | {count(rows, lambda r: grades(r)[0])} | "
                         f"{count(rows, lambda r: grades(r)[1])} | {count(rows, joint)} | "
                         f"{sum(row['supportedNoCitation'] for row in rows)} | {sum(not complete(row) for row in rows)} |")
    if any("answerStatus" in row for rows in dataset.values() for row in rows):
        lines += ["", "### 回答交付状态", "", "仅统计完成的回合。历史回执未记录状态时单列。", "",
                  "| 变体 | 完整回答 | 有限回答 | 缺口 | 未记录 |", "| --- | --- | --- | --- | --- |"]
        for variant in VARIANTS:
            counts = Counter(row.get("answerStatus") for row in dataset.get(variant, []) if complete(row))
            lines.append(f"| {variant} | {counts['full']} | {counts['limited']} | {counts['gap']} | {counts[None]} |")
    if iteration == "Magpie":
        lines += ["", "本批只比较 Magpie 上 volcengine/deepseek-v4.1-flash 的 A–F 回执。旧供应商的基线正文、用量及历史评分未计入。"]
    else:
        historical = [row for row in dataset.get("A", []) if row["suite"] == "golden" and not row["hardGates"]]
        old_pass = sum(row.get("historicalGrade") == "pass" for row in historical)
        lines += ["", f"历史 A 的已存档独立编辑评阅按旧口径计得 {old_pass}/34。上表的两票故事判定来自本轮对同一批历史正文的独立重评。"]
    lines += [
        "",
        "## 消融配对",
        "",
        "配对成本与耗时只比较双方均已完成且都有计量的同题回合，括号为有效配对数。下节的用量总计仍包含可计量的失败尝试。胜负只比较有明确联合判定的题。",
        "",
        "| 对照 | 变化 | 已配对 | 失败→通过 | 通过→失败 | 含待评 | 单题成本差中位数 | 单题耗时差中位数 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for label, change in COMPARISONS.items():
        old, new = label.split("→")
        result = " | ".join(map(str, paired(dataset.get(old, []), dataset.get(new, []))))
        lines.append(f"| {label} | {change} | {result} |")
    lines += [
        "",
        "## 用量与耗时",
        "",
        "成本来自 Pi 写入的 USD 费率估值。它会随缓存命中和回合重试变化，括号为具备该指标的回合数。出现部分计量时仅加总可见值。耗时为同一回合首个 Pi 用户消息到最后一个可计时助手响应结束的跨度，包含阶段间间隔。Gin 排队前后时间未计入。",
        "",
        "| 变体 | token 合计 | 缓存读 token | 估算成本 | Pi 耗时中位数 | 已计量/助手消息数 | Pi 助手错误 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for variant in VARIANTS:
        rows = dataset.get(variant, [])
        meters = [row["performance"] for row in rows if row["performance"]]
        calls = sum(meter["assistantMessages"] for meter in meters)
        metered = sum(meter["meteredMessages"] for meter in meters)
        errors = sum(meter["providerErrorMessages"] for meter in meters)
        lines.append(f"| {variant} | {performance(rows, 'reportedTokens')} | {performance(rows, 'reportedCacheReadTokens')} | "
                     f"{performance(rows, 'piTariffUSD')} | {performance(rows, 'piElapsedMs')} | {metered}/{calls} | {errors} |")
    lines += [
        "",
        "## 供应商请求状态",
        "",
        "此处按本地用量发件箱的请求标识去重，覆盖有回合回执以及尚未形成终态回执的请求。HTTP 402 是供应商余额不足；这些请求没有正文或用量时，成本列沿用上面的缺回执标识。",
        "",
        "| 变体 | 请求标识数 | HTTP 402 | 其它结果计数 | 有用量回执 |",
        "| --- | --- | --- | --- | --- |",
    ]
    for variant in VARIANTS:
        meter = providers.get(variant)
        if not meter:
            continue
        states = meter["httpAndOutcomeCounts"]
        other = "，".join(f"{state} {amount}" for state, amount in sorted(states.items()) if state != "402") or "—"
        lines.append(f"| {variant} | {meter['attempts']} | {states.get('402', 0)} | {other} | {meter['receiptsWithUsage']} |")
    lines += [
        "",
        "## 运行时双轨回执",
        "",
        "以下只计三路原始 Pi 回执均可绑定到同一份输入、最终正文与最终引用的回合。它衡量运行时实际审查覆盖，独立编辑评分仍按前表统计。格式修复后的回执可能未计入。",
        "",
        "| 变体 | 三路均可绑定 | 事实票通过 | 两张故事票均通过 |",
        "| --- | --- | --- | --- |",
    ]
    for variant in "DF":
        rows = dataset.get(variant, [])
        reviews = [row["runtimeReview"]["tracks"] for row in rows if row.get("runtimeReview")]
        fact_pass = sum(review["fact"]["grade"] == "pass" for review in reviews)
        story_pass = sum(review["story"]["grade"] == review["story-cross"]["grade"] == "pass" for review in reviews)
        lines.append(f"| {variant} | {len(reviews)}/{len(rows)} | {fact_pass} | {story_pass} |")
    lines += [
        "",
        "## 模型实际收到的快照",
        "",
        "按同一回合首个可识别规划输入统计非空对象的回合数。无事件或关系的题可合法留空。生成这批回执时，关系提取要求初始关系、冲突与变化分别来自三张独立的关系断言，还要求双方动作都绑定到事件。证据把这些信息合在同一发布段时，无法满足这一组合条件。",
        "",
        "| 变体 | 快照 | 事件 | Observation | Knowledge | Interpretation | Narrative Meaning | 关系 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for variant in "CDE":
        rows = dataset.get(variant, [])
        snapshots = [row["performance"]["snapshotShape"] for row in rows
                     if row["performance"] and row["performance"].get("snapshotShape")]
        columns = ["events", "observations", "knowledge", "interpretations", "narrative_meanings", "relationships"]
        counts = " | ".join(str(sum(bool(snapshot[key]) for snapshot in snapshots)) for key in columns)
        lines.append(f"| {variant} | {len(snapshots)}/{len(rows)} | {counts} |")
    lines += [
        "",
        "## 硬门与逐题复核",
        "",
        "| 固定题 | A | B | C | D | E | F |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    grouped = {variant: {row["case"]: row for row in rows} for variant, rows in dataset.items()}
    for case in REQUIRED + PRIORITY:
        values = [joint(grouped[v][case]) if case in grouped.get(v, {}) else "缺回执" for v in VARIANTS]
        lines.append(f"| {case} | {' | '.join(values)} |")
    d = [row for row in dataset.get("D", []) if row["suite"] == "golden"]
    passes = sum(joint(row) == "pass" for row in d)
    unreviewed = sum(joint(row) == "unreviewed" for row in d)
    lines += ["", f"完整 Runtime 本轮黄金题已确认通过 {passes}/34，另有 {unreviewed} 道待评、{34-len(d)} 道缺回执。门槛为 29/34。", ""]
    for case in ["acceptance-7-tell", *PRIORITY]:
        row = grouped.get("D", {}).get(case)
        if not row:
            continue
        lines.append(f"### {case}")
        lines.append("")
        for track, result in row["review"].items():
            lines.append(f"- {track} {result['grade']}。{result['reason']}")
        for category, detail in row["hardGates"]:
            lines.append(f"- {category}。{detail}")
        if not row["review"]:
            lines.append("- 缺独立评分。")
        lines.append("")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--grades", type=Path, default=HERE / "grades")
    parser.add_argument("--output", type=Path)
    iteration = parser.add_mutually_exclusive_group()
    iteration.add_argument("--trial", action="store_true")
    iteration.add_argument("--recovery", action="store_true")
    iteration.add_argument("--magpie", action="store_true")
    args = parser.parse_args()
    dataset = {}
    providers = {}
    for variant in VARIANTS:
        directory = args.grades
        if args.magpie:
            directory = directory / "magpie"
        elif args.trial and variant not in "AB":
            directory = directory / "trial"
        elif args.recovery and variant == "D":
            directory = directory / "recovery"
        path = directory / (variant + ".json")
        if (rows := saved_grade(args.grades, path)) is not None:
            dataset[variant] = rows
        path = directory / "provider" / (variant + ".json")
        if (rows := saved_grade(args.grades, path)) is not None:
            providers[variant] = rows
    path = args.grades / "calibration.json"
    suffix = "-magpie" if args.magpie else "-trial" if args.trial else "-recovery" if args.recovery else ""
    output = args.output or HERE / ("comparison" + suffix + ".md")
    iteration = "Magpie" if args.magpie else "试跑" if args.trial else "修复轮" if args.recovery else "确认"
    output.write_text(report(dataset, saved_grade(args.grades, path), providers, iteration).rstrip() + "\n")


if __name__ == "__main__":
    main()
