#!/usr/bin/env python3
"""
Local deterministic sprite extraction, normalization, and QA pipeline for
folio-chat-companion-demo (adapted from danicat/game-studio sprite_normalize principles).

Supports:
1. Chroma-key (#FF00FF) border flood-fill + anti-aliased alpha matting + magenta despill
   converting opaque chroma sprite sheets into true RGBA PNGs (alpha min=0, max=255).
2. Pilot mode (--pilot idle,walk) or full 24-frame mode across heterogeneous grids:
   - idle: 2x2 (4 frames, indices 0-3, 300ms)
   - walk: 4x2 (8 frames, indices 4-11, 100ms)
   - shy:  2x2 (4 frames, indices 12-15, 200ms)
   - roll: 4x2 (8 frames, indices 16-23, 120ms)
3. Scale consistency across strips (never blows up curled roll frames to standing height).
4. Core-torso horizontal centering (35%-72% vertical band) + grounding (pad=8) + optional
   per-frame anchor calibration offsets from art/calibration.json.
5. Exports:
   - art/raw/<action>.png (clean RGBA sheets)
   - public/characters/maomao/atlas.png (256x256 uniform frames, 8x3 = 2048x768)
   - public/characters/maomao/atlas.json (standard Aseprite JSON with meta.frameTags)
   - art/qa/contact-sheet.png (dual light/dark QA sheet with frame IDs, tags, baselines)
   - art/qa/gait-qc.json (alpha, bounding box, head stability, bleed & stride metrics)
"""

from __future__ import annotations

import argparse
import json
import math
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ART_SOURCE = ROOT / "art" / "source"
ART_RAW = ROOT / "art" / "raw"
ART_QA = ROOT / "art" / "qa"
CALIBRATION_PATH = ROOT / "art" / "calibration.json"
OUT_DIR = ROOT / "public" / "characters" / "maomao"

FRAME_W = 256
FRAME_H = 256
PAD = 8
ALPHA_THRESHOLD = 16
TARGET_STAND_H = 224  # Leaves ~24px top headroom for ribbon/bobbing + 8px bottom pad inside 256px

ACTION_SPECS = [
    {"tag": "idle", "cols": 2, "rows": 2, "durationMs": 300, "direction": "forward", "standFrames": [0, 1, 2, 3]},
    {"tag": "walk", "cols": 4, "rows": 2, "durationMs": 100, "direction": "forward", "standFrames": [0, 1, 2, 3, 4, 5, 6, 7]},
    {"tag": "shy",  "cols": 2, "rows": 2, "durationMs": 200, "direction": "forward", "standFrames": [0, 1, 2, 3]},
    {"tag": "roll", "cols": 4, "rows": 2, "durationMs": 120, "direction": "forward", "standFrames": [7]},
]


@dataclass
class CellExtract:
    tag: str
    local_idx: int
    rgba: np.ndarray  # cropped tight RGBA of subject
    raw_cell_w: int
    raw_cell_h: int
    bbox: tuple[int, int, int, int]  # (x0, y0, x1, y1) inside cell
    edge_touch: dict[str, bool]
    alpha_min: int
    alpha_max: int


def load_calibration() -> dict[str, Any]:
    if CALIBRATION_PATH.exists():
        return json.loads(CALIBRATION_PATH.read_text(encoding="utf-8"))
    return {"stripScaleMultiplier": {}, "frameOffsets": {}, "cellCropOverrides": {}, "standFrameOverrides": {}}


def estimate_cell_bg_color(cell_rgb: np.ndarray) -> np.ndarray:
    """Estimate flat chroma background RGB from the 4px outer border of a cell."""
    h, w, _ = cell_rgb.shape
    border = np.concatenate([
        cell_rgb[:4, :, :].reshape(-1, 3),
        cell_rgb[h - 4:, :, :].reshape(-1, 3),
        cell_rgb[:, :4, :].reshape(-1, 3),
        cell_rgb[:, w - 4:, :].reshape(-1, 3),
    ], axis=0)
    return np.median(border, axis=0).astype(np.float32)


def is_magenta_chroma(bg_rgb: np.ndarray) -> bool:
    """Check whether detected border color is bright magenta/pink chroma-key."""
    r, g, b = float(bg_rgb[0]), float(bg_rgb[1]), float(bg_rgb[2])
    return (r > 180 and b > 180 and g < 110) or ((min(r, b) - g) > 85)


def chroma_key_cell(cell_rgb: np.ndarray, bg_rgb: np.ndarray) -> np.ndarray:
    """
    Remove flat chroma-key background via border flood-fill + smooth 2px edge alpha
    matting + magenta despill so edges are crisp on both light and dark (#0b0e1a) surfaces.
    """
    h, w, _ = cell_rgb.shape
    rgb_f = cell_rgb.astype(np.float32)
    r, g, b = rgb_f[:, :, 0], rgb_f[:, :, 1], rgb_f[:, :, 2]

    # Euclidean distance from estimated cell background color
    dist = np.linalg.norm(rgb_f - bg_rgb.reshape(1, 1, 3), axis=2)

    if is_magenta_chroma(bg_rgb):
        # Magenta dominance: high R and B relative to G
        mag_excess = np.minimum(r, b) - g
        # Hard background threshold: close to bg color OR strongly vivid magenta
        bg_candidate = (dist < 72.0) | ((mag_excess > 75.0) & (dist < 135.0))
    else:
        bg_candidate = dist < 28.0

    # Flood-fill strictly from cell perimeter so interior character pixels are untouched
    bg_mask = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        if bg_candidate[0, x]:
            bg_mask[0, x] = True
            q.append((0, x))
        if bg_candidate[h - 1, x]:
            bg_mask[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if bg_candidate[y, 0] and not bg_mask[y, 0]:
            bg_mask[y, 0] = True
            q.append((y, 0))
        if bg_candidate[y, w - 1] and not bg_mask[y, w - 1]:
            bg_mask[y, w - 1] = True
            q.append((y, w - 1))

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not bg_mask[ny, nx] and bg_candidate[ny, nx]:
                bg_mask[ny, nx] = True
                q.append((ny, nx))

    # Also catch enclosed background holes (e.g. between arm and torso, or hair-braid gap) that are vivid magenta
    if is_magenta_chroma(bg_rgb):
        pure_mag_hole = (
            ((dist < 48.0) & (mag_excess > 120.0) & (r > 185.0) & (b > 185.0) & (g < 85.0))
            | ((mag_excess > 72.0) & (r > 130.0) & (b > 130.0) & (g < 68.0) & (np.abs(r - b) < 42.0))
        )
        bg_mask |= pure_mag_hole

    # Compute initial alpha
    alpha = np.where(bg_mask, 0.0, 255.0).astype(np.float32)

    # Identify 2px boundary ring on the foreground side adjacent to bg_mask for soft alpha + despill
    fg_mask = ~bg_mask
    dilated_bg1 = np.zeros_like(bg_mask)
    dilated_bg1[1:, :] |= bg_mask[:-1, :]
    dilated_bg1[:-1, :] |= bg_mask[1:, :]
    dilated_bg1[:, 1:] |= bg_mask[:, :-1]
    dilated_bg1[:, :-1] |= bg_mask[:, 1:]
    ring1 = fg_mask & dilated_bg1

    dilated_bg2 = np.zeros_like(bg_mask)
    dilated_bg2[1:, :] |= dilated_bg1[:-1, :]
    dilated_bg2[:-1, :] |= dilated_bg1[1:, :]
    dilated_bg2[:, 1:] |= dilated_bg1[:, :-1]
    dilated_bg2[:, :-1] |= dilated_bg1[:, 1:]
    ring2 = fg_mask & dilated_bg2 & ~ring1

    dilated_bg3 = np.zeros_like(bg_mask)
    dilated_bg3[1:, :] |= dilated_bg2[:-1, :]
    dilated_bg3[:-1, :] |= dilated_bg2[1:, :]
    dilated_bg3[:, 1:] |= dilated_bg2[:, :-1]
    dilated_bg3[:, :-1] |= dilated_bg2[:, 1:]
    ring3 = fg_mask & dilated_bg3 & ~ring1 & ~ring2

    out_rgb = rgb_f.copy()
    if is_magenta_chroma(bg_rgb):
        # Soft feathering & color unmixing for ring1 / ring2 / ring3 magenta-blended edge pixels
        for ring, strength, alpha_cut in ((ring1, 1.0, True), (ring2, 0.85, True), (ring3, 0.55, False)):
            ys, xs = np.where(ring)
            if len(ys) == 0:
                continue
            pr = out_rgb[ys, xs, 0]
            pg = out_rgb[ys, xs, 1]
            pb = out_rgb[ys, xs, 2]
            me = np.minimum(pr, pb) - pg
            # Also detect purple-magenta cast on dark hair/outline edges (B & R both above G)
            pink_cast = np.maximum(me, (0.5 * (pr + pb) - pg) * 0.85)
            spill = np.clip((pink_cast - 16.0) / 115.0, 0.0, 1.0) * strength
            if alpha_cut:
                pixel_dist = dist[ys, xs]
                soft_a = np.where(
                    pink_cast > 22.0,
                    np.clip((pixel_dist - 62.0) / 135.0, 0.0, 1.0) * 255.0,
                    255.0,
                )
                alpha[ys, xs] = np.minimum(alpha[ys, xs], np.where(spill > 0.06, soft_a, 255.0))
            despill_mask = pink_cast > 15.0
            if np.any(despill_mask):
                iy, ix = ys[despill_mask], xs[despill_mask]
                # Pull excess R & B cleanly down toward G so dark outlines stay crisp neutral/teal on #0b0e1a
                g_val = out_rgb[iy, ix, 1]
                r_val = out_rgb[iy, ix, 0]
                b_val = out_rgb[iy, ix, 2]
                # Preserve dark burgundy skirt (where R >> B) while stripping symmetric magenta (R ≈ B >> G)
                is_magenta_fringe = (b_val - g_val) > 12.0
                if np.any(is_magenta_fringe):
                    my, mx = iy[is_magenta_fringe], ix[is_magenta_fringe]
                    mg = out_rgb[my, mx, 1]
                    mr = out_rgb[my, mx, 0]
                    mb = out_rgb[my, mx, 2]
                    excess = np.maximum(0.0, np.minimum(mr, mb) - mg - 8.0)
                    out_rgb[my, mx, 0] = np.clip(mr - excess * (0.92 * strength), 0.0, 255.0)
                    out_rgb[my, mx, 2] = np.clip(mb - excess * (0.95 * strength), 0.0, 255.0)

    # Zero low-alpha fringe (< ALPHA_THRESHOLD) per Section 5 spec
    alpha_u8 = np.clip(np.round(alpha), 0, 255).astype(np.uint8)
    low = alpha_u8 < ALPHA_THRESHOLD
    alpha_u8[low] = 0
    out_rgb[low] = 0

    # Remove tiny disconnected speckle islands (< 0.15% of largest component) outside main character
    keep = remove_tiny_components(alpha_u8 >= ALPHA_THRESHOLD)
    alpha_u8[~keep] = 0
    out_rgb[~keep] = 0

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[:, :, 3] = alpha_u8
    return rgba


def remove_tiny_components(mask: np.ndarray) -> np.ndarray:
    """Keep main foreground components and drop stray background noise speckles."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    components: list[list[tuple[int, int]]] = []
    ys, xs = np.where(mask)
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if visited[y0, x0]:
            continue
        comp: list[tuple[int, int]] = []
        q = deque([(y0, x0)])
        visited[y0, x0] = True
        while q:
            y, x = q.popleft()
            comp.append((y, x))
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dy == 0 and dx == 0:
                        continue
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not visited[ny, nx]:
                        visited[ny, nx] = True
                        q.append((ny, nx))
        components.append(comp)
    if not components:
        return mask
    max_sz = max(len(c) for c in components)
    min_keep = max(25, int(max_sz * 0.002))
    out = np.zeros((h, w), dtype=bool)
    for comp in components:
        if len(comp) >= min_keep:
            for y, x in comp:
                out[y, x] = True
    return out


def process_raw_sheet(spec: dict[str, Any], cal: dict[str, Any]) -> tuple[Image.Image, list[CellExtract]]:
    """
    Convert art/source/<tag>_chroma.(png|jpg) -> clean RGBA art/raw/<tag>.png (if source exists
    and is newer or raw missing), then slice exact cols x rows cells and extract tight subjects.
    """
    tag = spec["tag"]
    cols = spec["cols"]
    rows = spec["rows"]

    src_candidates = [
        ART_SOURCE / f"{tag}_chroma.png",
        ART_SOURCE / f"{tag}_chroma.jpg",
        ART_SOURCE / f"{tag}_chroma.jpeg",
    ]
    raw_path = ART_RAW / f"{tag}.png"

    source_path = next((p for p in src_candidates if p.exists()), None)
    if source_path is not None:
        img = Image.open(source_path).convert("RGBA")
        arr = np.array(img)
        h, w, _ = arr.shape
        has_real_alpha = int(arr[:, :, 3].min()) == 0 and int(arr[:, :, 3].max()) == 255

        if has_real_alpha:
            clean_sheet = arr
        else:
            # Slice per cell and run chroma-key per cell for best local lighting invariance
            clean_sheet = np.zeros((h, w, 4), dtype=np.uint8)
            for r in range(rows):
                y0 = round(r * h / rows)
                y1 = round((r + 1) * h / rows)
                for c in range(cols):
                    x0 = round(c * w / cols)
                    x1 = round((c + 1) * w / cols)
                    cell_rgb = arr[y0:y1, x0:x1, :3]
                    bg_rgb = estimate_cell_bg_color(cell_rgb)
                    clean_sheet[y0:y1, x0:x1] = chroma_key_cell(cell_rgb, bg_rgb)

        raw_img = Image.fromarray(clean_sheet, "RGBA")
        ART_RAW.mkdir(parents=True, exist_ok=True)
        raw_img.save(raw_path)
    elif raw_path.exists():
        raw_img = Image.open(raw_path).convert("RGBA")
        clean_sheet = np.array(raw_img)
    else:
        raise FileNotFoundError(f"Missing raw or source sheet for action '{tag}'")

    h, w, _ = clean_sheet.shape
    extracts: list[CellExtract] = []
    crop_overrides = cal.get("cellCropOverrides", {})
    source_overrides = cal.get("frameSourceOverrides", {})
    modified_sheet = False

    for r in range(rows):
        y0 = round(r * h / rows)
        y1 = round((r + 1) * h / rows)
        for c in range(cols):
            local_idx = r * cols + c
            x0 = round(c * w / cols)
            x1 = round((c + 1) * w / cols)

            key = f"{tag}:{local_idx}"
            if key in source_overrides:
                ov_cfg = source_overrides[key]
                ov_rel = ov_cfg["path"] if isinstance(ov_cfg, dict) else ov_cfg
                height_ratio = float(ov_cfg.get("targetHeightRatio", 1.0)) if isinstance(ov_cfg, dict) else 1.0
                ov_path = ROOT / ov_rel
                ov_img = Image.open(ov_path).convert("RGBA")
                ov_arr = np.array(ov_img)
                if int(ov_arr[:, :, 3].min()) == 0 and int(ov_arr[:, :, 3].max()) == 255:
                    ov_clean = ov_arr
                else:
                    ov_bg = estimate_cell_bg_color(ov_arr[:, :, :3])
                    ov_clean = chroma_key_cell(ov_arr[:, :, :3], ov_bg)
                omask = ov_clean[:, :, 3] >= ALPHA_THRESHOLD
                oys, oxs = np.where(omask)
                if len(oys) == 0:
                    raise ValueError(f"Empty override frame at {key}: {ov_path}")
                oby0, oby1 = int(oys.min()), int(oys.max()) + 1
                obx0, obx1 = int(oxs.min()), int(oxs.max()) + 1
                ov_crop = ov_clean[oby0:oby1, obx0:obx1].copy()

                # Compute standing reference height in this sheet (using standFrames!) so curled roll frames keep true head size
                cell_h, cell_w = y1 - y0, x1 - x0
                stand_indices = cal.get("standFrameOverrides", {}).get(tag, spec["standFrames"])
                ref_heights = []
                for si in stand_indices:
                    if si == local_idx:
                        continue
                    rr, cc = si // cols, si % cols
                    ry0, ry1 = round(rr * h / rows), round((rr + 1) * h / rows)
                    rx0, rx1 = round(cc * w / cols), round((cc + 1) * w / cols)
                    rm = clean_sheet[ry0:ry1, rx0:rx1, 3] >= ALPHA_THRESHOLD
                    rys, _ = np.where(rm)
                    if len(rys):
                        ref_heights.append(int(rys.max()) - int(rys.min()) + 1)
                stand_ref_h = float(np.median(ref_heights)) if ref_heights else cell_h * 0.8
                target_h = int(round(stand_ref_h * height_ratio))
                s_fit = min(target_h / ov_crop.shape[0], (cell_w - 8) / ov_crop.shape[1], (cell_h - 8) / ov_crop.shape[0])
                nw, nh = max(1, round(ov_crop.shape[1] * s_fit)), max(1, round(ov_crop.shape[0] * s_fit))
                ov_resized = np.array(Image.fromarray(ov_crop, "RGBA").resize((nw, nh), Image.Resampling.LANCZOS))
                cell_canvas = np.zeros((cell_h, cell_w, 4), dtype=np.uint8)
                px = max(0, (cell_w - nw) // 2)
                py = max(0, min(cell_h - nh, cell_h - nh - max(4, int(cell_h * 0.06))))
                cell_canvas[py:py + nh, px:px + nw] = ov_resized
                clean_sheet[y0:y1, x0:x1] = cell_canvas
                modified_sheet = True

            if key in crop_overrides:
                ov = crop_overrides[key]
                x0 = ov.get("x0", x0)
                y0 = ov.get("y0", y0)
                x1 = ov.get("x1", x1)
                y1 = ov.get("y1", y1)

            cell = clean_sheet[y0:y1, x0:x1].copy()
            ch, cw, _ = cell.shape
            mask = cell[:, :, 3] >= ALPHA_THRESHOLD
            ys, xs = np.where(mask)
            if len(ys) == 0:
                raise ValueError(f"Empty frame detected at {tag}[{local_idx}]")
            by0, by1 = int(ys.min()), int(ys.max()) + 1
            bx0, bx1 = int(xs.min()), int(xs.max()) + 1
            edge_touch = {
                "top": by0 <= 1,
                "bottom": by1 >= ch - 1,
                "left": bx0 <= 1,
                "right": bx1 >= cw - 1,
            }
            cropped = cell[by0:by1, bx0:bx1].copy()
            extracts.append(CellExtract(
                tag=tag,
                local_idx=local_idx,
                rgba=cropped,
                raw_cell_w=cw,
                raw_cell_h=ch,
                bbox=(bx0, by0, bx1, by1),
                edge_touch=edge_touch,
                alpha_min=int(cell[:, :, 3].min()),
                alpha_max=int(cell[:, :, 3].max()),
            ))

    if modified_sheet:
        raw_img = Image.fromarray(clean_sheet, "RGBA")
        ART_RAW.mkdir(parents=True, exist_ok=True)
        raw_img.save(raw_path)

    return raw_img, extracts


def core_torso_center_x(rgba: np.ndarray) -> float:
    """
    Compute horizontal center of mass in the 35%..72% vertical torso band
    (same principle as danicat/game-studio sprite_normalize center anchoring).
    """
    h, w, _ = rgba.shape
    y0 = int(h * 0.35)
    y1 = max(y0 + 1, int(h * 0.72))
    band = rgba[y0:y1, :, 3] >= ALPHA_THRESHOLD
    ys, xs = np.where(band)
    if len(xs) == 0:
        return w / 2.0
    return float(xs.mean())


def head_metrics(frame_rgba: np.ndarray) -> dict[str, float]:
    """Measure top-of-head Y and width of upper 35% band for consistency QC."""
    mask = frame_rgba[:, :, 3] >= ALPHA_THRESHOLD
    ys, xs = np.where(mask)
    if len(ys) == 0:
        return {"topY": 0, "bottomY": 0, "height": 0, "width": 0, "torsoCx": 0}
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    h = y1 - y0
    upper_end = y0 + max(1, int(h * 0.45))
    _, uxs = np.where(mask[y0:upper_end, :])
    head_w = float(uxs.max() - uxs.min() + 1) if len(uxs) else 0.0
    torso_y0 = y0 + int(h * 0.35)
    torso_y1 = y0 + max(int(h * 0.35) + 1, int(h * 0.72))
    _, txs = np.where(mask[torso_y0:torso_y1, :])
    torso_cx = float(txs.mean()) if len(txs) else (x0 + x1) / 2.0
    return {
        "topY": float(y0),
        "bottomY": float(y1),
        "height": float(h),
        "width": float(x1 - x0),
        "headWidth": head_w,
        "torsoCx": round(torso_cx, 2),
    }


def render_contact_sheet(
    frames: list[tuple[str, int, int, Image.Image]],
    out_path: Path,
) -> None:
    """
    Render a high-clarity QA contact sheet showing every normalized frame on BOTH
    light (#f3f2ec) and Folio dark (#0b0e1a) backgrounds with red baseline & green center crosshairs.
    """
    cols = 4
    rows = math.ceil(len(frames) / cols)
    cell_w = FRAME_W
    cell_h = FRAME_H
    header_h = 28
    gap = 8
    margin = 16

    # Top block: Folio Dark (#0b0e1a); Bottom block: Light (#f3f2ec)
    block_w = margin * 2 + cols * cell_w + (cols - 1) * gap
    block_h = margin * 2 + rows * (cell_h + header_h) + (rows - 1) * gap
    total_h = block_h * 2 + 24

    sheet = Image.new("RGBA", (block_w, total_h), (24, 28, 44, 255))
    draw = ImageDraw.Draw(sheet)

    try:
        font = ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", 14)
    except Exception:
        font = ImageFont.load_default()

    for block_idx, (bg_rgba, label_color, label_prefix) in enumerate([
        ((11, 14, 26, 255), (244, 246, 255, 255), "DARK #0b0e1a"),
        ((243, 242, 236, 255), (25, 35, 50, 255), "LIGHT #f3f2ec"),
    ]):
        by = block_idx * (block_h + 24)
        draw.rectangle([0, by, block_w, by + block_h], fill=bg_rgba)
        draw.text((margin, by + 2), f"MAOMAO 24F QA CONTACT SHEET ({label_prefix})", fill=label_color, font=font)

        for idx, (tag, local_idx, global_idx, fimg) in enumerate(frames):
            r = idx // cols
            c = idx % cols
            x = margin + c * (cell_w + gap)
            y = by + margin + 12 + r * (cell_h + header_h + gap)

            # Frame header & border
            draw.rectangle([x, y, x + cell_w - 1, y + header_h + cell_h - 1], outline=(90, 105, 140, 180))
            draw.text((x + 6, y + 6), f"#{global_idx:02d} {tag}[{local_idx}]", fill=label_color, font=font)

            fy = y + header_h
            # Baseline (red) & center crosshair (green)
            baseline_y = fy + FRAME_H - PAD
            center_x = x + FRAME_W // 2
            draw.line([(x, baseline_y), (x + cell_w - 1, baseline_y)], fill=(255, 80, 110, 190), width=1)
            draw.line([(center_x, fy), (center_x, fy + cell_h - 1)], fill=(90, 224, 168, 120), width=1)

            sheet.alpha_composite(fimg, (x, fy))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(out_path)


def export_tag_gif(frames: list[Image.Image], duration_ms: int, out_path: Path, bg_rgb=(11, 14, 26)) -> None:
    """Export an animated GIF preview on Folio dark bg so motion/seams can be inspected visually."""
    rgb_frames = []
    for f in frames:
        bg = Image.new("RGBA", f.size, (*bg_rgb, 255))
        bg.alpha_composite(f)
        rgb_frames.append(bg.convert("P", palette=Image.Palette.ADAPTIVE))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rgb_frames[0].save(
        out_path,
        save_all=True,
        append_images=rgb_frames[1:],
        duration=duration_ms,
        loop=0,
        disposal=2,
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--actions", default="idle,walk,shy,roll", help="Comma-separated subset of actions")
    parser.add_argument("--pilot", action="store_true", help="Write QA outputs under art/qa/pilot-* without overwriting full atlas")
    args = parser.parse_args()

    wanted = [a.strip() for a in args.actions.split(",") if a.strip()]
    specs = [s for s in ACTION_SPECS if s["tag"] in wanted]
    if not specs:
        raise SystemExit("No matching actions selected")

    cal = load_calibration()
    extracts_by_tag: dict[str, list[CellExtract]] = {}

    for spec in specs:
        _, extracts = process_raw_sheet(spec, cal)
        extracts_by_tag[spec["tag"]] = extracts

    # Compute per-strip consistent scale factor
    strip_scales: dict[str, float] = {}
    for spec in specs:
        tag = spec["tag"]
        extracts = extracts_by_tag[tag]
        stand_indices = cal.get("standFrameOverrides", {}).get(tag, spec["standFrames"])
        stand_heights = [extracts[i].rgba.shape[0] for i in stand_indices if i < len(extracts)]
        ref_h = float(np.median(stand_heights))
        base_scale = TARGET_STAND_H / ref_h
        # Never scale any frame so wide or tall that it overflows FRAME_W - 2*PAD
        max_w = max(e.rgba.shape[1] for e in extracts)
        max_h = max(e.rgba.shape[0] for e in extracts)
        fit_cap = min((FRAME_W - 2 * PAD) / max_w, (FRAME_H - 2 * PAD) / max_h)
        mult = float(cal.get("stripScaleMultiplier", {}).get(tag, 1.0))
        scale = min(base_scale * mult, fit_cap)
        strip_scales[tag] = scale

    normalized_frames: list[tuple[str, int, int, Image.Image, dict[str, Any]]] = []
    frame_offsets = cal.get("frameOffsets", {})
    global_idx = 0

    for spec in specs:
        tag = spec["tag"]
        scale = strip_scales[tag]
        for ex in extracts_by_tag[tag]:
            sh, sw, _ = ex.rgba.shape
            nw = max(1, round(sw * scale))
            nh = max(1, round(sh * scale))
            resized = Image.fromarray(ex.rgba, "RGBA").resize((nw, nh), Image.Resampling.LANCZOS)
            resized_arr = np.array(resized)
            # Clean any sub-threshold alpha fringe introduced by resampling
            low = resized_arr[:, :, 3] < ALPHA_THRESHOLD
            resized_arr[low] = 0
            resized = Image.fromarray(resized_arr, "RGBA")

            cx_local = core_torso_center_x(resized_arr)
            # Default placement: torso horizontally centered, feet grounded at FRAME_H - PAD
            dx_extra, dy_extra = frame_offsets.get(f"{tag}:{ex.local_idx}", [0, 0])
            paste_x = round(FRAME_W / 2.0 - cx_local + dx_extra)
            paste_y = round(FRAME_H - PAD - nh + dy_extra)

            # Clamp strictly inside frame bounds so nothing ever clips or crosses tile boundary
            paste_x = max(0, min(FRAME_W - nw, paste_x))
            paste_y = max(0, min(FRAME_H - nh, paste_y))

            canvas = Image.new("RGBA", (FRAME_W, FRAME_H), (0, 0, 0, 0))
            canvas.alpha_composite(resized, (paste_x, paste_y))
            canvas_arr = np.array(canvas)
            metrics = head_metrics(canvas_arr)
            metrics["alphaMin"] = int(canvas_arr[:, :, 3].min())
            metrics["alphaMax"] = int(canvas_arr[:, :, 3].max())
            metrics["sourceEdgeTouch"] = ex.edge_touch
            metrics["sourceBBox"] = list(ex.bbox)
            metrics["pastePos"] = [paste_x, paste_y]
            metrics["scaledSize"] = [nw, nh]
            metrics["scale"] = round(scale, 4)

            normalized_frames.append((tag, ex.local_idx, global_idx, canvas, metrics))
            global_idx += 1

    # Pack atlas (8 cols x ceil(N/8) rows -> 2048 x 768 for 24 frames)
    atlas_cols = 8
    atlas_rows = math.ceil(len(normalized_frames) / atlas_cols)
    atlas_w = atlas_cols * FRAME_W
    atlas_h = atlas_rows * FRAME_H
    atlas_img = Image.new("RGBA", (atlas_w, atlas_h), (0, 0, 0, 0))

    aseprite_frames: list[dict[str, Any]] = []
    frame_tags: list[dict[str, Any]] = []
    cursor = 0
    for spec in specs:
        tag = spec["tag"]
        count = len(extracts_by_tag[tag])
        frame_tags.append({
            "name": tag,
            "from": cursor,
            "to": cursor + count - 1,
            "direction": spec["direction"],
        })
        for local_i in range(count):
            _, _, g_idx, fimg, _ = normalized_frames[cursor + local_i]
            ac = g_idx % atlas_cols
            ar = g_idx // atlas_cols
            fx, fy = ac * FRAME_W, ar * FRAME_H
            atlas_img.alpha_composite(fimg, (fx, fy))
            aseprite_frames.append({
                "filename": f"maomao_{tag}_{local_i}.png",
                "frame": {"x": fx, "y": fy, "w": FRAME_W, "h": FRAME_H},
                "rotated": False,
                "trimmed": False,
                "spriteSourceSize": {"x": 0, "y": 0, "w": FRAME_W, "h": FRAME_H},
                "sourceSize": {"w": FRAME_W, "h": FRAME_H},
                "duration": spec["durationMs"],
            })
        cursor += count

    aseprite_json = {
        "frames": aseprite_frames,
        "meta": {
            "app": "folio-chat-companion-demo/normalize_sprites.py",
            "version": "1.0.0",
            "image": "atlas.png",
            "format": "RGBA8888",
            "size": {"w": atlas_w, "h": atlas_h},
            "scale": "1",
            "frameTags": frame_tags,
        },
    }

    # Build QA / Gait QC report
    qc_by_tag: dict[str, Any] = {}
    for spec in specs:
        tag = spec["tag"]
        t_frames = [m for (t, _, _, _, m) in normalized_frames if t == tag]
        heights = [m["height"] for m in t_frames]
        head_ws = [m["headWidth"] for m in t_frames]
        torso_cxs = [m["torsoCx"] for m in t_frames]
        bottoms = [m["bottomY"] for m in t_frames]
        qc_by_tag[tag] = {
            "count": len(t_frames),
            "scale": round(strip_scales[tag], 4),
            "heightRange": [min(heights), max(heights)],
            "headWidthRange": [min(head_ws), max(head_ws)],
            "torsoCxJitterPx": round(max(torso_cxs) - min(torso_cxs), 2),
            "bottomYRange": [min(bottoms), max(bottoms)],
            "frames": t_frames,
        }

    if args.pilot:
        contact_path = ART_QA / "pilot-contact-sheet.png"
        qc_path = ART_QA / "pilot-qc.json"
    else:
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        atlas_img.save(OUT_DIR / "atlas.png", optimize=True)
        (OUT_DIR / "atlas.json").write_text(json.dumps(aseprite_json, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        # Export idle frame 0 as clean static fallback portrait/sprite if atlas fails or reduced motion static mode
        idle_first = next((im for (t, li, _, im, _) in normalized_frames if t == "idle" and li == 0), None)
        if idle_first is not None:
            idle_first.save(OUT_DIR / "fallback.png", optimize=True)
        contact_path = ART_QA / "contact-sheet.png"
        qc_path = ART_QA / "gait-qc.json"

    render_contact_sheet([(t, li, gi, im) for (t, li, gi, im, _) in normalized_frames], contact_path)
    qc_path.write_text(json.dumps(qc_by_tag, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Export per-tag animated GIF previews for human/visual loop inspection
    for spec in specs:
        tag = spec["tag"]
        t_imgs = [im for (t, _, _, im, _) in normalized_frames if t == tag]
        export_tag_gif(t_imgs, spec["durationMs"], ART_QA / f"preview_{tag}.gif")

    print(f"Normalized {len(normalized_frames)} frames -> atlas={atlas_w}x{atlas_h}")
    for tag, info in qc_by_tag.items():
        print(f"  {tag:4s}: count={info['count']} scale={info['scale']} h={info['heightRange']} headW={info['headWidthRange']} torsoJitter={info['torsoCxJitterPx']}px bottomY={info['bottomYRange']}")


if __name__ == "__main__":
    main()
