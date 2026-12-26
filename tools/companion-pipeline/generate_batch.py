#!/usr/bin/env python3
"""
Resumable, spend-capped multi-provider batch sprite generator for Folio chat companions.

Pipeline per character (under <workspace>/characters/<work>/<char>/):
  1. reference.png                  2.5-head Chibi 3-view turnaround anchored to source-portrait.*
  2. raw_chroma/<tag>_chroma.png    Action sprite sheets (idle 2x2, walk 4x2, shy 2x2, optional roll 4x2)

Providers:
  - prompt-pack : zero-spend deterministic prompt + reference bundle export
  - openai      : Official OpenAI /v1/images/edits (MEDIA_AI_API_KEY or OPENAI_API_KEY, default gpt-image-2)
                  Supports native RGBA transparent PNGs (--background transparent) or solid chroma!
  - magpie      : Magpie OpenAI-compatible gateway (MAGPIE_BASE_URL + MAGPIE_API_KEY)
  - gemini      : Gemini native image generation (GEMINI_API_KEY, OPS_GEMINI_IMAGE_MODEL)
  - ark         : Volcengine Ark Seedream (ARK_API_KEY, ARK_IMAGE_MODEL)

Safety:
  - Strict spend cap (--max-images, default 12).
  - Per-step .receipt.json idempotency so completed assets are NEVER regenerated or double-billed unless --force.
  - Supports --dry-run to preview exact generation plan before spending.
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_CHROMA_HEX = "#00FF00"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def load_dotenv_into_env(dotenv_path: Path) -> None:
    if not dotenv_path.exists():
        return
    for raw_line in dotenv_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


def build_reference_prompt(spec: dict[str, Any], has_style_anchor: bool = False) -> str:
    name = spec.get("displayName") or spec["characterId"]
    work = spec.get("workTitle") or spec["workId"]
    role = spec.get("role") or ""
    notes = spec.get("visualNotes") or ""
    extra = f" Character personality/role: {role}." if role else ""
    extra += f" Extra visual details: {notes}." if notes else ""
    if has_style_anchor:
        anchor_clause = (
            "Image 1 is the target character's official portrait (copy ONLY Image 1's identity, species/body type, "
            "face, hair/fur, eyes, accessories, and outfit — do NOT copy any clothing, hairstyle, or character "
            "features from Image 2!). Image 2 is strictly a house art-style & layout template: match Image 2's "
            "EXACT 2.5-head-tall anime chibi proportions, crisp dark-charcoal ink outline weight, soft flat cel-shading, "
            "and 3-view horizontal turnaround layout (Front view left, 3/4 view facing RIGHT center, pure Side Profile "
            "facing RIGHT right)."
        )
    else:
        anchor_clause = (
            "Show 3 full-body views side-by-side: Front view (left), 3/4 view facing RIGHT (center), pure Side Profile "
            "facing RIGHT (right). Crisp dark-charcoal anime ink outlines, clean flat cel-shading."
        )
    return (
        f"Create a clean 2D anime chibi 3-view turnaround character reference sheet of {name} from {work}.{extra} "
        f"{anchor_clause} "
        f"Keep hands empty (no oversized weapons or props), feet/paws aligned cleanly on a horizontal baseline, "
        f"generous margin around head/ears/hat and feet, solid flat off-white paper background (#F4F3EE), "
        f"NO cast shadow on ground, NO text, NO labels, NO borders."
    )


def build_sheet_prompt(spec: dict[str, Any], action: dict[str, Any], background_mode: str) -> str:
    tag = action["tag"]
    cols = int(action["cols"])
    rows = int(action["rows"])
    total = cols * rows
    name = spec.get("displayName") or spec["characterId"]
    action_hints = spec.get("actionHints") if isinstance(spec.get("actionHints"), dict) else {}
    custom_hint = action_hints.get(tag, "")
    visual_notes = spec.get("visualNotes") or ""

    default_guides = {
        "idle": (
            f"a {cols}x{rows} ({total}-frame) subtle standing idle loop in 3/4 view facing RIGHT (matching the center view of the reference): "
            "Frame 1 (top-left) calm relaxed standing neutral pose with eyes open; "
            "Frame 2 (top-right) eyes gently closed mid-blink with subtle relaxed inhale; "
            "Frame 3 (bottom-left) eyes open again with gentle breath lift and soft hair/clothing sway; "
            "Frame 4 (bottom-right) smooth settle back toward Frame 1 neutral stance."
        ),
        "walk": (
            f"a {cols}x{rows} ({total}-frame) seamless side-profile walking cycle facing RIGHT (matching the rightmost side view of the reference): "
            "Top row Frames 1-4: Frame 1 right-leg forward contact stride, Frame 2 down/cushion low point, Frame 3 passing leg mid-step, Frame 4 up/push-off high point; "
            "Bottom row Frames 5-8: Frame 5 left-leg forward contact stride, Frame 6 down/cushion low point, Frame 7 passing leg mid-step, Frame 8 up/push-off returning cleanly to Frame 1. "
            "Maintain strictly consistent 2.5-head chibi scale, identical head size, and a level invisible foot ground line across all 8 cells."
        ),
        "shy": (
            f"a {cols}x{rows} ({total}-frame) expressive bashful/flustered reaction in 3/4 view facing RIGHT (matching the center view of the reference): "
            "Frame 1 (top-left) cute startled blink leaning back slightly; "
            "Frame 2 (top-right) rosy blush rising on cheeks with hands lifting shyly; "
            "Frame 3 (bottom-left) peak bashful expression glancing slightly aside with warm blush; "
            "Frame 4 (bottom-right) settling gently with a shy smile back toward neutral stance."
        ),
        "roll": (
            f"a {cols}x{rows} ({total}-frame) playful forward somersault/tumble facing RIGHT: "
            "Frame 1 crouch anticipation; Frame 2 hands reaching down; Frame 3 tight forward tuck; "
            "Frame 4 mid-roll inverted tuck; Frame 5 continuing roll; Frame 6 uncurling onto feet; "
            "Frame 7 low landing cushion; Frame 8 upright cheerful standing recovery matching idle scale."
        ),
    }
    motion = custom_hint if custom_hint else default_guides.get(
        tag,
        f"a {cols}x{rows} ({total}-frame) smooth '{tag}' animation sequence facing RIGHT.",
    )
    notes_clause = f" Preserve exact details: {visual_notes}." if visual_notes else ""

    if background_mode == "transparent":
        bg_clause = (
            "100% pure transparent alpha background everywhere around the character — ZERO background color, "
            "ZERO checkerboard pattern, ZERO cast shadows on the ground, ZERO grid lines, ZERO borders, ZERO numbers or text."
        )
    else:
        chroma_hex = spec.get("chromaHex") or DEFAULT_CHROMA_HEX
        bg_clause = (
            f"Solid uniform flat pure chroma-key background ({chroma_hex}) everywhere — ZERO gradients, "
            f"ZERO cast shadows on ground, ZERO grid lines, ZERO borders, ZERO numbers or text."
        )

    return (
        f"Generate a strictly aligned {cols} columns by {rows} rows 2D anime chibi sprite sheet ({total} equal rectangular cells, "
        f"reading left-to-right, top-to-bottom) of the EXACT SAME 2.5-head-tall chibi character {name} from the provided 3-view "
        f"turnaround reference sheet, performing {motion}{notes_clause} "
        f"CRITICAL TECHNICAL RULES: "
        f"1) Match the reference sheet's EXACT 2.5-head chibi proportions, dark-charcoal anime ink outline weight, flat cel-shading, "
        f"hairstyle, eye color, and outfit in every single cell (keep hands empty unless specified); "
        f"2) {bg_clause} "
        f"3) Keep each pose cleanly centered inside its own cell with generous empty margin on all 4 sides so NO hair, ears, cloak, "
        f"or feet touch cell edges or overlap neighboring cells."
    )


def call_gemini(prompt: str, ref_paths: list[Path], aspect: str, model_override: str = "") -> bytes:
    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
    if not api_key:
        raise RuntimeError("Missing GEMINI_API_KEY")
    model = model_override or os.environ.get("OPS_GEMINI_IMAGE_MODEL") or "gemini-nano-banana-3"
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


def call_ark(prompt: str, ref_paths: list[Path], size: str, model_override: str = "") -> bytes:
    api_key = os.environ.get("ARK_API_KEY") or ""
    if not api_key:
        raise RuntimeError("Missing ARK_API_KEY")
    model = model_override or os.environ.get("ARK_IMAGE_MODEL") or "doubao-seedream-5-5-261028"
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


def call_openai_compatible(
    prompt: str,
    ref_paths: list[Path],
    size: str,
    *,
    use_magpie: bool,
    model_override: str = "",
    background_mode: str = "transparent",
    input_fidelity: str = "high",
) -> bytes:
    if use_magpie:
        base = (os.environ.get("MAGPIE_BASE_URL") or "").rstrip("/")
        api_key = os.environ.get("MAGPIE_API_KEY") or ""
        model = model_override or os.environ.get("MAGPIE_IMAGE_MODEL") or "codex/gpt-image-2"
        if not base or not api_key:
            raise RuntimeError("Missing MAGPIE_BASE_URL or MAGPIE_API_KEY")
    else:
        base = (os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
        api_key = os.environ.get("MEDIA_AI_API_KEY") or os.environ.get("OPENAI_API_KEY") or ""
        model = model_override or os.environ.get("OPS_OPENAI_IMAGE_MODEL") or "gpt-image-2"
        if not api_key:
            raise RuntimeError("Missing MEDIA_AI_API_KEY or OPENAI_API_KEY")

    boundary = "----FolioCompanionPipelineBoundary7MA4YWxkTrZu0gW"
    chunks: list[bytes] = []

    def add_field(k: str, v: str) -> None:
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))

    add_field("model", model)
    add_field("prompt", prompt)
    add_field("size", size)
    add_field("output_format", "png")
    add_field("quality", "high")
    if background_mode == "transparent":
        add_field("background", "transparent")
    if not use_magpie and ref_paths and input_fidelity:
        add_field("input_fidelity", input_fidelity)
    if use_magpie:
        add_field("response_format", "b64_json")

    field_name = "image" if (use_magpie and len(ref_paths) == 1) else "image[]"
    for p in ref_paths:
        raw_bytes = p.read_bytes()
        # Sniff magic bytes so renamed .jpg -> reference.png sends true MIME type.
        if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            mime, fname = "image/png", f"{p.stem}.png"
        elif raw_bytes.startswith(b"\xff\xd8\xff"):
            mime, fname = "image/jpeg", f"{p.stem}.jpg"
        elif raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
            mime, fname = "image/webp", f"{p.stem}.webp"
        else:
            mime, fname = "image/png", p.name
        chunks.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{field_name}"; filename="{fname}"\r\n'
            f"Content-Type: {mime}\r\n\r\n".encode("utf-8")
        )
        chunks.append(raw_bytes)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))

    endpoint = f"{base}/images/edits" if ref_paths else f"{base}/images/generations"
    if ref_paths:
        req_body = b"".join(chunks)
        ctype = f"multipart/form-data; boundary={boundary}"
    else:
        json_payload: dict[str, Any] = {
            "model": model,
            "prompt": prompt,
            "size": size,
            "output_format": "png",
            "quality": "high",
        }
        if background_mode == "transparent":
            json_payload["background"] = "transparent"
        if use_magpie:
            json_payload["response_format"] = "b64_json"
        req_body = json.dumps(json_payload).encode("utf-8")
        ctype = "application/json"

    last_err: Exception | None = None
    for attempt in range(3):
        req = urllib.request.Request(
            endpoint,
            data=req_body,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": ctype},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=240) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            data = (body.get("data") or [{}])[0]
            if isinstance(data.get("b64_json"), str):
                return base64.b64decode(data["b64_json"])
            if isinstance(data.get("url"), str):
                with urllib.request.urlopen(data["url"], timeout=60) as img_resp:
                    return img_resp.read()
            raise RuntimeError("OpenAI-compatible endpoint did not return image bytes")
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="ignore")[:500]
            last_err = RuntimeError(f"HTTP {err.code}: {detail}")
            if err.code in (429, 500, 502, 503, 504) and attempt < 2:
                time.sleep(4 * (attempt + 1))
                continue
            raise last_err from err
        except Exception as exc:
            last_err = exc
            if attempt < 2:
                time.sleep(4 * (attempt + 1))
                continue
            raise
    assert last_err is not None
    raise last_err


def aspect_and_size(cols: int, rows: int) -> tuple[str, str]:
    if cols == 4 and rows == 2:
        return "16:9", "1536x1024"
    return "1:1", "1024x1024"


def main() -> int:
    load_dotenv_into_env(Path(".env"))

    parser = argparse.ArgumentParser(description="Batch generate chibi references and sprite sheets.")
    parser.add_argument("--workspace", default=".local/companion-batch", help="Batch workspace directory")
    parser.add_argument("--provider", choices=["prompt-pack", "openai", "magpie", "gemini", "ark"], default="prompt-pack")
    parser.add_argument("--model", default="", help="Explicit image model override (e.g. gpt-image-2)")
    parser.add_argument("--background", choices=["chroma", "transparent"], default="chroma", help="Background mode for action sheets")
    parser.add_argument("--input-fidelity", choices=["high", "low", ""], default="", help="Optional OpenAI edits input_fidelity (gpt-image-1 only)")
    parser.add_argument("--character", action="append", default=[], help="Restrict to <work>/<char>")
    parser.add_argument("--character-file", default="", help="Optional newline-delimited list of <work>/<char> keys")
    parser.add_argument("--work", action="append", default=[], help="Restrict to <work>")
    parser.add_argument("--step", choices=["all", "reference", "sheets"], default="all", help="Generate references only, sheets only, or both")
    parser.add_argument("--style-anchor", default="", help="Optional house chibi turnaround template image passed alongside portrait for references")
    parser.add_argument("--preset", choices=["full", "lite", "idle-only"], default="", help="Override action subset")
    parser.add_argument("--max-images", type=int, default=12, help="Hard spend cap on generated images per run")
    parser.add_argument("--workers", type=int, default=3, help="Concurrent generation workers")
    parser.add_argument("--force", action="store_true", help="Regenerate even if output file already exists")
    parser.add_argument("--dry-run", action="store_true", help="Print generation plan without calling providers")
    args = parser.parse_args()

    ws = Path(args.workspace).resolve()
    chars_root = ws / "characters"
    if not chars_root.exists():
        print(f"[generate_batch] Missing workspace characters dir: {chars_root}", file=sys.stderr)
        return 2

    only_chars: set[str] | None = set(args.character) if args.character else None
    if args.character_file:
        from_file = {line.strip() for line in Path(args.character_file).read_text(encoding="utf-8").splitlines() if line.strip()}
        only_chars = (only_chars | from_file) if only_chars else from_file
    only_works = set(args.work) if args.work else None
    style_anchor = Path(args.style_anchor).resolve() if args.style_anchor else None
    if style_anchor and not style_anchor.exists():
        print(f"[generate_batch] Missing --style-anchor: {style_anchor}", file=sys.stderr)
        return 2
    preset_tags = {
        "idle-only": {"idle"},
        "lite": {"idle", "walk"},
        "full": {"idle", "walk", "shy", "roll"},
    }.get(args.preset)

    bg_mode = args.background if args.provider in ("openai", "magpie") else "chroma"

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
        if args.step in ("all", "reference") and (args.force or not ref_path.exists()):
            ref_inputs = []
            if portrait:
                ref_inputs.append(str(portrait))
            if style_anchor:
                ref_inputs.append(str(style_anchor))
            tasks.append({
                "assetKey": key,
                "step": "reference",
                "outputPath": str(ref_path),
                "receiptPath": str(cdir / ".reference.receipt.json"),
                "referenceInputs": ref_inputs,
                "aspect": "16:9",
                "size": "1536x1024",
                "background": "chroma",
                "prompt": build_reference_prompt(spec, has_style_anchor=bool(style_anchor)),
            })

        if args.step in ("all", "sheets"):
            for action in spec.get("actions") or []:
                tag = action["tag"]
                if preset_tags and tag not in preset_tags:
                    continue
                out_path = cdir / "raw_chroma" / f"{tag}_chroma.png"
                existing = any((cdir / "raw_chroma" / f"{tag}_chroma.{ext}").exists() for ext in ("png", "jpg", "jpeg"))
                if args.force or not existing:
                    aspect, size = aspect_and_size(int(action["cols"]), int(action["rows"]))
                    # Anchor action sheets STRICTLY to the verified 3-view chibi reference.png so chibi proportions stay locked!
                    refs = [str(ref_path)]
                    tasks.append({
                        "assetKey": key,
                        "step": f"sheet:{tag}",
                        "outputPath": str(out_path),
                        "receiptPath": str(cdir / "raw_chroma" / f".{tag}.receipt.json"),
                        "referenceInputs": refs,
                        "aspect": aspect,
                        "size": size,
                        "background": bg_mode,
                        "prompt": build_sheet_prompt(spec, action, bg_mode),
                    })

    capped = tasks[: max(0, args.max_images)] if args.provider != "prompt-pack" else tasks
    print(
        f"[generate_batch] provider={args.provider}, model={args.model or 'default'}, bg={bg_mode}, "
        f"pending={len(tasks)}, scheduled={len(capped)}, max_images={args.max_images}, workers={args.workers}"
    )

    if args.dry_run:
        for t in capped:
            print(f"  DRY-RUN {t['assetKey']} {t['step']} ({t['size']}, bg={t['background']}) -> {t['outputPath']}")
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

    def execute_one(t: dict[str, Any]) -> tuple[dict[str, Any], bool, str]:
        out_path = Path(t["outputPath"])
        ref_files = [Path(p) for p in t["referenceInputs"] if Path(p).exists()]
        try:
            if args.provider == "gemini":
                img_bytes = call_gemini(t["prompt"], ref_files, t["aspect"], args.model)
            elif args.provider == "ark":
                img_bytes = call_ark(t["prompt"], ref_files, t["size"], args.model)
            else:
                img_bytes = call_openai_compatible(
                    t["prompt"],
                    ref_files,
                    t["size"],
                    use_magpie=(args.provider == "magpie"),
                    model_override=args.model,
                    background_mode=t["background"],
                    input_fidelity=args.input_fidelity,
                )
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(img_bytes)
            Path(t["receiptPath"]).write_text(json.dumps({
                "provider": args.provider,
                "model": args.model or "default",
                "background": t["background"],
                "step": t["step"],
                "assetKey": t["assetKey"],
                "completedAt": utc_now(),
                "bytes": len(img_bytes),
            }, indent=2) + "\n", encoding="utf-8")
            return t, True, f"{len(img_bytes)//1024} KB"
        except Exception as exc:
            return t, False, str(exc)

    completed = 0
    failed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        for t, ok, detail in ex.map(execute_one, capped):
            if ok:
                completed += 1
                print(f"[generate_batch] OK {t['assetKey']} {t['step']} ({detail})", flush=True)
            else:
                failed += 1
                print(f"[generate_batch] FAIL {t['assetKey']} {t['step']}: {detail}", file=sys.stderr, flush=True)

    print(f"[generate_batch] summary: completed={completed}, failed={failed}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
