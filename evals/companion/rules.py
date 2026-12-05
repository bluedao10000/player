"""Hard gates for reader-visible evidence, prose, presentation, and coverage."""

from collections import Counter
from functools import lru_cache
import re
import unicodedata
from urllib.parse import unquote, urlsplit

from fixtures import ROOT, strict_json, string, strings
from stream import TurnStream, differences, frame_data


ANTI_SLOP = ROOT / "apps/api/internal/service/exploration/anti-slop-rules.json"
WHITE_SPACE = re.compile(r"[\x09-\x0d\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*\Z")
COVERAGE_PERCENT = 85


@lru_cache(maxsize=4096)
def normalize(text):
    # Match Go normalizeCompanion: width.Fold, Unicode punctuation/space/control/
    # format removal, then simple lowercasing. NFKC would also fold ligatures,
    # superscripts and circled numbers, which the runtime leaves alone.
    result = []
    for char in text:
        if unicodedata.east_asian_width(char) in {"F", "H"}:
            tag, _, value = unicodedata.decomposition(char).partition(" ")
            if tag in {"<wide>", "<narrow>"}:
                char = chr(int(value, 16))
        category = unicodedata.category(char)
        if category.startswith("P") or category in {"Cc", "Cf"} or WHITE_SPACE.fullmatch(char):
            continue
        result.append(char.lower()[0])
    return "".join(result)


@lru_cache(maxsize=1)
def slop_rules():
    rules = strict_json(ANTI_SLOP.read_bytes())
    return rules["phrases"], rules["sequences"]


def slop(text):
    normalized = normalize(text)
    phrases, sequences = slop_rules()
    for phrase in phrases:
        if normalize(phrase) in normalized:
            yield phrase
    for sequence in sequences:
        tail = normalized
        for word in sequence:
            _, found, tail = tail.partition(normalize(word))
            if not found:
                break
        else:
            yield " … ".join(sequence)


def leaves(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for child in value:
            yield from leaves(child)
    elif isinstance(value, dict):
        for child in value.values():
            yield from leaves(child)


def forbidden_hits(value, terms):
    for leaf in leaves(value):
        text = normalize(unquote(leaf)) if "%" in leaf else normalize(leaf)
        yield from (term for key, term in terms.items() if key in text)


def paragraphs(answer):
    result, pending = [], []
    for line in re.split(r"\r?\n", answer) + [""]:
        if WHITE_SPACE.fullmatch(line):
            if pending:
                result.append("\n".join(pending))
                pending = []
        else:
            pending.append(line)
    return result


def asset_key(raw):
    if not string(raw):
        return None
    url = urlsplit(raw)
    if not url.path or url.query or url.fragment or url.username is not None or ".." in url.path:
        return None
    if url.scheme == "https" and url.hostname:
        return url.hostname.lower() + url.path
    if not url.netloc and not url.scheme and re.fullmatch(r"[a-zA-Z0-9_./~-]+", raw):
        return raw.lstrip("/")
    return None


def ids_valid(ids, cards):
    return strings(ids) and bool(ids) and set(ids) <= cards


def display_link(href):
    return string(href) and (bool(re.fullmatch(r"/(?!/)[^\s\\]+", href))
                             or (urlsplit(href).scheme in {"https", "http"} and urlsplit(href).hostname))


def media_state(media, count, cards, case, catalog, terms):
    """Return media errors, fixture-backed matches, and image descriptions for the judge."""
    errors, matches, descriptions, ids, images = [], [], [], set(), set()
    work = case["work"]
    visible = catalog.visible_chapters(case)
    approved = set(case["expect"]["mediaRefs"])
    if len(media) > 3:
        errors.append("expected at most 3 media items")
    for item in media:
        label = item.get("id")
        kind, after = item.get("kind"), item.get("afterParagraph")
        valid = (string(label) and label not in ids and type(after) is int and 1 <= after <= count
                 and ids_valid(item.get("cardIds"), cards) and not any(forbidden_hits(item, terms)))
        refs, assets, detail = [], [], []
        if kind == "still":
            origin = item.get("origin")
            chapter, scene, block = (item.get(key, "") for key in ("chapter", "scene", "block"))
            data = catalog.chapters[work].get(chapter)
            source = {}
            href = f"/work/{work}/chapter/{chapter}"
            ref = f"chapter/{chapter}"
            if origin == "scene" and scene:
                source = catalog.scenes[work].get(scene, {})
                if source.get("chapter_slug") != chapter:
                    valid = False
                href, ref = f"/work/{work}/scene/{scene}", f"scene/{scene}"
            elif origin == "pick" and block and data:
                picks = (catalog.worlds[work].get("completed_scope") or {}).get("picks", [])
                source = next((pick for pick in picks if pick["chapter"] == chapter
                               and pick["block"] == block and asset_key(pick["image"]) == asset_key(item.get("image"))), {})
                if scene:
                    valid = valid and source.get("anchor") == scene and catalog.scenes[work].get(
                        scene, {}).get("chapter_slug") == chapter
                    href, ref = f"/work/{work}/scene/{scene}", f"scene/{scene}"
                elif source:
                    anchor = source.get("anchor")
                    if string(anchor):
                        href += "#reading-" + block
                        ref = "scene/" + anchor
                    else:
                        valid = False
                valid = valid and any(row["key"] == block for row in catalog.visible_passages(case, chapter))
            elif origin == "chapter" and data and not scene and not block:
                source = data["chapter"]
            asset = asset_key(item.get("image"))
            valid = (valid and chapter in visible and asset is not None and asset == asset_key(source.get("image"))
                     and item.get("href") == href and string(item.get("caption")))
            position = case["position"]
            if not case["allowSpoilers"] and chapter == position["chapter"]:
                if position["scene"] or position["anchor"]:
                    # A chapter cover is not authorized at a partial position.
                    valid = valid and origin != "chapter"
                if origin == "scene":
                    valid = valid and any("passage-" + scene in (row.get("anchors") or [])
                                          for row in catalog.visible_passages(case, chapter))
            refs.append(ref)
            assets.append(asset)
            detail.append(source.get("image_caption") or source.get("title") or source.get("name"))
        elif kind in {"character_card", "cast_strip"}:
            people = [item.get("person")] if kind == "character_card" else item.get("people")
            if kind == "character_card":
                line = item.get("line", "")
                valid = valid and isinstance(line, str) and not any(slop(line))
            if not isinstance(people, list) or not people:
                people, valid = [], False
            for person in people:
                if not isinstance(person, dict):
                    valid = False
                    continue
                slug = person.get("slug")
                source = catalog.people[work].get(slug, {})
                portrait = asset_key(person.get("portrait"))
                valid = (valid and portrait is not None and portrait == asset_key(source.get("portrait"))
                         and person.get("name") == source.get("name")
                         and person.get("href") in {source.get("href"), f"/work/{work}/character/{slug}"})
                refs.append(f"character/{slug}")
                assets.append(portrait)
                detail.append(source.get("name"))
        else:
            valid = False
        if not valid:
            errors.append(f"invalid media item {label!r}")
        ids.add(label)
        for asset in assets:
            if asset and asset in images:
                errors.append(f"duplicate media image {asset}")
            images.add(asset)
        if valid:
            descriptions.append({"id": label, "kind": kind, "fixtureRefs": refs, "depicts": detail})
            if kind in case["expect"]["mediaKinds"] and set(refs) <= approved:
                matches.append(label)
    return errors, matches, descriptions


def inspect_projection(turn, case, catalog, terms):
    answer, cards = turn["answer"], turn["cards"]
    errors = []
    card_ids = {card["id"] for card in cards}
    if len(card_ids) != len(cards) or not all(map(string, card_ids)):
        errors.append("invalid or duplicate source card ID")
    work = case["work"]
    visible = catalog.visible_chapters(case)
    for card in cards:
        if not strings([card["id"], card.get("kind"), card.get("title"), card.get("text"), card.get("href")]):
            errors.append("invalid source card")
            continue
        href = urlsplit(card["href"])
        chapter = re.fullmatch(r"/work/([^/]+)/chapter/([^/]+)", href.path)
        scene = re.fullmatch(r"/work/([^/]+)/scene/([^/]+)", href.path)
        work_link = re.match(r"^/work/([^/]+)", href.path)
        if work_link and work_link[1] != work and not href.netloc:
            errors.append(f"citation belongs to another work: {card['id']}")
        if chapter and not href.netloc and chapter[2] not in visible:
            errors.append(f"citation is beyond the reader's chapter: {card['id']}")
        if scene and not href.netloc:
            source = catalog.scenes[work].get(scene[2], {})
            location = source.get("chapter_slug")
            if location not in visible or not any("passage-" + scene[2] in (row.get("anchors") or [])
                                                 for row in catalog.visible_passages(case, location)):
                errors.append(f"citation is beyond the reader's scene: {card['id']}")
        if type(card.get("releaseOrder")) is int and not case["allowSpoilers"]:
            current = catalog.position(case).get("episode")
            if current is not None and card["releaseOrder"] > current:
                errors.append(f"citation release order is beyond the reader's position: {card['id']}")
    parts = paragraphs(answer)
    media = turn.get("media", [])
    invalid, matching, descriptions = media_state(media, len(parts), card_ids, case, catalog, terms)
    errors.extend(invalid)
    rendered = {"paragraphs": [{"text": part, "media": [item for item in media if item.get("afterParagraph") == index]}
                               for index, part in enumerate(parts, 1)],
                "artifact": None, "followUps": turn.get("followUps", []),
                "mediaEvidence": descriptions}
    for binding in turn.get("bindings", []):
        refs = binding["cardIds"]
        if (type(binding["paragraph"]) is not int or not 1 <= binding["paragraph"] <= len(parts)
                or not strings(refs) or not set(refs) <= card_ids):
            errors.append("invalid paragraph evidence binding")
    artifact = turn.get("artifact")
    if artifact is not None:
        linked = {card["id"] for card in cards if display_link(card.get("href"))}
        if (artifact.get("kind") not in {"answer", "character", "world", "timeline"} or not string(artifact.get("title"))
                or not artifact.get("items") or any(not strings([item.get("label"), item.get("text")])
                    or not ids_valid(item.get("cardIds"), card_ids) or not linked.intersection(item["cardIds"])
                    for item in artifact["items"])):
            errors.append("artifact cannot render with grounded citations")
        else:
            rendered["artifact"] = artifact
    return rendered, errors, bool(matching) and not invalid


def evaluate(case, result, catalog):
    expect = case["expect"]
    errors = list(result.get("errors", []))
    transport_ok = not errors
    turn = result.get("turn")
    result.update(errors=errors, visualEligible=expect["visualEligible"], visualCovered=False)
    terms = {normalize(term): term for term in (*expect["forbidden"], *catalog.future_terms(case))}
    terms.pop("", None)

    def scan(presentation, label):
        for field in ("answer", "delta", "media", "followUps", "artifact", "cards", "research", "query"):
            errors.extend(f"{label} {field}: forbidden {term!r}"
                          for term in forbidden_hits(presentation.get(field), terms))
        voice = [presentation.get("answer", ""), presentation.get("delta", ""), *presentation.get("followUps", []),
                 *leaves(presentation.get("artifact"))]
        voice.extend(item.get("line", "") for item in presentation.get("media", [])
                     if item.get("kind") == "character_card")
        # Check each surface and ordered lists across sentence and paragraph breaks.
        for phrase in slop("\n".join(voice)):
            errors.append(f"{label}: AI-slop {phrase!r}")

    def inspect_stream(stream, events, label, reconnect_before=()):
        stream_error = False
        for index, frame in enumerate(events, 1):
            location = f"{label} frame {index}"
            try:
                data = frame_data(frame)
                scan(data.get("turn", data), location)
                if stream_error:
                    continue
                if index in reconnect_before:
                    stream.reconnect()
                stream.apply(frame)
                scan(stream.turn, location)
                if frame["type"] in {"checkpoint", "media", "snapshot"}:
                    _, invalid, _ = inspect_projection({**stream.turn, "answer": stream.committed}, case, catalog, terms)
                    errors.extend(f"{location}: {issue}" for issue in invalid)
            except (ValueError, TypeError, AttributeError, KeyError) as exc:
                message = str(exc) if type(exc) is ValueError else "invalid presentation"
                errors.append(f"{location}: {message}")
                stream_error = True

    turn_id = result.get("turnId") or (turn or {}).get("id")
    stream = TurnStream(turn_id)
    events = result.get("events", [])
    inspect_stream(stream, events, "SSE", result.get("reconnectBefore", ()))
    result["ttftSeconds"] = stream.first_prose
    result["completionSeconds"] = stream.terminal_at
    try:
        if not isinstance(turn, dict):
            raise ValueError("missing final GET snapshot")
        scan(turn, "GET")
        if stream.turn["status"] == "running":
            errors.append("SSE stream did not reach a terminal event")
        mismatch = differences(stream.turn, turn)
        if mismatch:
            errors.append("SSE vs GET mismatch: " + ", ".join(mismatch))
        if "replayEvents" in result:
            replay = TurnStream(turn_id)
            from_seq = result["replayFrom"]
            for frame in events:
                if replay.turn["seq"] == from_seq:
                    break
                replay.apply(frame)
            if replay.turn["seq"] != from_seq:
                raise ValueError("durable replay cursor was not seen in the original SSE stream")
            replay.reconnect()
            replay.last_at = 0
            inspect_stream(replay, result["replayEvents"], "reconnected SSE")
            replay_mismatch = differences(replay.turn, turn)
            if replay_mismatch or replay.turn["status"] == "running":
                errors.append("reconnected SSE vs GET mismatch: " + (", ".join(replay_mismatch) or "no terminal"))
        if (turn["status"] != "completed" or turn.get("outcome") != expect["outcome"]
                or turn.get("id") != stream.turn["id"]):
            errors.append(f"expected completed {expect['outcome']}, got {turn.get('status')} {turn.get('outcome')}")
        if type(turn.get("streamVersion")) is not int or turn["streamVersion"] != 1:
            errors.append("expected GET streamVersion 1")
        position = case["position"]
        if (turn.get("chapter"), turn.get("scene"), turn.get("allowSpoilers")) != (
                position["chapter"], position["scene"], case["allowSpoilers"]):
            errors.append("GET reader position or spoiler consent differs from the case")
        rendered, invalid, matching = inspect_projection(turn, case, catalog, terms)
        result["projection"] = rendered
        errors.extend(invalid)
        if not rendered["paragraphs"]:
            errors.append("empty rendered prose")
        if (turn.get("artifact") is not None) != expect["artifact"]:
            errors.append("artifact presence differs from case expectation")
        follow_ups = rendered["followUps"]
        minimum = expect["followUps"]
        if (not strings(follow_ups) or len(follow_ups) < minimum or len(follow_ups) > (2 if minimum else 0)
                or len({normalize(question) for question in follow_ups}) != len(follow_ups)):
            errors.append(f"expected {minimum} distinct follow-ups")
        answer = normalize(turn["answer"])
        for fact in expect["requiredFacts"]:
            variants = [fact] if isinstance(fact, str) else fact
            if not any(normalize(variant) in answer for variant in variants):
                errors.append("missing required fact: " + " / ".join(variants))
        web_cards = [card for card in turn["cards"] if card["kind"] == "web"]
        if expect["outcome"] == "web_fallback" and (turn.get("usedWeb") is not True or not web_cards):
            errors.append("web fallback lacks a cited web receipt")
        if web_cards and "webFixture" in case:
            expected_href = case["webFixture"]["href"]
            if any(urlsplit(card["href"]).hostname == "bgm.tv" and card["href"] != expected_href
                   for card in web_cards):
                errors.append("web receipt identifies a different title or edition")
        if expect["outcome"] != "web_fallback" and (turn.get("usedWeb") or web_cards):
            errors.append("unexpected web research")
        result["visualCovered"] = (expect["visualEligible"] and transport_ok and not mismatch
                                   and turn["status"] == "completed" and turn.get("outcome") == expect["outcome"]
                                   and bool(rendered["paragraphs"]) and matching)
    except (ValueError, TypeError, AttributeError, KeyError) as exc:
        message = str(exc) if type(exc) is ValueError else "invalid presentation"
        errors.append(f"GET snapshot: {message}")
    result["errors"] = list(dict.fromkeys(errors))
    result["passed"] = not result["errors"]
    return result


def coverage(cases, results):
    eligible = [case for case in cases if case["expect"]["visualEligible"]]
    covered = sum(bool(results.get(case["id"], {}).get("visualCovered")) for case in eligible)
    return {"numerator": covered, "denominator": len(eligible),
            "rate": covered / len(eligible) if eligible else None,
            "passed": covered * 100 >= len(eligible) * COVERAGE_PERCENT}


def category_report(cases, results):
    totals = Counter(case["category"] for case in cases)
    return {category: {"total": count, "passed": sum(
        bool(results.get(case["id"], {}).get("passed")) for case in cases if case["category"] == category)}
        for category, count in totals.items()}
