"""Build the paired, per-question reader audit from immutable Magpie grades and D replay."""
import json
from pathlib import Path

from compare import grades, joint
from grade import CORPUS, HERE, SUITES, VARIANTS

labels = {"pass": "通", "fail": "未通", "unreviewed": "待评"}
suite_names = {"golden": "三部作品黄金题", "acceptance": "《星际牛仔》七问", "regression-v21": "回归题"}
out = HERE / "magpie"


def read(path):
    return json.loads(path.read_text())


def cell(row):
    if row is None:
        return "缺回执"
    if row["status"] != "completed":
        return "运行失败"
    fact, story = grades(row)
    return "/".join(labels[x] for x in (fact, story, joint(row)))


def main():
    by_variant = {}
    for variant in VARIANTS:
        path = HERE / "grades" / "magpie" / (variant + ".json")
        by_variant[variant] = {r["case"]: r for r in read(path)} if path.exists() else {}
    trace = out / "D" / "replay.json"
    records = {r["id"]: r for r in read(trace)["cases"]} if trace.exists() else {}
    lines = ["# 火山 DeepSeek V4.1 Flash 逐题对照", "",
             "每个单元格依次给出事实、故事和独立评阅联合判定。故事通过要求两次独立读稿均通过，联合通过还要求自动引用与范围检查通过。D 的末列取自实际交付路径的冷重放。有限输出和无正文答复均单列。", ""]
    for suite in SUITES:
        cases = read(CORPUS / (suite + ".json"))
        lines += ["## " + suite_names[suite], "", "| 题号与原问 | A | B | C | D | E | F | D 实际交付 |",
                  "| --- | --- | --- | --- | --- | --- | --- | --- |"]
        for case in cases:
            case_id = case["id"]
            record = records.get(case_id, {})
            status = by_variant["D"].get(case_id, {}).get("answerStatus")
            if status in ("full", "limited", "gap"):
                delivery = {"full": "完整回答", "limited": "有限回答", "gap": "无可交付正文"}[status]
            elif record.get("replayed"):
                if record["returnedParts"] == 0:
                    delivery = "资料缺口"
                elif record["limited"]:
                    delivery = "有限回答"
                elif record["fact"] and record["story"] and record["readback"] == "exact":
                    delivery = "双轨通过"
                else:
                    delivery = "需复核"
            else:
                delivery = "无七阶段终态"
            question = case["question"].replace("|", "｜").replace("\n", " ")
            results = [cell(by_variant[v].get(case_id)) for v in VARIANTS]
            lines.append("| " + " | ".join([case_id + " · " + question, *results, delivery]) + " |")
        lines += ["", "### D 的独立评语", ""]
        for case in cases:
            row = by_variant["D"].get(case["id"])
            if not row:
                continue
            lines += ["**" + case["id"] + "**", ""]
            for track, name in (("fact", "事实"), ("story", "读稿一"), ("story-cross", "读稿二")):
                vote = row["review"].get(track)
                if vote:
                    lines.append("- " + name + "（" + labels[vote["grade"]] + "） · " + vote["reason"])
            lines += [""]
    (out / "case-comparison.md").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
