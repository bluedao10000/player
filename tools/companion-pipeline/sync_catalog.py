#!/usr/bin/env python3
"""
Sync published Folio works and characters into a resumable local batch workspace.

Reads only public read-only catalog APIs (or an offline JSON snapshot via --snapshot)
and prepares per-character workspace directories:
  <workspace>/roster.json
  <workspace>/characters/<work>/<character>/spec.json
  <workspace>/characters/<work>/<character>/source-portrait.<ext>

Idempotent: never overwrites existing calibration overrides, generated sheets, or
already-downloaded portraits unless --force-portraits is set.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
IMAGE_DIGEST_RE = re.compile(r"(?:/i/|/art/(?:portraits|episode-scenes)/)([a-f0-9]{64})")


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def http_get_bytes(url: str, timeout: int = 20) -> tuple[bytes, str]:
    req = urllib.request.Request(url, headers={"User-Agent": "folio-companion-pipeline/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        ctype = resp.headers.get("Content-Type", "")
        return resp.read(), ctype


def http_get_json(url: str, timeout: int = 20) -> Any:
    raw, _ = http_get_bytes(url, timeout=timeout)
    return json.loads(raw.decode("utf-8"))


def resolve_portrait_url(portrait: str | None, api_origin: str, image_origin: str) -> str | None:
    if not portrait or not isinstance(portrait, str):
        return None
    if portrait.startswith(("http://", "https://")):
        return portrait
    m = IMAGE_DIGEST_RE.search(portrait)
    if m and image_origin:
        return f"{image_origin.rstrip('/')}/i/{m.group(1)}"
    if portrait.startswith("/i/") and image_origin:
        return f"{image_origin.rstrip('/')}{portrait}"
    if portrait.startswith("/") and api_origin:
        return f"{api_origin.rstrip('/')}{portrait}"
    return None


def ext_from_content_type(ctype: str, url: str) -> str:
    lower = ctype.lower()
    if "png" in lower or url.lower().endswith(".png"):
        return ".png"
    if "webp" in lower or url.lower().endswith(".webp"):
        return ".webp"
    if "jpeg" in lower or "jpg" in lower or url.lower().endswith((".jpg", ".jpeg")):
        return ".jpg"
    return ".png"


def default_action_specs(preset: str) -> list[dict[str, Any]]:
    if preset == "idle-only":
        return [
            {"tag": "idle", "cols": 2, "rows": 2, "durationMs": 300, "direction": "forward", "standFrames": [0, 1, 2, 3]},
        ]
    if preset == "lite":
        return [
            {"tag": "idle", "cols": 2, "rows": 2, "durationMs": 300, "direction": "forward", "standFrames": [0, 1, 2, 3]},
            {"tag": "walk", "cols": 4, "rows": 2, "durationMs": 100, "direction": "forward", "standFrames": [0, 1, 2, 3, 4, 5, 6, 7]},
        ]
    return [
        {"tag": "idle", "cols": 2, "rows": 2, "durationMs": 300, "direction": "forward", "standFrames": [0, 1, 2, 3]},
        {"tag": "walk", "cols": 4, "rows": 2, "durationMs": 100, "direction": "forward", "standFrames": [0, 1, 2, 3, 4, 5, 6, 7]},
        {"tag": "shy", "cols": 2, "rows": 2, "durationMs": 200, "direction": "forward", "standFrames": [0, 1, 2, 3]},
        {"tag": "roll", "cols": 4, "rows": 2, "durationMs": 120, "direction": "forward", "standFrames": [7]},
    ]


def cast_alias(name: Any) -> str | None:
    if not isinstance(name, str) or not name.strip():
        return None
    return "cast-" + hashlib.sha256(name.strip().encode("utf-8")).hexdigest()[:12]


def detect_character_stage(char_dir: Path, dist_dir: Path, qa_dir: Path) -> str:
    qc_path = qa_dir / "qc-report.json"
    if (dist_dir / "atlas.png").exists() and (dist_dir / "character.json").exists() and qc_path.exists():
        try:
            verdict = json.loads(qc_path.read_text(encoding="utf-8")).get("verdict")
            if verdict == "PASS":
                return "qa_passed"
            return "qa_failed"
        except Exception:
            return "normalized"
    raw_dir = char_dir / "raw_chroma"
    if raw_dir.exists() and any(raw_dir.glob("*_chroma.*")):
        return "sheets_ready"
    if (char_dir / "reference.png").exists():
        return "reference_ready"
    if any(char_dir.glob("source-portrait.*")):
        return "portrait_ready"
    return "pending_portrait"


def load_live_catalog(api_origin: str, work_filter: set[str] | None, workers: int) -> list[dict[str, Any]]:
    disc = http_get_json(f"{api_origin.rstrip('/')}/api/v1/knowledge/discovery")
    items = disc.get("items") or []
    slugs = [it["slug"] for it in items if isinstance(it, dict) and isinstance(it.get("slug"), str)]
    if work_filter:
        slugs = [s for s in slugs if s in work_filter]

    def fetch_world(slug: str) -> dict[str, Any]:
        data = http_get_json(f"{api_origin.rstrip('/')}/api/v1/knowledge/worlds/{urllib.parse.quote(slug)}")
        world = data.get("world") if isinstance(data.get("world"), dict) else data
        return {
            "workId": slug,
            "workTitle": world.get("title") or slug,
            "intro": world.get("intro") or "",
            "chapters": data.get("chapters") or world.get("chapters") or [],
            "characters": data.get("characters") or world.get("characters") or [],
        }

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        return list(ex.map(fetch_world, slugs))


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync Folio catalog into companion batch workspace.")
    parser.add_argument("--workspace", default=".local/companion-batch", help="Batch workspace directory")
    parser.add_argument("--api-origin", default=os.environ.get("FOLIO_PUBLIC_ORIGIN", ""), help="Public API origin, e.g. https://www.example.org")
    parser.add_argument("--image-origin", default=os.environ.get("FOLIO_IMAGE_PUBLIC_ORIGIN", ""), help="Public image origin, e.g. https://img.example.org")
    parser.add_argument("--snapshot", default="", help="Optional offline JSON snapshot file instead of live HTTP")
    parser.add_argument("--work", action="append", default=[], help="Restrict to one or more work slugs")
    parser.add_argument("--character", action="append", default=[], help="Restrict to <work>/<character> keys")
    parser.add_argument("--preset", choices=["full", "lite", "idle-only"], default="full", help="Default action strip preset for new specs")
    parser.add_argument("--asset-version", default=datetime.now(timezone.utc).strftime("%Y.%m.%d-v1"), help="Default assetVersion for newly created specs")
    parser.add_argument("--skip-portraits", action="store_true", help="Do not download portrait images")
    parser.add_argument("--force-portraits", action="store_true", help="Re-download portrait images even if cached")
    parser.add_argument("--workers", type=int, default=6, help="Concurrent HTTP workers")
    args = parser.parse_args()

    ws = Path(args.workspace).resolve()
    ws.mkdir(parents=True, exist_ok=True)

    work_filter = set(args.work) if args.work else None
    char_filter = set(args.character) if args.character else None

    if args.snapshot:
        snap = json.loads(Path(args.snapshot).read_text(encoding="utf-8"))
        worlds = snap["worlds"] if isinstance(snap, dict) and "worlds" in snap else snap
        if work_filter:
            worlds = [w for w in worlds if w.get("workId") in work_filter]
    else:
        if not args.api_origin:
            print("[sync_catalog] ERROR: provide --api-origin (or FOLIO_PUBLIC_ORIGIN) or --snapshot", file=sys.stderr)
            return 2
        worlds = load_live_catalog(args.api_origin, work_filter, args.workers)

    image_origin = args.image_origin
    if not image_origin and args.api_origin:
        parsed = urllib.parse.urlparse(args.api_origin)
        host = parsed.netloc
        if host.startswith("www."):
            image_origin = f"{parsed.scheme}://img.{host[4:]}"

    roster_entries: list[dict[str, Any]] = []
    download_jobs: list[tuple[str, Path, str]] = []

    for world in sorted(worlds, key=lambda item: item["workId"]):
        work_id = world["workId"]
        work_title = world.get("workTitle") or work_id
        if not SLUG_RE.match(work_id):
            continue
        for ch in world.get("characters") or []:
            char_id = ch.get("slug") or ch.get("id") or ""
            if not SLUG_RE.match(char_id):
                continue
            asset_key = f"{work_id}/{char_id}"
            if char_filter and asset_key not in char_filter:
                continue

            display_name = (ch.get("name") or char_id).strip()
            role = (ch.get("role") or "").strip()
            portrait_ref = ch.get("portrait") or ch.get("portraitUrl") or ""
            portrait_url = resolve_portrait_url(portrait_ref, args.api_origin, image_origin)

            char_dir = ws / "characters" / work_id / char_id
            dist_dir = ws / "dist" / work_id / char_id
            qa_dir = ws / "qa" / work_id / char_id
            char_dir.mkdir(parents=True, exist_ok=True)
            (char_dir / "raw_chroma").mkdir(parents=True, exist_ok=True)

            spec_path = char_dir / "spec.json"
            if spec_path.exists():
                spec = json.loads(spec_path.read_text(encoding="utf-8"))
                spec["workTitle"] = work_title
                spec["displayName"] = display_name
                if role and not spec.get("role"):
                    spec["role"] = role
                if portrait_ref:
                    spec["portraitRef"] = portrait_ref
                if portrait_url:
                    spec["portraitUrl"] = portrait_url
            else:
                spec = {
                    "schemaVersion": 1,
                    "workId": work_id,
                    "workTitle": work_title,
                    "characterId": char_id,
                    "displayName": display_name,
                    "subtitle": role[:48] if role else "",
                    "role": role,
                    "castAlias": cast_alias(display_name),
                    "assetVersion": args.asset_version,
                    "baseFacing": "right",
                    "defaultAction": "idle",
                    "preset": args.preset,
                    "actions": default_action_specs(args.preset),
                    "portraitRef": portrait_ref,
                    "portraitUrl": portrait_url,
                    "visualNotes": "",
                }
            spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

            existing_portrait = next(iter(sorted(char_dir.glob("source-portrait.*"))), None)
            if not args.skip_portraits and portrait_url and (args.force_portraits or existing_portrait is None):
                download_jobs.append((asset_key, char_dir, portrait_url))

            roster_entries.append({
                "assetKey": asset_key,
                "workId": work_id,
                "workTitle": work_title,
                "characterId": char_id,
                "displayName": display_name,
                "role": role,
                "castAlias": cast_alias(display_name),
                "portraitRef": portrait_ref,
                "portraitUrl": portrait_url,
                "preset": spec.get("preset", args.preset),
                "assetVersion": spec.get("assetVersion", args.asset_version),
                "charDir": str(char_dir.relative_to(ws)),
                "distDir": str(dist_dir.relative_to(ws)),
                "qaDir": str(qa_dir.relative_to(ws)),
            })

    downloaded = 0
    download_errors: list[dict[str, str]] = []
    if download_jobs:
        def fetch_one(job: tuple[str, Path, str]) -> tuple[str, bool, str]:
            key, cdir, url = job
            try:
                raw, ctype = http_get_bytes(url, timeout=25)
                ext = ext_from_content_type(ctype, url)
                out = cdir / f"source-portrait{ext}"
                out.write_bytes(raw)
                return key, True, out.name
            except Exception as exc:
                return key, False, str(exc)

        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
            for key, ok, info in ex.map(fetch_one, download_jobs):
                if ok:
                    downloaded += 1
                else:
                    download_errors.append({"assetKey": key, "error": info})

    stage_counts: dict[str, int] = {}
    for entry in roster_entries:
        st = detect_character_stage(
            ws / entry["charDir"],
            ws / entry["distDir"],
            ws / entry["qaDir"],
        )
        entry["stage"] = st
        stage_counts[st] = stage_counts.get(st, 0) + 1

    roster = {
        "schemaVersion": 1,
        "syncedAt": utc_now(),
        "totalWorks": len({e["workId"] for e in roster_entries}),
        "totalCharacters": len(roster_entries),
        "stageCounts": stage_counts,
        "downloadErrors": download_errors,
        "characters": roster_entries,
    }
    roster_path = ws / "roster.json"
    roster_path.write_text(json.dumps(roster, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(
        f"[sync_catalog] synced {roster['totalWorks']} works, {roster['totalCharacters']} characters "
        f"(downloaded_portraits={downloaded}, errors={len(download_errors)}) -> {roster_path}"
    )
    print(f"[sync_catalog] stages: {json.dumps(stage_counts, ensure_ascii=False)}")
    return 0 if not download_errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
