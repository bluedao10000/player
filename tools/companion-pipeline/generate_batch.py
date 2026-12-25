#!/usr/bin/env python3
"""
Resumable, spend-capped multi-provider batch sprite generator for Folio chat companions.

Pipeline per character (under <workspace>/characters/<work>/<char>/):
  1. reference.png            2.5-head Chibi standing reference anchored to source-portrait.*
  2. raw_chroma/idle_chroma.png   2x2 (4 frames) gentle idle + blink
  3. raw_chroma/walk_chroma.png   4x2 (8 frames) brisk side-view walk cycle facing right
  4. raw_chroma/shy_chroma.png    2x2 (4 frames) flustered / shy reaction (full preset)
  5. raw_chroma/roll_chroma.png   4x2 (8 frames) playful forward tumble & recovery (full preset)

Providers:
  - prompt-pack : zero-spend deterministic prompt + reference bundle export (for Nano Banana 3 subagents / manual studio)
  - gemini      : Gemini native image generation (GEMINI_API_KEY, OPS_GEMINI_IMAGE_MODEL)
  - openai      : OpenAI / Magpie /v1/images/edits (MAGPIE_BASE_URL + MAGPIE_API_KEY or OPENAI_API_KEY)
  - ark         : Volcengine Ark Seedream (ARK_API_KEY, ARK_IMAGE_MODEL)

Safety:
  - Strict spend cap (--max-images, default 12).
  - Per-step .receipt.json idempotency so completed assets are NEVER regenerated or double-billed unless --force.
  - Supports --dry-run to preview exact generation plan and cost before spending a cent.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

CHROMA_HEX = "#FF00FF"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def build_reference_prompt(spec: dict[str, Any]) -> str:
    name = spec.get("displayName") or spec["characterId"]
    work = spec.get("workTitle") or spec["workId"]
    role = spec.get("role") or ""
    notes = spec.get("visualNotes") or ""
    extra = f" Character personality/role: {role}." if role else ""
    extra += f" Extra visual details: {notes}." if notes else ""
    return (
        f"Create a clean 2D anime game character reference sheet of {name} from {work} in cute 2.5-head-tall "
        f"chibi proportions, faithfully matching the hairstyle, hair color, eye color, facial features, and "
        f"iconic outfit from the provided character portrait.{extra} "
        f"Show a single full-body 3/4 view facing RIGHT, standing upright with feet planted flat on an invisible "
        f"ground line, generous margin around head and feet, crisp cel-shaded dark ink outlines, clean flat anime "
        f"shading, NO cast shadow on ground, NO text, NO labels, NO border frame, solid flat pure magenta "
        f"chroma-key background ({CHROMA_HEX})."
    )


def build_sheet_prompt(spec: dict[str, Any], action: dict[str, Any]) -> str:
    tag = action["tag"]
    cols = int(action["cols"])
    rows = int(action["rows"])
    total = cols * rows
    name = spec.get("displayName") or spec["characterId"]

    motion_guides = {
        "idle": (
            f"a {cols}x{rows} ({total}-frame) subtle standing idle loop: "
            "Frame 1 neutral calm relaxed standing pose; "
            "Frame 2 eyes gently closed mid-blink with subtle inhale; "
            "Frame 3 eyes open with slight gentle breath lift and soft hair/sleeve sway; "
            "Frame 4 smooth return toward Frame 1 neutral stance."
        ),
        "walk": (
            f"a {cols}x{rows} ({total}-frame) seamless side-view walking cycle facing RIGHT: "
            "Frames 1-4 right-leg contact, down/squash, passing, up/lift; "
            "Frames 5-8 mirror left-leg contact, down/squash, passing, up/lift returning cleanly to Frame 1. "
            "Maintain strictly consistent head size, outfit, and foot ground baseline across all 8 cells."
        ),
        "shy": (
            f"a {cols}x{rows} ({total}-frame) bashful/flustered reaction facing RIGHT: "
            "Frame 1 surprised slight lean back with wide eyes; "
            "Frame 2 soft rosy blush rising on cheeks with hands lifting near chest/cheeks; "
            "Frame 3 peak shy fidgeting glancing slightly aside with gentle blush; "
            "Frame 4 sheepish settling pose ready to return to idle."
        ),
        "roll": (
            f"a {cols}x{rows} ({total}-frame) playful forward somersault/tumble facing RIGHT: "
            "Frame 1 crouch anticipation; Frame 2 hands reaching down; Frame 3 tuck into tight forward roll; "
            "Frame 4 mid-roll inverted tuck; Frame 5 continuing forward roll; Frame 6 uncurling onto feet; "
            "Frame 7 low landing cushion; Frame 8 upright cheerful standing recovery matching idle scale."
        ),
    }
    motion = motion_guides.get(
        tag,
        f"a {cols}x{rows} ({total}-frame) smooth '{tag}' animation sequence facing RIGHT.",
    )
    return (
        f"Generate a strictly aligned {cols} columns by {rows} rows sprite sheet grid ({total} equal rectangular cells, "
        f"reading left-to-right, top-to-bottom) of the exact same chibi character {name} from the reference image, "
        f"performing {motion} "
        f"CRITICAL RULES: 100% identical character outfit, colors, proportions, and cel-shaded line weight in every cell; "
        f"solid uniform flat pure magenta background ({CHROMA_HEX}) with ZERO gradients, ZERO shadows on ground, "
        f"ZERO grid lines, ZERO borders, ZERO numbers or text; keep every pose fully inside its cell with generous padding."
    )


def call_gemini(prompt: str, ref_paths: list[Path], aspect: str) -> bytes:
    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY")
    model = os.environ.get("OPS_GEMINI_IMAGE_MODEL") or "gemini-nano-banana-3"
    parts: list[dict[str, Any]] = []
    for p in ref_paths:
        mime = "image/png" if p.suffix.lower() == ".png" else ("image/webp" if p.suffix.lower() == ".webp" else "image/jpeg")
        parts.append({"inlineData": {"mimeType": mime, "data": base64.b64encode(p.read_bytes()).decode("ascii")}})
    parts.append({"text": prompt})
    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": aspect, "imageSize": "2K"},
        },
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    for cand in body.get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            if part.get("thought") is True:
                continue
            inline = part.get("inlineData") or {}
            if isinstance(inline.get("data"), str) and str(inline.get("mimeType", "")).startswith("image/"):
                return base64.b64decode(inline["data"])
    raise RuntimeError("Gemini did not return an image payload")


def call_ark(prompt: str, ref_paths: list[Path], size: str) -> bytes:
    api_key = os.environ.get("ARK_API_KEY") or ""
    if not api_key:
        raise RuntimeError("Missing ARK_API_KEY")
    model = os.environ.get("ARK_IMAGE_MODEL") or "doubao-seedream-5-5-261028"
    payload: dict[str, Any] = {
        "model": model,
        "prompt": prompt,
        "size": size,
        "response_format": "b64_json",
        "watermark": False,
    }
    if ref_paths:
        encoded = []
        for p in ref_paths:
            mime = "image/png" if p.suffix.lower() == ".png" else ("image/webp" if p.suffix.lower() == ".webp" else "image/jpeg")
            encoded.append(f"data:{mime};base64,{base64.b64encode(p.read_bytes()).decode('ascii')}")
        payload["image"] = encoded[0] if len(encoded) == 1 else encoded
    req = urllib.request.Request(
        "https://ark.cn-beijing.volces.com/api/v3/images/generations",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    data = (body.get("data") or [{}])[0]
    if isinstance(data.get("b64_json"), str):
        return base64.b64decode(data["b64_json"])
    if isinstance(data.get("url"), str):
        with urllib.request.urlopen(data["url"], timeout=60) as img_resp:
            return img_resp.read()
    raise RuntimeError("Ark did not return image bytes")


def call_openai_compatible(prompt: str, ref_paths: list[Path], size: str) -> bytes:
    base = (os.environ.get("MAGPIE_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
    api_key = os.environ.get("MAGPIE_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
    if not api_key:
        raise RuntimeError("Missing MAGPIE_API_KEY or OPENAI_API_KEY")
    model = os.environ.get("MAGPIE_IMAGE_MODEL") or os.environ.get("OPS_OPENAI_IMAGE_MODEL") or "gpt-image-2"

    boundary = "----FolioCompanionPipelineBoundary7MA4YWxkTrZu0gW"
    chunks: list[bytes] = []

    def add_field(k: str, v: str) -> None:
        chunks.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode("utf-8"))

    add_field("model", model)
    add_field("prompt", prompt)
    add_field("size", size)
    add_field("output_format", "png")
    add_field("quality", "high")
    add_field("response_format", "b64_json")

    field_name = "image" if len(ref_paths) == 1 else "image[]"
    for p in ref_paths:
        mime = "image/png" if p.suffix.lower() == ".png" else ("image/webp" if p.suffix.lower() == ".webp" else "image/jpeg")
        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"; filename=\"{p.name}\"\r\n"
            f"Content-Type: {mime}\r\n\r\n".encode("utf-8")
        )
        chunks.append(p.read_bytes())
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))

    endpoint = f"{base}/images/edits" if ref_paths else f"{base}/images/generations"
    req = urllib.request.Request(
        endpoint,
        data=b"".join(chunks) if ref_paths else json.dumps({
            "model": model, "prompt": prompt, "size": size, "output_format": "png", "quality": "high", "response_format": "b64_json",
        }).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": f"multipart/form-data; boundary={boundary}" if ref_paths else "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    data = (body.get("data") or [{}])[0]
    if isinstance(data.get("b64_json"), str):
        return base64.b64decode(data["b64_json"])
    raise RuntimeError("OpenAI-compatible endpoint did not return b64_json")


def aspect_and_size(cols: int, rows: int) -> tuple[str, str]:
    if cols == 4 and rows == 2:
        return "16:9", "1536x1024"
    return "1:1", "1024x1024"


def main() -> int:
    parser = argparse.ArgumentParser(description="Batch generate chibi references and chroma sprite sheets.")
    parser.add_argument("--workspace", default=".local/companion-batch", help="Batch workspace directory")
    parser.add_argument("--provider", choices=["prompt-pack", "gemini", "openai", "ark"], default="prompt-pack")
    parser.add_argument("--character", action="append", default=[], help="Restrict to <work>/<char>")
    parser.add_argument("--work", action="append", default=[], help="Restrict to <work>")
    parser.add_argument("--preset", choices=["full", "lite", "idle-only"], default="", help="Override action subset")
    parser.add_argument("--max-images", type=int, default=12, help="Hard spend cap on generated images per run")
    parser.add_argument("--force", action="store_true", help="Regenerate even if output file already exists")
    parser.add_argument("--dry-run", action="store_true", help="Print generation plan without calling providers")
    args = parser.parse_args()

    ws = Path(args.workspace).resolve()
    chars_root = ws / "characters"
    if not chars_root.exists():
        print(f"[generate_batch] Missing workspace characters dir: {chars_root}", file=sys.stderr)
        return 2

    only_chars = set(args.character) if args.character else None
    only_works = set(args.work) if args.work else None
    preset_tags = {
        "idle-only": {"idle"},
        "lite": {"idle", "walk"},
        "full": {"idle", "walk", "shy", "roll"},
    }.get(args.preset)

    tasks: list[dict[str, Any]] = []
    for spec_path in sorted(chars_root.glob("*/*/spec.json")):
        cdir = spec_path.parent
        work_id, char_id = cdir.parent.name, cdir.name
        key = f"{work_id}/{char_id}"
        if only_chars and key not in only_chars:
            continue
        if only_works and work_id not in only_works:
            continue
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        portrait = next(iter(sorted(cdir.glob("source-portrait.*"))), None)
        ref_path = cdir / "reference.png"
        if args.force or not ref_path.exists():
            tasks.append({
                "assetKey": key,
                "step": "reference",
                "outputPath": str(ref_path),
                "receiptPath": str(cdir / ".reference.receipt.json"),
                "referenceInputs": [str(portrait)] if portrait else [],
                "aspect": "1:1",
                "size": "1024x1024",
                "prompt": build_reference_prompt(spec),
            })

        for action in spec.get("actions") or []:
            tag = action["tag"]
            if preset_tags and tag not in preset_tags:
                continue
            out_path = cdir / "raw_chroma" / f"{tag}_chroma.png"
            existing = any((cdir / "raw_chroma" / f"{tag}_chroma.{ext}").exists() for ext in ("png", "jpg", "jpeg"))
            if args.force or not existing:
                aspect, size = aspect_and_size(int(action["cols"]), int(action["rows"]))
                refs = [str(ref_path)]
                if portrait:
                    refs.append(str(portrait))
                tasks.append({
                    "assetKey": key,
                    "step": f"sheet:{tag}",
                    "outputPath": str(out_path),
                    "receiptPath": str(cdir / "raw_chroma" / f".{tag}.receipt.json"),
                    "referenceInputs": refs,
                    "aspect": aspect,
                    "size": size,
                    "prompt": build_sheet_prompt(spec, action),
                })

    capped = tasks[: max(0, args.max_images)] if args.provider != "prompt-pack" else tasks
    print(f"[generate_batch] provider={args.provider}, pending={len(tasks)}, scheduled={len(capped)}, max_images={args.max_images}")

    if args.dry_run:
        for t in capped:
            print(f"  DRY-RUN {t['assetKey']} {t['step']} -> {t['outputPath']}")
        return 0

    if args.provider == "prompt-pack":
        pack_path = ws / "prompt-pack.json"
        pack_path.write_text(json.dumps({
            "schemaVersion": 1,
            "generatedAt": utc_now(),
            "taskCount": len(capped),
            "tasks": capped,
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[generate_batch] wrote zero-spend prompt pack ({len(capped)} tasks) -> {pack_path}")
        return 0

    completed = 0
    failed = 0
    for t in capped:
        out_path = Path(t["outputPath"])
        ref_files = [Path(p) for p in t["referenceInputs"] if Path(p).exists()]
        try:
            if args.provider == "gemini":
                img_bytes = call_gemini(t["prompt"], ref_files, t["aspect"])
            elif args.provider == "ark":
                img_bytes = call_ark(t["prompt"], ref_files, t["size"])
            else:
                img_bytes = call_openai_compatible(t["prompt"], ref_files, t["size"])
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(img_bytes)
            Path(t["receiptPath"]).write_text(json.dumps({
                "provider": args.provider,
                "step": t["step"],
                "assetKey": t["assetKey"],
                "completedAt": utc_now(),
                "bytes": len(img_bytes),
            }, indent=2) + "\n", encoding="utf-8")
            completed += 1
            print(f"[generate_batch] OK {t['assetKey']} {t['step']} ({len(img_bytes)//1024} KB)")
        except Exception as exc:
            failed += 1
            print(f"[generate_batch] FAIL {t['assetKey']} {t['step']}: {exc}", file=sys.stderr)

    print(f"[generate_batch] summary: completed={completed}, failed={failed}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
