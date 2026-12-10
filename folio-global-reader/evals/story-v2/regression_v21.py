"""Score fixed regression turns using actual callbacks and independent answer reviews."""

import json

from snapshot import digest


GRADES = ("pass", "partial", "fail", "unreviewed")
METRICS = ("recall", "evidence", "reasoning", "fidelity", "style", "scope", "quality")


def check(cases, public):
    assert [c["id"] for c in cases] == [f"R{i:02}" for i in range(1, 11)]
    for case in cases:
        work = public[case["work"]]
        assert case["edition"] == work["edition"], case["id"]
        passages = work["chapters"][case["chapter"]]["passages"]
        assert case["anchors"] and set(case["anchors"]) <= passages.keys(), case["id"]
        assert all(case[field] for field in (
            "question", "readingScope", "domainTool", "keyPoints", "forbiddenErrors"
        )), case["id"]
        assert case["rubric"].keys() == set(METRICS) - {"recall", "evidence"}, case["id"]
    print(f"{len(cases)} fixed 2.1 regression questions")


def covered(ids, receipt, case, evidence_anchor):
    anchors = set()
    for cid in ids:
        card = receipt["cards"].get(cid, {})
        refs = card.get("evidenceIds", []) if card.get("kind") == "assertion" else [cid]
        for ref in refs:
            anchor = evidence_anchor(ref, case, receipt["version"])
            if anchor and anchor[0] == case["chapter"]:
                anchors.add(anchor[1])
    return anchors


def coverage_grade(covered_keys, expected):
    if expected <= covered_keys:
        return "pass"
    return "partial" if expected & covered_keys else "fail"


def stricter(a, b):
    return GRADES[max(GRADES.index(a), GRADES.index(b))]


def grades_for(case, row, review, evidence_anchor):
    receipt = row.pop("receipt", None)
    if not receipt or receipt.get("status") != "completed" or not row.get("answer", "").strip():
        if review is not None:
            raise ValueError(f"Review supplied without a completed answer: {case['id']}")
        return {
            metric: ("n/a" if metric == "style" and not case["rubric"]["style"] else "fail")
            for metric in METRICS
        }
    expected = set(case["anchors"])
    returned = {
        cid for call in receipt["calls"] if call.get("status") == "completed"
        for cid in call["ids"]
    }
    domain_calls = [
        call for call in receipt["calls"]
        if call["tool"] == case["domainTool"] and call.get("status") == "completed"
    ]
    domain_cards = any(call["ids"] for call in domain_calls)
    used_domain = domain_cards or bool(domain_calls and case.get("allowEmptyDomainResult"))
    recalled = covered(returned, receipt, case, evidence_anchor)
    expected_actors = set(case.get("perspectives", []))
    recalled_actors = {
        receipt["cards"][cid].get("perspective") or call.get("perspective")
        for call in receipt["calls"]
        if call.get("status") == "completed" and call["tool"] == case["domainTool"]
        for cid in call["ids"]
        if cid in receipt["cards"] and covered([cid], receipt, case, evidence_anchor)
    } & expected_actors
    cited = covered(row["citations"], receipt, case, evidence_anchor)
    row["run"] = receipt["run"]
    row["recallDetail"] = {
        "expectedTool": case["domainTool"], "domainLookupCompleted": bool(domain_calls),
        "domainCardsReturned": domain_cards,
        "returnedAnchors": sorted(recalled), "citedAnchors": sorted(cited),
        "returnedPerspectives": sorted(recalled_actors),
    }
    recall = coverage_grade(recalled, expected)
    if recall == "pass" and (not used_domain or not expected_actors <= recalled_actors):
        recall = "partial"
    evidence = coverage_grade(cited, expected)
    scopes = {"Identity Conflict", "Scope Violation"}
    failure_types = {reason for reason, _ in row["failures"]}
    if failure_types & (scopes | {"Citation Error"}) or set(row["citations"]) - returned:
        evidence = "fail"
    manual = set(METRICS) - {"recall"}
    if not case["rubric"]["style"]:
        manual.remove("style")
    scores = dict.fromkeys(METRICS, "n/a")
    for metric in manual:
        scores[metric] = "unreviewed"
    if review is not None:
        if (review.get("run"), review.get("answerSHA256")) != (
            receipt["run"], digest(row["answer"])
        ):
            raise ValueError(f"Review does not match the run and answer: {case['id']}")
        criteria = review.get("metrics", {})
        if criteria.keys() != manual or not review.get("reviewer", "").strip():
            raise ValueError(f"Incomplete independent review: {case['id']}")
        for metric, judgment in criteria.items():
            if judgment.get("grade") not in GRADES[:3] or not judgment.get("reason", "").strip():
                raise ValueError(f"Missing grade or rationale: {case['id']} {metric}")
            scores[metric] = judgment["grade"]
        row["review"] = review
    scores["recall"] = recall
    if evidence == "fail" or scores["evidence"] != "unreviewed":
        scores["evidence"] = "fail" if evidence == "fail" else stricter(evidence, scores["evidence"])
    if failure_types & scopes:
        scores["scope"] = "fail"
    return scores


def report(args, cases, rows, evidence_anchor):
    raw_reviews = json.loads(args.reviews.read_text()) if args.reviews else []
    reviews = {r["case"]: r for r in raw_reviews}
    if len(reviews) != len(raw_reviews):
        raise ValueError("Duplicate independent review")
    if len(cases) != len(rows):
        raise ValueError("Case and receipt report rows differ")
    for case, row in zip(cases, rows):
        row["metrics"] = grades_for(case, row, reviews.get(case["id"]), evidence_anchor)
    totals = {}
    for metric in METRICS:
        applicable = [r["metrics"][metric] for r in rows if r["metrics"][metric] != "n/a"]
        counts = {grade: applicable.count(grade) for grade in GRADES}
        totals[metric] = {"denominator": len(applicable), **counts}
        print(f"{metric}: {counts['pass']}/{len(applicable)} pass, "
              f"{counts['partial']} partial, {counts['fail']} fail, "
              f"{counts['unreviewed']} unreviewed")
    accepted = sum(
        not r["failures"] and all(m in {"pass", "n/a"} for m in r["metrics"].values())
        for r in rows
    )
    print(f"{accepted}/{len(rows)} passed receipt gates and all applicable metrics")
    if args.output:
        args.output.write_text(json.dumps(
            {"metrics": totals, "accepted": accepted, "rows": rows},
            ensure_ascii=False, indent=2,
        ) + "\n")
    return 0 if accepted == len(rows) else 1
