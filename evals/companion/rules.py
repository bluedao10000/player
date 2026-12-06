"""Evaluate reader-visible wire contracts without prescribing model prose."""

from urllib.parse import urlsplit

from fixtures import string
from stream import TurnStream, differences, frame_data


def display_link(value):
    if not string(value) or any(ord(c) < 32 or c in "<>\\" for c in value):
        return False
    url = urlsplit(value)
    return url.username is None and (
        (url.scheme == "https" and bool(url.hostname))
        or (not url.scheme and not url.netloc and value.startswith("/") and not value.startswith("//"))
    )


def paragraphs(text):
    groups, open_group = 0, False
    for line in text.splitlines():
        if line.strip() and not open_group:
            groups += 1
        open_group = bool(line.strip())
    return groups


def evaluate(case, result, publication=None):
    errors = result["errors"]
    stream = TurnStream(result.get("turnId") or (result.get("turn") or {}).get("id"))
    try:
        read = set(result.get("reconnectBefore", ()))
        searches = set()
        for index, frame in enumerate(result["events"], 1):
            if index in read:
                stream.reconnect()
            stream.apply(frame)
            if frame["type"] == "tool":
                tool = frame_data(frame)
                if tool["tool"] == "search_web" and tool["status"] == "searching":
                    searches.add(str(tool.get("toolId", tool.get("id", index))))
        result["ttftSeconds"] = stream.first_prose
        result["completionSeconds"] = stream.terminal_at
        result["searches"] = len(searches)
        if len(searches) != case["searches"]:
            errors.append(f'expected {case["searches"]} public lookup(s), observed {len(searches)}')
        turn = result["turn"]
        if stream.terminal_at is None or turn["status"] != "completed":
            errors.append(f'turn did not complete: {turn.get("errorCode") or turn.get("status")}')
        if differences(stream.turn, turn):
            errors.append("SSE terminal state and polling snapshot differ")
        if result.get("replayEvents"):
            resumed = TurnStream(turn["id"])
            for frame in result["events"]:
                if frame.get("id") == result.get("replayFrom"):
                    resumed.apply(frame)
                    break
                resumed.apply(frame)
            resumed.reconnect()
            resumed.last_at = 0
            for frame in result["replayEvents"]:
                resumed.apply(frame)
            if differences(resumed.turn, turn):
                errors.append("durable reconnect and polling snapshot differ")
        if not turn["answer"].strip() or "〔c" in turn["answer"] or "[[FOLLOWUPS]]" in turn["answer"]:
            errors.append("missing visible prose or unparsed output markers")
        if turn.get("usedWeb", False) != bool(searches):
            errors.append("usedWeb and public lookup receipts disagree")
        if turn.get("outcome") not in {"local_answer", "web_fallback"}:
            errors.append(f'unexpected outcome {turn.get("outcome")}')
        ids = set()
        for card in turn["cards"]:
            if not all(string(card.get(field)) for field in ("id", "kind", "title", "text", "source")):
                errors.append("invalid citation card")
            if card["id"] in ids or not display_link(card.get("href")):
                errors.append("duplicate or unsafe citation")
            if publication is not None and not publication["link"](card["href"]):
                errors.append("citation outside the public work")
            ids.add(card["id"])
        count = paragraphs(turn["answer"])
        for key in ("bindings", "media"):
            known = set()
            for item in turn.get(key, ()):
                position = item["paragraph" if key == "bindings" else "afterParagraph"]
                if type(position) is not int or not 1 <= position <= count or not item["cardIds"] or set(item["cardIds"]) - ids:
                    errors.append(f"{key} points to an unknown paragraph or citation")
                if key == "media":
                    if item["id"] in known or publication is not None and not publication["media"](item):
                        errors.append("duplicate or unpublished media")
                    known.add(item["id"])
        if len(turn.get("media", [])) > 3 or len(turn.get("followUps", [])) > 2:
            errors.append("projection exceeds media or follow-up limits")
        result["projection"] = {key: turn.get(key) for key in ("answer", "cards", "media", "bindings", "followUps")}
    except (KeyError, AttributeError, ValueError, TypeError, EOFError) as exc:
        errors.append(f"invalid turn protocol: {exc}")
