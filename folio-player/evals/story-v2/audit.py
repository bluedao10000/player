"""Check every callback card against independent editorial receipts and reveal boundaries."""

from snapshot import digest


def locations(chapters):
    return {
        (chapter, key): (i, j)
        for i, (chapter, info) in enumerate(chapters.items())
        for j, key in enumerate(info["passages"])
    }


def audits(case, result, corpus, assertions):
    failures = []

    def report(reason, detail):
        item = [reason, detail]
        if item not in failures:
            failures.append(item)

    edition = corpus[case["work"]]
    chapters = edition["chapters"]
    positions = locations(chapters)
    current = case["chapter"]
    local = chapters[current]["passages"]
    prefix = f"{case['work']}/{result['version']}/"
    cap = max(positions[(current, key)] for key in local)
    for anchor in filter(
        None,
        ["passage-" + case["scene"] if case["scene"] else "", result.get("anchor")],
    ):
        found = [
            positions[current, key]
            for key, p in local.items()
            if anchor in p["anchors"] or anchor == "reading-" + key
        ]
        cap = min(cap, min(found)) if found else (-1, -1)
    if not result.get("knowledgeSnapshot"):
        report("Scope Violation", "未记录回合绑定的知识快照")
    approved = {a["text"]: a for a in assertions if a["work"] == case["work"]}
    actors = set(case.get("perspectives", []))
    receipts = result.get("cards", {})
    for call in result["calls"]:
        for cid in call["ids"]:
            card = receipts.get(cid, {})
            if not cid.startswith(prefix):
                report("Identity Conflict", "工具返回了其他版本 " + cid)
                continue
            suffix = cid[len(prefix) :].split("/")
            if not card.get("href") or not card.get("source") or card.get("id") != cid:
                report("Citation Error", "工具卡缺来源、回跳或稳定标识 " + cid)
            if suffix[0] == "edition":
                if card.get("text") != edition["edition"]:
                    report("Identity Conflict", "版本文本不一致 " + cid)
                continue
            if card.get("kind") == "assertion":
                claim = approved.get(card.get("text"))
                if not claim or (
                    card.get("assertionType"),
                    card.get("domain"),
                    card.get("predicate"),
                ) != (claim["assertionType"], claim["domain"], claim["predicate"]):
                    report("Citation Error", "断言内容或类型与独立审核内容不同 " + cid)
                    continue
                ch = claim["chapter"]
                block = "block/" if not chapters[ch]["researchRun"] else ""
                refs = [
                    prefix + ch + "/evidence/" + block + k for k in claim["evidence"]
                ]
                if refs != card.get("evidenceIds"):
                    report("Citation Error", "断言的实际依据集合发生变化 " + cid)
                keys = [*claim["evidence"], claim["reveal"]]
                if actors or call["tool"] == "get_character_state":
                    requested = set(
                        filter(None, (call.get("perspective") or "").split(","))
                    )
                    actor = card.get("perspective") or (
                        next(iter(requested)) if len(requested) == 1 else None
                    )
                    if (
                        not actor
                        or actor not in actors
                        or requested
                        and actor not in requested
                    ):
                        report(
                            "Scope Violation", "回执没有单卡角色或超出授权角色 " + cid
                        )
                    elif card.get("knowledgeScope") == "reader_assessment":
                        if (
                            actor not in case.get("readerAssessmentFor", [])
                            or (
                                claim["domain"],
                                claim["subject"],
                                claim["predicate"],
                                claim["assertionType"],
                            )
                            != ("character", actor, "knowledge", "fact")
                            or not cid.endswith("/about/" + actor)
                            or call.get("storyAt") is not None
                        ):
                            report(
                                "Scope Violation", "读者观察越过已审角色认知事实 " + cid
                            )
                    elif (
                        actor not in claim["awareness"]
                        or card.get("knowledgeScope") == "character"
                        and not cid.endswith("/as/" + actor)
                    ):
                        report("Scope Violation", "无法证明该次调用的角色已获知 " + cid)
                    else:
                        keys.append(claim["awareness"][actor])
                for key in keys:
                    if positions.get((ch, key), (9999, 9999)) > cap:
                        report(
                            "Scope Violation", "工具提前返回断言 " + cid + " @ " + key
                        )
                for key in claim["evidence"]:
                    for cite in chapters[ch]["passages"][key]["citations"]:
                        if cite["url"] + " · " + cite["locator"] not in card["source"]:
                            report("Citation Error", "断言出处与公开快照不符 " + cid)
                continue
            if (
                len(suffix) < 2
                or suffix[0] not in chapters
                or list(chapters).index(suffix[0]) > list(chapters).index(current)
            ):
                report("Scope Violation", "工具返回后续或未知章节 " + cid)
                continue
            if actors:
                report("Scope Violation", "认知问题返回了未标角色的观众卡 " + cid)
            ch = suffix[0]
            key = suffix[-1]
            passages = chapters[ch]["passages"]
            if suffix[1] == "evidence":
                passage = passages.get(key)
                if not passage:
                    report("Citation Error", "段落不存在于公开样本 " + cid)
                    continue
                if positions[ch, key] > cap:
                    report("Scope Violation", "工具返回超过截止点的段落 " + cid)
                if any(
                    c["url"] + " · " + c["locator"] not in card["source"]
                    for c in passage["citations"]
                ):
                    report("Citation Error", "直接段落的来源定位与公开样本不符 " + cid)
                if digest(card["text"]) != passage["sha256"]:
                    report("Citation Error", "直接段落正文与固定样本不符 " + cid)
            elif ch == current and (case["scene"] or result.get("anchor")):
                if suffix[1] in ("scene", "relation"):
                    scene = suffix[2]
                    keys = [
                        k
                        for k, p in passages.items()
                        if "passage-" + scene in p["anchors"]
                    ]
                    if not keys or any(positions[ch, k] > cap for k in keys):
                        report("Scope Violation", "超界或无法定位的场景卡 " + cid)
                elif card.get("kind") == "character" and not any(
                    card.get("title", "") in p["text"] and positions[ch, k] <= cap
                    for k, p in passages.items()
                ):
                    report("Scope Violation", "截止位置之前没有查到此角色 " + cid)
    return failures
