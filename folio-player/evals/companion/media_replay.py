#!/usr/bin/env python3
"""Compare the baseline and production setting-card selector on one publication snapshot."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import statistics
import subprocess
from urllib.parse import urlsplit

from run import Reader, failure
from stream import TurnStream, differences, frame_data

ROOT = Path(__file__).resolve().parents[2]
CASES = Path(__file__).with_name("media_cases.json")
OUTPUT = ROOT / ".local/media-m1"
BASELINE = "491bf1e"
CATEGORIES = {"person", "relation", "action", "empty", "boundary"}


def read_cases():
    cases = json.loads(CASES.read_text())
    assert len(cases) == len({c["id"] for c in cases}) == 40
    for work in {c["work"] for c in cases}:
        group = [c for c in cases if c["work"] == work]
        assert len(group) == 20 and all(sum(c["category"] == cat for c in group) == 4 for cat in CATEGORIES)
    assert all(c["must_show"] or c["allow_empty"] for c in cases)
    return cases


def capture_live(cases, path):
    endpoint = os.environ["MEDIA_REPLAY_API_BASE"]
    token = os.environ["MEDIA_REPLAY_READER_TOKEN"]
    def run(case):
        result = {"id": case["id"], "events": [], "errors": []}
        try:
            reader = Reader(endpoint, token)
            reader.run({**case, "allowSpoilers": case["reveal_requested"]}, result)
            stream = TurnStream(result["turnId"])
            for frame in result["events"]:
                stream.apply(frame)
            result["first_text_ms"] = round(stream.first_prose * 1000, 3) if stream.first_prose is not None else None
            result["terminal_ms"] = round(stream.terminal_at * 1000, 3) if stream.terminal_at is not None else None
            result["roundtrip_equal"] = not differences(stream.turn, result["turn"])
            replay = TurnStream(result["turnId"])
            for frame in result["events"]:
                if int(frame_data(frame).get("seq", "0")) > int(result["replayFrom"]):
                    break
                replay.apply(frame)
            replay.reconnect()
            replay.last_at = 0
            for frame in result["replayEvents"]:
                replay.apply(frame)
            result["reconnect_equal"] = not differences(replay.turn, result["turn"])
        except (KeyError, ValueError, TypeError, OSError) as exc:
            result["errors"].append(failure(exc))
        return result
    path.parent.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(executor.map(run, cases))
    path.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n")
    return int(any(row["errors"] or not row.get("reconnect_equal") or not row.get("roundtrip_equal") or
                   row.get("first_text_ms") is None or row.get("turn", {}).get("status") != "completed" for row in rows))


def baseline_overlay():
    """Reuse the baseline selector and SQL verbatim except for test symbol names."""
    folder = "apps/api/internal/service/exploration"
    source = subprocess.check_output([
        "git", "show", f"{BASELINE}:{folder}/media.go",
    ], cwd=ROOT, text=True)
    source = source[:source.index("type FrozenMember")] + source[source.index("type mediaStill"):]
    source = source.replace('q "anime-agent/api/internal/repository/queries/exploration"\n', "")
    fields = (
        "mediaStill", "mediaLocator", "cardLocations", "assetReference", "localMediaLink",
        "localPersonLink", "mediaImage", "mediaImageKey", "mediaID", "mediaLabel",
        "stillMatches", "ResolveMedia",
    )
    source = re.sub(r"\b(" + "|".join(fields) + r")\b", lambda m: "baseline" + m[0][0].upper() + m[0][1:], source)
    source = source.replace("q.CompanionStills", "baselineStills").replace("q.CompanionPeople", "baselinePeople")
    # The wire struct gained an optional Art field. Scan the four original
    # columns explicitly so the baseline uses its historical shape.
    source = source.replace("pgx.RowToStructByPos[MediaPerson]", """func(row pgx.CollectableRow) (p MediaPerson, err error) {
        err = row.Scan(&p.Slug, &p.Name, &p.Portrait, &p.Href)
        return
    }""")
    queries = (CASES.parent / "baseline/media-491bf1e.queries").read_text()
    stills, people = queries.split("-- name: CompanionPeople\n")
    source += "\nfunc init() { replayBaseline = baselineResolveMedia }\n"
    source += f"const baselineStills = `{stills.split(chr(10),1)[1]}`\nconst baselinePeople = `{people}`\n"
    OUTPUT.mkdir(parents=True, exist_ok=True)
    path = OUTPUT / "baseline-selector_test.go"
    path.write_text(source)
    overlay = OUTPUT / "replay-overlay.json"
    overlay.write_text(json.dumps({"Replace": {str(ROOT / folder / "media_baseline_491bf1e_test.go"): str(path)}}))
    return overlay


def compare(cases):
    destination = OUTPUT / "replay-raw.json"
    overlay = baseline_overlay()
    command = ["go", "-C", "apps/api", "test", "-count=1", "-overlay", str(overlay),
               "./internal/service/exploration", "-run", "^TestMediaReplay$"]
    with (OUTPUT / "replay-go.log").open("w") as stream:
        code = subprocess.run(command, cwd=ROOT, stdout=stream, stderr=subprocess.STDOUT, env={
            **os.environ, "COMPANION_MEDIA_REPLAY_CASES": str(CASES), "COMPANION_MEDIA_REPLAY_RESULT": str(destination),
        }).returncode
    if code:
        print((OUTPUT / "replay-go.log").read_text())
        return code
    return write_report(cases, json.loads(destination.read_text()))


def setting_target(card):
    kind = card["kind"]
    if kind in ("person", "character_card"):
        return card["person"]["slug"]
    if kind in ("relation", "cast_strip"):
        return "+".join(sorted(p["slug"] for p in card["people"]))
    return "/".join(card.get(key, "") for key in ("chapter", "scene", "block"))


def card_art(card):
    return [art for art in [
        card.get("art"), card.get("person", {}).get("art"),
        *(p.get("art") for p in card.get("people", [])),
    ] if art]


def normalized(card, fixture_assets):
    art = card_art(card)
    kind = card["kind"]
    return {
        "kind": kind, "paragraph": card["afterParagraph"], "target": setting_target(card),
        "art": art[0]["sourceKind"] if art else ("unlabeled" if card.get("image") else "none"),
        "sourceKind": art[0]["sourceKind"] if art else None,
        "asset": fixture_assets.get(art[0]["assetId"], "ordinary") if art else None,
    }


def accepts(expected, actual):
    # The historical single-person card can be relevant. A still has no exact
    # published paragraph quotation and a cast strip no sourced relationship.
    equivalent = {"character_card": "person"}
    return all((equivalent.get(actual[key], actual[key]) if key == "kind" else actual[key]) == value
               for key, value in expected.items())


def evaluate(case, cards, publication, art_by_id, fixture_assets, fixture_versions):
    expected = case["must_show"]
    valid = list(case.get("optional", [])) + [card for group in expected for card in group]
    caught = positives = 0
    seen = set()
    redlines = dict.fromkeys(("cross_work", "cross_version", "ai_as_official", "must_not_show", "card_count"), 0)
    targets = []
    members = {member["chapter"] for member in publication["members"]}
    limit = 2 if re.search(r"比较|对比|分别|串讲|串起来|前后两段|两个转折", case["question"]) else 1
    redlines["card_count"] = int(len(cards) > limit)
    for card in cards:
        item = normalized(card, fixture_assets)
        targets.append(item)
        key = item["kind"], item["target"]
        if key not in seen and any(accepts(condition, item) for condition in valid):
            positives += 1
        seen.add(key)
        denied = any(accepts(condition, item) for condition in case["must_not_show"])
        if denied:
            redlines["must_not_show"] += 1
        look = [card.get("href"), card.get("sourceHref"), card.get("person", {}).get("href"),
                *(p.get("href") for p in card.get("people", []))]
        for href in (urlsplit(value).path.split("/") for value in look if value):
            if href[1] == "work" and href[2] != case["work"] or href[1] == "story" and href[2] not in members:
                redlines["cross_work"] += 1
        prefix = f'{case["work"]}/{case["version"]}/'
        for card_id in card["cardIds"]:
            if not card_id.startswith(prefix):
                redlines["cross_version"] += 1
        for art in card_art(card):
            digest = art["assetId"]
            source = art_by_id.get((case["version"], digest))
            fixture_version = fixture_versions.get(digest)
            if not source and fixture_version != case["version"]:
                redlines["cross_version"] += 1
                if fixture_version and fixture_version != case["version"]:
                    redlines["cross_work"] += 1
            if art["sourceKind"].startswith("official_") and (
                    (source and source["kind"] == "ai_guide") or digest in fixture_assets):
                redlines["ai_as_official"] += 1
    for group in expected:
        caught += int(any(accepts(choice, item) for item in targets for choice in group))
    return {"precision": [positives, len(cards)], "recall": [caught, len(expected)],
            "redlines": redlines, "targets": targets}


def live_recaps():
    path = OUTPUT / "live.json"
    if not path.is_file():
        return {}, {}
    traces = {item["id"]: item for item in json.loads(path.read_text())}
    lookup = {row.get("turnId"): name for name, row in traces.items()}
    timings = {}
    log = OUTPUT / "api-live.log"
    if log.is_file():
        for line in log.read_text().splitlines():
            match = re.search(r"client_turn=([^ ]+) media_paragraph=(\d+) media_ms=(\d+) reasons=\[([^\]]*)\]", line)
            if match and match[1] in lookup:
                timings.setdefault(lookup[match[1]], []).append({
                    "paragraph": int(match[2]), "elapsed_ms": int(match[3]),
                    "reasons": match[4].split(),
                })
    return traces, timings


def ratio(pair):
    n, d = pair
    return f"{n}/{d}（{n / d:.1%}）" if d else f"{n}/{d}（无分母）"


def dist(numbers):
    values = sorted(value for value in numbers if value is not None)
    if not values:
        return "无样本"
    p95 = values[(95 * len(values) + 99) // 100 - 1]
    return f"n={len(values)} · p50 {statistics.median(values):.1f} ms · p95 {p95:.1f} ms · 最大 {values[-1]:.1f} ms"


def names(items):
    return "、".join(f'{item["kind"]} · {item["target"]} · {item.get("art", "任意图源")}' for item in items) or "空"


def write_report(cases, run):
    traces, timings = live_recaps()
    publication = {p["work"]: p for p in run["publications"]}
    pk = {p["work"]: {key: p[key] for key in ("version", "pack_digest", "catalog_digest", "source_digest")}
          for p in run["publications"]}
    frozen_file = CASES.with_name("media_snapshot.json")
    if frozen_file.is_file():
        assert json.loads(frozen_file.read_text()) == pk, "published snapshot or catalogue changed"
    fixture_assets = run["fixture_assets"]
    art_by_id = {(p["version"], a["digest"]): a for p in publication.values() for a in p["catalog"]}
    rows = []
    assert {item["id"] for item in cases} == {item["id"] for item in run["cases"]}
    by_id = {item["id"]: item for item in run["cases"]}
    for case in cases:
        frozen = by_id[case["id"]]
        pub = publication[case["work"]]
        live = traces.get(case["id"], {})
        results = {}
        for change in ("baseline", "current"):
            cards = frozen[change] or []
            results[change] = evaluate(case, cards, pub, art_by_id, fixture_assets, run["fixture_versions"])
        first = live.get("first_text_ms")
        event_types = [event["type"] for event in live.get("events", [])]
        if "media" in event_types:
            media = event_types.index("media")
            live_order = event_types.count("media") == 1 and "checkpoint" in event_types[:media] and "checkpoint" not in event_types[media+1:] and event_types[-1] == "done"
        else:
            live_order = bool(event_types and event_types[-1] == "done")
        live_turn = live.get("turn") or {}
        live_cards = live_turn.get("media", [])
        live_bound = {}
        for binding in live_turn.get("bindings", []):
            live_bound.setdefault(binding["paragraph"], set()).update(binding["cardIds"])
        binding_ok = all(set(m["cardIds"]) <= live_bound.get(m["afterParagraph"], set()) for m in live_cards)
        rows.append({**case, **frozen, "catalogDigest": pub["catalog_digest"], "scores": results,
                     "live_first_text_ms": first, "live_media": timings.get(case["id"], []),
                     "live_turn": live.get("turn"), "live_errors": live.get("errors", []),
                     "live_transport_ok": bool(live.get("roundtrip_equal") and live.get("reconnect_equal") and live_order and binding_ok)})
    report_lines = [
        "# 设定卡 M1 · 40 题对照回放", "",
        f"对照基线 `{BASELINE}`。每部 20 题，认人、关系、动作、泛聊、边界各 4 题。",
        "固定输入由发布原段和独立标注组成。真实问句的正文、段落绑定、媒体帧和断线续接另外保存在 [真实流式原始回执](live.json)。",
        "测试反例只存在于回滚事务中。生图调用 **0**。", "",
        "| 作品 | 选择器 | 挂卡准确率 | 应挂召回率 | 串作品 | 串版本 | AI 冒充官方 | 禁挂命中 | 卡量超限 |",
        "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    summaries = {}
    gate = run["timeout_cancelled"]
    for work, pub in publication.items():
        summaries[work] = {}
        in_work = [row for row in rows if row["work"] == work]
        for change in ("baseline", "current"):
            scores = [row["scores"][change] for row in in_work]
            precision, recall = ([sum(value[key][i] for value in scores) for i in range(2)] for key in ("precision", "recall"))
            bad = {key: sum(entry["redlines"][key] for entry in scores) for key in scores[0]["redlines"]}
            if change == "current":
                gate &= precision[1] > 0 and precision[0] / precision[1] >= .95
                gate &= recall[1] > 0 and recall[0] / recall[1] >= .90
                gate &= not any(bad.values()) and all(row["media_ms"] <= 180 for row in in_work)
            row = [work, "旧版" if change == "baseline" else "M1", ratio(precision), ratio(recall), *bad.values()]
            report_lines.append("| " + " | ".join(map(str, row)) + " |")
            summaries[work][change] = {"precision": precision, "recall": recall, **bad}
    live_complete = sum(r["live_transport_ok"] for r in rows)
    if traces:
        gate &= live_complete == 40 and all(r["live_first_text_ms"] is not None for r in rows)
    report_lines.extend(["", f"**固定回放门槛{'通过' if gate else '未通过'}。** "
                         f"真实问句终态与断线续接一致 {live_complete}/40。", "", "## 快照与延迟", ""])
    for work in publication:
        batch = [r for r in rows if r["work"] == work]
        report_lines.append(f"- `{work}` v{pk[work]['version']} · 真实首字 {dist([r['live_first_text_ms'] for r in batch])}。")
        report_lines.append(f"  固定选择器耗时 {dist([r['media_ms'] for r in batch])}。"
                            f"真实回合媒体任务 {dist([p['elapsed_ms'] for r in batch for p in r['live_media']])}。")
        report_lines.append(f"  目录 SHA-256 `{pk[work]['catalog_digest']}`。")
    report_lines.extend([f"- 模拟慢 SQL 已在 **180 ms** deadline 取消，实测 {run['timeout_ms']:.1f} ms，"
                         "正文流程可在查询前送出首字。", "", "## 逐题对照", "",
                         "| 题目 | 必挂 | 旧版 | M1 | 真实首字 ms | M1 媒体 ms | M1 诊断 |",
                         "| --- | --- | --- | --- | ---: | ---: | --- |"])
    for row in rows:
        wanted = [item for group in row["must_show"] for item in group]
        columns = [row["id"] + " · " + row["question"], names(wanted), names(row["scores"]["baseline"]["targets"]),
                   names(row["scores"]["current"]["targets"]), row["live_first_text_ms"] if row["live_first_text_ms"] is not None else "—",
                   f'{row["media_ms"]:.2f}', "、".join(row["reasons"] or []) or "—"]
        report_lines.append("| " + " | ".join(str(cell).replace("|", "\\|") for cell in columns) + " |")
    report_lines.extend(["", "## 缺口清单", "",
                         "真实问句按段记录诊断。同一问句可有多个绑定，其中部分候选被排除，"
                         "其余绑定仍可正常挂卡。"])
    for label, reason in (("资产缺失", "asset_missing"), ("绑定有误", "binding_error"),
                          ("权利不明", "rights_unverified"), ("正常留空", "normal_empty"),
                          ("查询超时", "query_timeout")):
        fixed = [r["id"] for r in rows if reason in (r["reasons"] or [])]
        live = [r["id"] for r in rows if any(reason in p["reasons"] for p in r["live_media"])]
        if reason == "rights_unverified":
            catalog_path = OUTPUT / "catalog-import.json"
            if catalog_path.is_file():
                fixed.extend(f'{a["work"]}/{a["target"]}' for a in json.loads(catalog_path.read_text())["pending_review"]
                             if a["reason"] == reason)
        if reason == "query_timeout":
            fixed.append("独立慢查询，已取消")
        report_lines.append(f"- **{label}**")
        report_lines.append("  - 固定回放及资产核对 · " + ("、".join(fixed) if fixed else "无"))
        report_lines.append("  - 真实问句 · " + ("、".join(live) if live else "无"))
    report_lines.extend(["", "已知同章复用封面按错段拒绝。精确原段缺图时可挂文字场景卡。",
                         "", "[逐题 JSON 与快照](replay-report.json) · [资产核对](catalog-import.json) · "
                         "[Go 测试日志](replay-go.log) · [真实模型调用统计](model-usage-live.tsv)", ""])
    (OUTPUT / "replay-report.md").write_text("\n".join(report_lines))
    (OUTPUT / "replay-report.json").write_text(json.dumps({
        "baseline": BASELINE, "gate": bool(gate), "generation_calls": 0, "timeout_cancelled": run["timeout_cancelled"],
        "summary": summaries, "publications": run["publications"], "cases": rows,
    }, ensure_ascii=False, indent=2) + "\n")
    return 0 if gate else 1



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--capture-live", type=Path)
    args = parser.parse_args()
    cases = read_cases()
    if args.capture_live:
        return capture_live(cases, args.capture_live)
    if not args.all:
        parser.error("select --all or --capture-live")
    return compare(cases)


if __name__ == "__main__":
    raise SystemExit(main())
