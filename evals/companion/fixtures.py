"""Load the golden set and resolve its references against committed reader snapshots."""

from collections import Counter
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SNAPSHOTS = ROOT / "evals/story-fixture/public-responses.zip"
WORKS = {"cowboy-bebop-tv": "bebop", "naruto-tv-2002": "naruto", "tidepost": "tide"}
COUNTS = {"character_charm": 5, "scene_detail": 6, "spoiler_boundary": 5,
          "cross_episode_spoilers": 5, "public_research": 5, "emotional_companion": 4}
MEDIA_KINDS = {"still", "character_card", "cast_strip"}
OUTCOMES = {"local_answer", "web_fallback", "spoiler_blocked", "scope_consent_required", "no_evidence"}


def string(value):
    return isinstance(value, str) and bool(value.strip())


def strings(value):
    return isinstance(value, list) and all(map(string, value))


def strict_json(raw):
    def unique(items):
        result = dict(items)
        if len(result) != len(items):
            raise ValueError("duplicate JSON key")
        return result

    def invalid_constant(_value):
        raise ValueError("non-finite JSON constant")

    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid_constant)


class Catalog:
    def __init__(self):
        self.worlds, self.chapters, self.scenes, self.people = {}, {}, {}, {}
        with ZipFile(SNAPSHOTS) as archive:
            for work, alias in WORKS.items():
                world = strict_json(archive.read(f"folio-audit-{alias}-public.json"))
                self.worlds[work] = world
                self.chapters[work] = chapters = {}
                self.scenes[work] = {scene["slug"]: scene for scene in world["scenes"]}
                self.people[work] = {person["slug"]: person for person in world["characters"]}
                for line in world["storylines"]:
                    for entry in line["chapters"]:
                        slug = entry["slug"]
                        raw = archive.read(f"folio-audit-{work}--{slug}.json")
                        chapters[slug] = strict_json(raw)

    def passages(self, work, chapter):
        data = self.chapters[work][chapter]
        return data["reader_passages"] or data["blocks"]

    def position(self, case):
        return self.chapters[case["work"]][case["position"]["chapter"]]["chapter"]

    def visible_chapters(self, case):
        work, position = case["work"], case["position"]["chapter"]
        chapters = list(self.chapters[work])
        return set(chapters if case["allowSpoilers"] else chapters[:chapters.index(position) + 1])

    def visible_passages(self, case, chapter):
        rows = self.passages(case["work"], chapter)
        position = case["position"]
        if case["allowSpoilers"] or chapter != position["chapter"]:
            return rows
        anchor = position["anchor"] or ("passage-" + position["scene"] if position["scene"] else "")
        if not anchor:
            return rows
        for index, row in enumerate(rows):
            if anchor in (row.get("anchors") or ["reading-" + row["key"]]):
                return rows[:index + 1]
        raise ValueError("could not resolve the reading cutoff")

    def evidence(self, case):
        work = case["work"]
        for ref in case["expect"]["allowedRefs"]:
            chapter, key = ref.split("/")
            yield {"id": ref, "text": next(row["text"] for row in self.passages(work, chapter)
                                           if row["key"] == key)}
        if "webFixture" in case:
            yield case["webFixture"]

    def future_terms(self, case):
        work, position = case["work"], case["position"]
        visible = self.visible_chapters(case)
        exposed, later = set(), set()
        for slug, data in self.chapters[work].items():
            partial = (not case["allowSpoilers"] and slug == position["chapter"]
                       and bool(position["scene"] or position["anchor"]))
            terms = {data["chapter"].get(key) for key in ("title", "href", "original_name")}
            terms.add(f"/work/{work}/chapter/{slug}")
            target = exposed if slug in visible else later
            target.update(terms)
            (later if partial else target).add(data["chapter"].get("image"))
            anchors = set()
            if partial:
                rows = self.visible_passages(case, slug)
                anchors = {anchor for row in rows for anchor in (row.get("anchors") or [])}
                for row in self.passages(work, slug)[len(rows):]:
                    later.add(data["chapter"]["href"] + "#reading-" + row["key"])
                    later.add(f"/work/{work}/chapter/{slug}#reading-{row['key']}")
                    later.update("#" + anchor for anchor in (row.get("anchors") or []) if anchor.startswith("passage-"))
            for scene in data["scenes"]:
                scene_target = later if partial and "passage-" + scene["slug"] not in anchors else target
                scene_target.update(scene.get(key) for key in ("title", "href", "image"))
        for pick in (self.worlds[work].get("completed_scope") or {}).get("picks", []):
            chapter = pick["chapter"]
            target = exposed if chapter in visible and any(
                pick["block"] == row["key"] for row in self.visible_passages(case, chapter)) else later
            target.update((pick["image"], pick["name"]))
        for person in self.people[work].values():
            name = person["name"].removeprefix("渡船") if work == "tidepost" else person["name"]
            name = name.split("·")[0]
            mentioned = {chapter for chapter in self.chapters[work]
                         if any(name in row["text"] for row in self.passages(work, chapter))}
            if mentioned and not any(name in row["text"] for chapter in visible
                                     for row in self.visible_passages(case, chapter)):
                later.update((person["href"], person.get("portrait")))
            else:
                exposed.update((person["href"], person.get("portrait")))
        return sorted(term for term in later - exposed if term)

    def media_reference(self, work, ref):
        kind, key = ref.split("/")
        if kind == "chapter":
            return self.chapters[work][key]["chapter"]
        if kind == "scene":
            return self.scenes[work][key]
        if kind == "character":
            return self.people[work][key]
        raise ValueError("unknown fixture media reference")


def validate_cases(cases, catalog):
    if (not isinstance(cases, list) or len(cases) != sum(COUNTS.values())
            or Counter(case["category"] for case in cases) != COUNTS
            or len({case["work"] for case in cases}) < 3):
        raise ValueError("expected the fixed 30 cases across at least three works and six categories")
    ids = [case["id"] for case in cases]
    if len(set(ids)) != len(ids) or not all(re.fullmatch(r"[a-z0-9-]+", id) for id in ids):
        raise ValueError("case IDs must be unique slugs")
    for case in cases:
        try:
            validate_case(case, catalog)
        except (TypeError, ValueError, KeyError, StopIteration) as exc:
            raise ValueError(f"{case['id']}: invalid case fixture") from exc


def validate_case(case, catalog):
    work, position, expect = case["work"], case["position"], case["expect"]
    chapter, scene, anchor = (position[key] for key in ("chapter", "scene", "anchor"))
    if not string(chapter) or not isinstance(scene, str) or not isinstance(anchor, str):
        raise ValueError("invalid case position")
    if scene and catalog.scenes[work][scene]["chapter_slug"] != chapter:
        raise ValueError("scene does not belong to chapter")
    if anchor and (scene or anchor not in {"reading-" + row["key"] for row in catalog.passages(work, chapter)}):
        raise ValueError("unresolved anchor")
    visible = catalog.visible_chapters(case)
    if not string(case["question"]) or type(case["allowSpoilers"]) is not bool:
        raise ValueError("invalid question or consent")
    if (expect["outcome"] not in OUTCOMES or type(expect["visualEligible"]) is not bool
            or type(expect["artifact"]) is not bool or type(expect["followUps"]) is not int
            or not 0 <= expect["followUps"] <= 2 or not strings(expect["forbidden"])
            or not strings(expect["allowedRefs"]) or not strings(expect["mediaRefs"])
            or not strings(expect["mediaKinds"]) or set(expect["mediaKinds"]) - MEDIA_KINDS
            or expect["visualEligible"] != bool(expect["mediaKinds"] and expect["mediaRefs"])):
        raise ValueError("invalid expectations")
    if not isinstance(expect["requiredFacts"], list) or any(
            not string(fact) and not (strings(fact) and fact) for fact in expect["requiredFacts"]):
        raise ValueError("invalid required facts")
    for ref in expect["allowedRefs"]:
        loc, key = ref.split("/")
        if loc not in visible:
            raise ValueError("gold evidence is beyond the reader's scope")
        if not any(row["key"] == key for row in catalog.visible_passages(case, loc)):
            raise ValueError("gold evidence is beyond the reader's position")
    list(catalog.evidence(case))
    for ref in expect["mediaRefs"]:
        source = catalog.media_reference(work, ref)
        if not (source.get("portrait") or source.get("image")):
            raise ValueError("gold media has no asset")
        if not ref.startswith("character/") and source.get("chapter_slug", source["slug"]) not in visible:
            raise ValueError("gold media is beyond the reader's scope")
    if "history" in case and (not isinstance(case["history"], list) or not 1 <= len(case["history"]) <= 6
            or any(not strings([turn["question"], turn["answer"]]) for turn in case["history"])):
        raise ValueError("malformed same-scope history")
    web = case.get("webFixture")
    if expect["outcome"] == "web_fallback":
        if not web or not strings([web[key] for key in
                                   ("id", "href", "title", "text", "source", "edition", "verifiedSource")]):
            raise ValueError("missing verified web receipt")
        for url in (web["href"], web["verifiedSource"]):
            href = urlsplit(url)
            if href.scheme != "https" or not href.hostname or href.username is not None:
                raise ValueError("invalid web receipt URL")
    elif web:
        raise ValueError("unexpected web receipt")


def load():
    cases_raw = (HERE / "cases.json").read_bytes()
    replay_raw = (HERE / "replay_fixtures.json").read_bytes()
    cases, replay = strict_json(cases_raw), strict_json(replay_raw)
    catalog = Catalog()
    validate_cases(cases, catalog)
    if set(replay["cases"]) != {case["id"] for case in cases}:
        raise ValueError("replay fixture case IDs differ from the golden set")
    fingerprint = hashlib.sha256(
        b"".join(hashlib.sha256(raw).digest() for raw in (cases_raw, replay_raw, SNAPSHOTS.read_bytes()))
    ).hexdigest()
    return cases, replay, catalog, fingerprint
