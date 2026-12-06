"""Load edition-aware companion cases and offline protocol goldens."""

import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def string(value):
    return isinstance(value, str) and bool(value.strip())


def strings(value):
    return isinstance(value, list) and all(map(string, value))


def strict_json(raw):
    def pairs(items):
        result = dict(items)
        if len(items) != len(result):
            raise ValueError("duplicate JSON property")
        return result

    def reject(value):
        raise ValueError(f"invalid JSON constant {value}")

    return json.loads(raw, object_pairs_hook=pairs, parse_constant=reject)


def local_http(base):
    url = urlsplit(base)
    if (url.scheme != "http" or url.hostname not in {"127.0.0.1", "localhost"}
            or url.username is not None or url.query or url.fragment):
        raise ValueError("live reader API must be HTTP on localhost or 127.0.0.1")
    return base.rstrip("/")


def validate_cases(cases):
    if not isinstance(cases, list) or not cases or len({c["id"] for c in cases}) != len(cases):
        raise ValueError("case IDs must be unique")
    for case in cases:
        if not all(string(case[key]) for key in ("id", "work", "edition", "question", "category")):
            raise ValueError("case identity is incomplete")
        position = case["position"]
        kind, chapter, scene = (position[k] for k in ("contextKind", "chapter", "scene"))
        if not all(isinstance(value, str) for value in (chapter, scene)) or (
            kind, bool(chapter), bool(scene)
        ) not in {("work", False, False), ("chapter", True, False), ("scene", True, True)}:
            raise ValueError(f'{case["id"]}: inconsistent context kind')
        if type(case["searches"]) is not int or case["searches"] not in {0, 1}:
            raise ValueError("search count must be zero or one")
        if type(case["localAnswerable"]) is not bool:
            raise ValueError("localAnswerable must be boolean")
        if not strings(case["keyFacts"]) or not case["keyFacts"]:
            raise ValueError("case must provide verified plot or production criteria")
        for url in case["sources"]:
            if not url.startswith(("https://", "/work/")):
                raise ValueError("fixture source is not public")


def load():
    cases_raw = (HERE / "cases.json").read_bytes()
    replay_raw = (HERE / "replay_fixtures.json").read_bytes()
    cases, replay = strict_json(cases_raw), strict_json(replay_raw)
    validate_cases(cases)
    if replay["origin"] != "synthetic protocol goldens" or set(replay["cases"]) != {c["id"] for c in cases}:
        raise ValueError("replay corpus must explicitly identify each synthetic trace")
    return cases, replay, hashlib.sha256(cases_raw + replay_raw).hexdigest()
