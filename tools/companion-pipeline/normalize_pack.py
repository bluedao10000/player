#!/usr/bin/env python3
"""
Generic, character-agnostic sprite sheet normalizer, pack compiler, and automated QA gate.

Turns per-character raw chroma sheets (raw_chroma/<tag>_chroma.(png|jpg)) + spec.json
into a validated, CDN-ready companion pack:
  <dist>/<work>/<char>/atlas.png      (8-bit RGBA, 256x256 uniform cells)
  <dist>/<work>/<char>/atlas.json     (Aseprite JSON with frameTags)
  <dist>/<work>/<char>/fallback.png   (8-bit RGBA static standing frame)
  <dist>/<work>/<char>/character.json (schemaVersion 1 config with full moodMap/intentMap)
  <qa>/<work>/<char>/contact-sheet.png
  <qa>/<work>/<char>/qc-report.json

Supports both #FF00FF magenta and #00FF00 green chroma backgrounds (or pre-keyed RGBA PNGs),
arbitrary action sets (24-frame full, 12-frame lite, 4-frame idle-only, or custom),
cross-strip standing scale locking, core-torso X centering, foot grounding, and optional
per-character calibration.json overrides.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import subprocess
import sys
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
VALIDATOR_SCRIPT = REPO_ROOT / "apps" / "web" / "scripts" / "validate-companion-packs.mjs"

FRAME_W = 256
FRAME_H = 256
PAD = 8
ALPHA_THRESHOLD = 16
TARGET_STAND_H = 224
MAX_ATLAS_COLS = 8


@dataclass
class CellExtract:
    tag: str
    local_idx: int
    rgba: np.ndarray
    raw_cell_w: int
    raw_cell_h: int
    bbox: tuple[int, int, int, int]
    edge_touch: dict[str, bool]
    alpha_min: int
    alpha_max: int
    chroma_spill_ratio: float


def estimate_cell_bg_color(cell_rgb: np.ndarray) -> np.ndarray:
    h, w, _ = cell_rgb.shape
    border = np.concatenate([
        cell_rgb[:4, :, :].reshape(-1, 3),
        cell_rgb[h - 4:, :, :].reshape(-1, 3),
        cell_rgb[:, :4, :].reshape(-1, 3),
        cell_rgb[:, w - 4:, :].reshape(-1, 3),
    ], axis=0)
    return np.median(border, axis=0).astype(np.float32)


def detect_chroma_kind(bg_rgb: np.ndarray) -> str:
    r, g, b = float(bg_rgb[0]), float(bg_rgb[1]), float(bg_rgb[2])
    if (r > 180 and b > 180 and g < 115) or ((min(r, b) - g) > 80):
        return "magenta"
    if (g > 180 and r < 115 and b < 115) or ((g - max(r, b)) > 80):
        return "green"
    return "flat"


def remove_tiny_components(mask: np.ndarray) -> np.ndarray:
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


def dilate_once(mask: np.ndarray) -> np.ndarray:
    out = np.zeros_like(mask)
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


def chroma_key_cell(cell_rgb: np.ndarray, bg_rgb: np.ndarray) -> tuple[np.ndarray, float]:
    h, w, _ = cell_rgb.shape
    rgb_f = cell_rgb.astype(np.float32)
    r, g, b = rgb_f[:, :, 0], rgb_f[:, :, 1], rgb_f[:, :, 2]
    dist = np.linalg.norm(rgb_f - bg_rgb.reshape(1, 1, 3), axis=2)
    kind = detect_chroma_kind(bg_rgb)

    if kind == "magenta":
        chroma_excess = np.minimum(r, b) - g
        bg_candidate = (dist < 72.0) | ((chroma_excess > 75.0) & (dist < 135.0))
    elif kind == "green":
        chroma_excess = g - np.maximum(r, b)
        bg_candidate = (dist < 72.0) | ((chroma_excess > 75.0) & (dist < 135.0))
    else:
        chroma_excess = np.zeros((h, w), dtype=np.float32)
        bg_candidate = dist < 28.0

    # Strict perimeter flood-fill so interior character colors stay intact.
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

    # Also knock out enclosed vivid chroma gaps (e.g., arm-torso loop, hair gaps).
    if kind == "magenta":
        bg_mask |= (
            ((dist < 48.0) & (chroma_excess > 120.0) & (r > 185.0) & (b > 185.0) & (g < 85.0))
            | ((chroma_excess > 72.0) & (r > 130.0) & (b > 130.0) & (g < 68.0) & (np.abs(r - b) < 42.0))
        )
    elif kind == "green":
        bg_mask |= (
            ((dist < 48.0) & (chroma_excess > 120.0) & (g > 185.0) & (r < 85.0) & (b < 85.0))
            | ((chroma_excess > 72.0) & (g > 130.0) & (r < 68.0) & (b < 68.0) & (np.abs(r - b) < 42.0))
        )

    alpha = np.where(bg_mask, 0.0, 255.0).astype(np.float32)
    fg_mask = ~bg_mask
    d1 = dilate_once(bg_mask)
    ring1 = fg_mask & d1
    d2 = dilate_once(d1)
    ring2 = fg_mask & d2 & ~ring1
    d3 = dilate_once(d2)
    ring3 = fg_mask & d3 & ~ring1 & ~ring2

    out_rgb = rgb_f.copy()
    if kind in ("magenta", "green"):
        for ring, strength, alpha_cut in ((ring1, 1.0, True), (ring2, 0.85, True), (ring3, 0.55, False)):
            ys, xs = np.where(ring)
            if len(ys) == 0:
                continue
            pr, pg, pb = out_rgb[ys, xs, 0], out_rgb[ys, xs, 1], out_rgb[ys, xs, 2]
            if kind == "magenta":
                me = np.minimum(pr, pb) - pg
                cast = np.maximum(me, (0.5 * (pr + pb) - pg) * 0.85)
            else:
                me = pg - np.maximum(pr, pb)
                cast = np.maximum(me, (pg - 0.5 * (pr + pb)) * 0.85)
            spill = np.clip((cast - 16.0) / 115.0, 0.0, 1.0) * strength
            if alpha_cut:
                pixel_dist = dist[ys, xs]
                soft_a = np.where(cast > 22.0, np.clip((pixel_dist - 62.0) / 135.0, 0.0, 1.0) * 255.0, 255.0)
                alpha[ys, xs] = np.minimum(alpha[ys, xs], np.where(spill > 0.06, soft_a, 255.0))
            despill_mask = cast > 15.0
            if np.any(despill_mask):
                iy, ix = ys[despill_mask], xs[despill_mask]
                if kind == "magenta":
                    mg = out_rgb[iy, ix, 1]
                    mr = out_rgb[iy, ix, 0]
                    mb = out_rgb[iy, ix, 2]
                    is_fringe = (mb - mg) > 12.0
                    if np.any(is_fringe):
                        my, mx = iy[is_fringe], ix[is_fringe]
                        excess = np.maximum(0.0, np.minimum(out_rgb[my, mx, 0], out_rgb[my, mx, 2]) - out_rgb[my, mx, 1] - 8.0)
                        out_rgb[my, mx, 0] = np.clip(out_rgb[my, mx, 0] - excess * (0.92 * strength), 0.0, 255.0)
                        out_rgb[my, mx, 2] = np.clip(out_rgb[my, mx, 2] - excess * (0.95 * strength), 0.0, 255.0)
                else:
                    excess = np.maximum(0.0, out_rgb[iy, ix, 1] - np.maximum(out_rgb[iy, ix, 0], out_rgb[iy, ix, 2]) - 8.0)
                    out_rgb[iy, ix, 1] = np.clip(out_rgb[iy, ix, 1] - excess * (0.95 * strength), 0.0, 255.0)

    alpha_u8 = np.clip(np.round(alpha), 0, 255).astype(np.uint8)
    low = alpha_u8 < ALPHA_THRESHOLD
    alpha_u8[low] = 0
    out_rgb[low] = 0

    keep = remove_tiny_components(alpha_u8 >= ALPHA_THRESHOLD)
    alpha_u8[~keep] = 0
    out_rgb[~keep] = 0

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    rgba[:, :, 3] = alpha_u8

    # Measure residual chroma fringe pixels on remaining opaque boundary.
    opaque = alpha_u8 >= ALPHA_THRESHOLD
    opaque_count = int(opaque.sum())
    if opaque_count == 0 or kind == "flat":
        spill_ratio = 0.0
    elif kind == "magenta":
        rem = opaque & ((np.minimum(out_rgb[:, :, 0], out_rgb[:, :, 2]) - out_rgb[:, :, 1]) > 70.0) & (out_rgb[:, :, 0] > 160.0) & (out_rgb[:, :, 2] > 160.0)
        spill_ratio = float(rem.sum()) / float(opaque_count)
    else:
        rem = opaque & ((out_rgb[:, :, 1] - np.maximum(out_rgb[:, :, 0], out_rgb[:, :, 2])) > 70.0) & (out_rgb[:, :, 1] > 160.0)
        spill_ratio = float(rem.sum()) / float(opaque_count)

    return rgba, spill_ratio


def core_torso_center_x(rgba: np.ndarray) -> float:
    mask = rgba[:, :, 3] >= ALPHA_THRESHOLD
    h, w = mask.shape
    y0, y1 = int(h * 0.35), max(int(h * 0.35) + 1, int(h * 0.72))
    band = mask[y0:y1, :]
    ys, xs = np.where(band)
    if len(xs) >= 16:
        return float(np.median(xs))
    _, all_xs = np.where(mask)
    return float(np.median(all_xs)) if len(all_xs) else w / 2.0


def _find_valley_split(counts: np.ndarray, nominal: int, search_radius: int) -> int:
    n = len(counts)
    lo = max(4, nominal - search_radius)
    hi = min(n - 5, nominal + search_radius)
    if lo >= hi:
        return nominal
    window = counts[lo:hi + 1]
    min_val = int(window.min())
    # Prefer the widest contiguous run at min_val (especially pure-background min_val == 0),
    # breaking ties by proximity to nominal so cuts stay centered in the empty gutter.
    best_cut = nominal
    best_score = -1e9
    idx = 0
    wlen = len(window)
    while idx < wlen:
        if int(window[idx]) == min_val:
            start = idx
            while idx < wlen and int(window[idx]) == min_val:
                idx += 1
            run_len = idx - start
            mid = lo + start + (run_len - 1) // 2
            score = float(run_len) - 0.12 * abs(mid - nominal)
            if score > best_score:
                best_score = score
                best_cut = mid
        else:
            idx += 1
    return best_cut


def compute_adaptive_grid(
    arr: np.ndarray,
    rows: int,
    cols: int,
    has_real_alpha: bool,
) -> tuple[list[int], list[list[int]]]:
    """Find clean background-valley row/col split seams near nominal grid boundaries."""
    h, w, _ = arr.shape
    if has_real_alpha:
        fg = arr[:, :, 3] >= ALPHA_THRESHOLD
    else:
        rgb = arr[:, :, :3]
        bg_rgb = estimate_cell_bg_color(rgb)
        rgb_f = rgb.astype(np.float32)
        r_ch, g_ch, b_ch = rgb_f[:, :, 0], rgb_f[:, :, 1], rgb_f[:, :, 2]
        dist = np.linalg.norm(rgb_f - bg_rgb.reshape(1, 1, 3), axis=2)
        kind = detect_chroma_kind(bg_rgb)
        if kind == "magenta":
            bg_cand = (dist < 72.0) | (((np.minimum(r_ch, b_ch) - g_ch) > 75.0) & (dist < 135.0))
        elif kind == "green":
            bg_cand = (dist < 72.0) | (((g_ch - np.maximum(r_ch, b_ch)) > 75.0) & (dist < 135.0))
        else:
            bg_cand = dist < 28.0
        fg = ~bg_cand

    row_ys = [0]
    row_search = max(12, int(round((h / max(1, rows)) * 0.22)))
    row_counts = fg.sum(axis=1)
    for r in range(1, rows):
        nom_y = round(r * h / rows)
        cut_y = _find_valley_split(row_counts, nom_y, row_search)
        if cut_y <= row_ys[-1] + 16:
            cut_y = nom_y
        row_ys.append(cut_y)
    row_ys.append(h)

    col_xs_per_row: list[list[int]] = []
    col_search = max(12, int(round((w / max(1, cols)) * 0.18)))
    for r in range(rows):
        y0, y1 = row_ys[r], row_ys[r + 1]
        col_counts = fg[y0:y1, :].sum(axis=0)
        xs = [0]
        for c in range(1, cols):
            nom_x = round(c * w / cols)
            cut_x = _find_valley_split(col_counts, nom_x, col_search)
            if cut_x <= xs[-1] + 16:
                cut_x = nom_x
            xs.append(cut_x)
        xs.append(w)
        col_xs_per_row.append(xs)

    return row_ys, col_xs_per_row


def extract_sheet(char_dir: Path, action: dict[str, Any], cal: dict[str, Any]) -> list[CellExtract]:
    tag = action["tag"]
    cols = int(action["cols"])
    rows = int(action["rows"])
    raw_dir = char_dir / "raw_chroma"
    clean_dir = char_dir / "raw_rgba"

    candidates = [
        raw_dir / f"{tag}_chroma.png",
        raw_dir / f"{tag}_chroma.jpg",
        raw_dir / f"{tag}_chroma.jpeg",
        raw_dir / f"{tag}.png",
        raw_dir / f"{tag}.jpg",
    ]
    source_path = next((p for p in candidates if p.exists()), None)
    if source_path is None:
        raise FileNotFoundError(f"Missing chroma/RGBA sheet for action '{tag}' in {raw_dir}")

    img = Image.open(source_path).convert("RGBA")
    arr = np.array(img)
    h, w, _ = arr.shape
    has_real_alpha = int(arr[:, :, 3].min()) == 0 and int(arr[:, :, 3].max()) == 255
    row_ys, col_xs_per_row = compute_adaptive_grid(arr, rows, cols, has_real_alpha)

    clean_sheet = np.zeros((h, w, 4), dtype=np.uint8)
    spill_by_cell: dict[int, float] = {}

    for r in range(rows):
        y0, y1 = row_ys[r], row_ys[r + 1]
        for c in range(cols):
            idx = r * cols + c
            x0, x1 = col_xs_per_row[r][c], col_xs_per_row[r][c + 1]
            if has_real_alpha:
                clean_sheet[y0:y1, x0:x1] = arr[y0:y1, x0:x1]
                spill_by_cell[idx] = 0.0
            else:
                cell_rgb = arr[y0:y1, x0:x1, :3]
                bg_rgb = estimate_cell_bg_color(cell_rgb)
                keyed, spill = chroma_key_cell(cell_rgb, bg_rgb)
                clean_sheet[y0:y1, x0:x1] = keyed
                spill_by_cell[idx] = spill

    # Optional single-frame repair overrides from calibration.json
    source_overrides = cal.get("frameSourceOverrides", {})
    crop_overrides = cal.get("cellCropOverrides", {})
    stand_overrides = cal.get("standFrameOverrides", {})

    for r in range(rows):
        y0, y1 = row_ys[r], row_ys[r + 1]
        for c in range(cols):
            idx = r * cols + c
            x0, x1 = col_xs_per_row[r][c], col_xs_per_row[r][c + 1]
            key = f"{tag}:{idx}"
            if key not in source_overrides:
                continue
            ov_cfg = source_overrides[key]
            ov_rel = ov_cfg["path"] if isinstance(ov_cfg, dict) else ov_cfg
            height_ratio = float(ov_cfg.get("targetHeightRatio", 1.0)) if isinstance(ov_cfg, dict) else 1.0
            ov_path = Path(ov_rel) if Path(ov_rel).is_absolute() else (char_dir / ov_rel)
            ov_arr = np.array(Image.open(ov_path).convert("RGBA"))
            if int(ov_arr[:, :, 3].min()) == 0 and int(ov_arr[:, :, 3].max()) == 255:
                ov_clean, ov_spill = ov_arr, 0.0
            else:
                ov_clean, ov_spill = chroma_key_cell(ov_arr[:, :, :3], estimate_cell_bg_color(ov_arr[:, :, :3]))
            spill_by_cell[idx] = ov_spill
            omask = ov_clean[:, :, 3] >= ALPHA_THRESHOLD
            oys, oxs = np.where(omask)
            if len(oys) == 0:
                raise ValueError(f"Empty override frame at {key}: {ov_path}")
            ov_crop = ov_clean[int(oys.min()):int(oys.max()) + 1, int(oxs.min()):int(oxs.max()) + 1]
            cell_h, cell_w = y1 - y0, x1 - x0
            stand_indices = stand_overrides.get(tag, action.get("standFrames") or list(range(cols * rows)))
            ref_heights = []
            for si in stand_indices:
                if si == idx:
                    continue
                rr, cc = si // cols, si % cols
                ry0, ry1 = row_ys[rr], row_ys[rr + 1]
                rx0, rx1 = col_xs_per_row[rr][cc], col_xs_per_row[rr][cc + 1]
                rys, _ = np.where(clean_sheet[ry0:ry1, rx0:rx1, 3] >= ALPHA_THRESHOLD)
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

    clean_dir.mkdir(parents=True, exist_ok=True)
    Image.fromarray(clean_sheet, "RGBA").save(clean_dir / f"{tag}.png")

    extracts: list[CellExtract] = []
    for r in range(rows):
        y0_base, y1_base = row_ys[r], row_ys[r + 1]
        for c in range(cols):
            idx = r * cols + c
            x0, x1 = col_xs_per_row[r][c], col_xs_per_row[r][c + 1]
            y0, y1 = y0_base, y1_base
            key = f"{tag}:{idx}"
            if key in crop_overrides:
                ov = crop_overrides[key]
                x0 = int(ov.get("x0", x0))
                y0 = int(ov.get("y0", y0))
                x1 = int(ov.get("x1", x1))
                y1 = int(ov.get("y1", y1))
            cell = clean_sheet[y0:y1, x0:x1].copy()
            ch, cw, _ = cell.shape
            mask = cell[:, :, 3] >= ALPHA_THRESHOLD
            ys, xs = np.where(mask)
            if len(ys) == 0:
                raise ValueError(f"Empty frame detected at {tag}[{idx}]")
            by0, by1 = int(ys.min()), int(ys.max()) + 1
            bx0, bx1 = int(xs.min()), int(xs.max()) + 1
            extracts.append(CellExtract(
                tag=tag,
                local_idx=idx,
                rgba=cell[by0:by1, bx0:bx1].copy(),
                raw_cell_w=cw,
                raw_cell_h=ch,
                bbox=(bx0, by0, bx1, by1),
                edge_touch={
                    "top": by0 <= 1,
                    "bottom": by1 >= ch - 1,
                    "left": bx0 <= 1,
                    "right": bx1 >= cw - 1,
                },
                alpha_min=int(cell[:, :, 3].min()),
                alpha_max=int(cell[:, :, 3].max()),
                chroma_spill_ratio=round(spill_by_cell[idx], 5),
            ))
    return extracts


def build_character_config(spec: dict[str, Any], actions_meta: list[dict[str, Any]], standing_h: int) -> dict[str, Any]:
    tags_present = {a["tag"] for a in actions_meta}
    default_action = spec.get("defaultAction") or actions_meta[0]["tag"]
    if default_action not in tags_present:
        default_action = actions_meta[0]["tag"]

    actions_cfg: dict[str, Any] = {}
    for a in actions_meta:
        tag = a["tag"]
        count = a["count"]
        dur = int(a.get("durationMs", 200))
        if tag == "idle":
            durations = [max(dur, 420) if i == 0 else (max(120, dur // 2) if i == 1 else dur) for i in range(count)]
            actions_cfg[tag] = {
                "tag": tag,
                "loop": True,
                "frameDurationsMs": durations,
                **({"blinkFrameIndex": 1, "organicBlinkMinMs": 2800, "organicBlinkMaxMs": 5400} if count >= 4 else {}),
                "travelBodyWidths": 0,
            }
        elif tag == "walk":
            actions_cfg[tag] = {
                "tag": tag,
                "loop": True,
                "frameDurationsMs": [dur] * count,
                "travelBodyWidths": 1.45,
                "stridePhaseWeights": [1.0] * count,
            }
        elif tag == "shy":
            actions_cfg[tag] = {
                "tag": tag,
                "loop": False,
                "then": default_action,
                "holdLastMs": 420,
                "frameDurationsMs": [dur] * count,
                "travelBodyWidths": 0,
            }
        elif tag == "roll":
            actions_cfg[tag] = {
                "tag": tag,
                "loop": False,
                "then": default_action,
                "holdLastMs": 140,
                "frameDurationsMs": [dur] * count,
                "travelBodyWidths": 1.65,
                "travelPhaseWeights": [0.15 if i == 0 else (0.2 if i == count - 1 else 1.0) for i in range(count)],
            }
        else:
            actions_cfg[tag] = {
                "tag": tag,
                "loop": bool(a.get("loop", False)),
                **({} if a.get("loop", False) else {"then": default_action}),
                "frameDurationsMs": [dur] * count,
                "travelBodyWidths": float(a.get("travelBodyWidths", 0)),
            }

    has_walk = "walk" in actions_cfg
    has_shy = "shy" in actions_cfg
    has_roll = "roll" in actions_cfg

    intent_map = {
        "enter_stage": {"action": "walk" if has_walk else default_action, "fallbackAction": default_action, "stepDistanceBodyWidths": 0.9 if has_walk else 0},
        "idle_rest": {"action": default_action, "fallbackAction": default_action},
        "quiet_companion": {"action": default_action, "fallbackAction": default_action, "suppressRandomIdle": True},
        "curious_step": {"action": "walk" if has_walk else default_action, "fallbackAction": default_action, "stepDistanceBodyWidths": 0.75 if has_walk else 0},
        "bashful_react": {"action": "shy" if has_shy else default_action, "fallbackAction": default_action},
        "playful_tumble": {"action": "roll" if has_roll else ("walk" if has_walk else default_action), "fallbackAction": default_action},
        "tap_react": {"action": "shy" if has_shy else ("walk" if has_walk else default_action), "fallbackAction": default_action},
    }

    mood_map = {
        "calm": {"label": "平静", "defaultIntent": "idle_rest", "hasDedicatedFrames": True},
        "warm": {"label": "温和", "defaultIntent": "curious_step" if has_walk else "idle_rest", "hasDedicatedFrames": has_walk},
        "flustered": {"label": "慌张害羞", "defaultIntent": "bashful_react" if has_shy else "idle_rest", "hasDedicatedFrames": has_shy},
        "sharp": {"label": "警觉犀利", "defaultIntent": "curious_step" if has_walk else "idle_rest", "hasDedicatedFrames": has_walk},
        "guarded": {"label": "防备冷静", "defaultIntent": "quiet_companion", "hasDedicatedFrames": True},
        "wavering": {"label": "动摇思索", "defaultIntent": "bashful_react" if has_shy else "idle_rest", "hasDedicatedFrames": has_shy},
    }

    return {
        "schemaVersion": 1,
        "workId": spec["workId"],
        "workTitle": spec.get("workTitle") or spec["workId"],
        "characterId": spec["characterId"],
        "displayName": spec.get("displayName") or spec["characterId"],
        **({"subtitle": spec["subtitle"]} if spec.get("subtitle") else {}),
        "assetVersion": spec["assetVersion"],
        "baseFacing": spec.get("baseFacing", "right"),
        "defaultAction": default_action,
        "display": {
            "targetHeightPx": 86,
            "minHeightPx": 72,
            "maxHeightPx": 98,
            "narrowCompactAvatarPx": 48,
            "footPadPx": PAD,
            "frameHeightPx": FRAME_H,
            "frameWidthPx": FRAME_W,
            "standingHeightPx": standing_h,
        },
        "actions": actions_cfg,
        "intentMap": intent_map,
        "moodMap": mood_map,
        "fallback": {
            "unknownAction": default_action,
            "missingAssetMode": "static_fallback_or_avatar",
        },
    }


def render_contact_sheet(
    placed_frames: list[tuple[str, int, np.ndarray]],
    out_path: Path,
) -> None:
    cols = min(MAX_ATLAS_COLS, max(1, len(placed_frames)))
    rows = math.ceil(len(placed_frames) / cols)
    tile = 160
    header_h = 24
    # Render dual panel: light paper (#f4f0e8) on top, dark slate (#0f172a) below.
    panel_w = cols * tile
    panel_h = rows * (tile + header_h)
    canvas = Image.new("RGBA", (panel_w, panel_h * 2 + 12), (26, 28, 34, 255))
    draw = ImageDraw.Draw(canvas)

    for panel_idx, (bg_color, text_color, line_color) in enumerate([
        ((244, 240, 232, 255), (30, 34, 42, 255), (210, 80, 90, 180)),
        ((15, 23, 42, 255), (226, 232, 240, 255), (96, 165, 250, 180)),
    ]):
        y_base = panel_idx * (panel_h + 12)
        draw.rectangle([0, y_base, panel_w, y_base + panel_h], fill=bg_color)
        for global_i, (tag, local_i, frame_arr) in enumerate(placed_frames):
            r = global_i // cols
            c = global_i % cols
            x = c * tile
            y = y_base + r * (tile + header_h)
            draw.rectangle([x, y, x + tile - 1, y + tile + header_h - 1], outline=(128, 128, 128, 90))
            draw.text((x + 6, y + 5), f"#{global_i} {tag}:{local_i}", fill=text_color)
            thumb = Image.fromarray(frame_arr, "RGBA").resize((tile, tile), Image.Resampling.LANCZOS)
            canvas.alpha_composite(thumb, (x, y + header_h))
            foot_y = y + header_h + round(tile * (FRAME_H - PAD) / FRAME_H)
            draw.line([(x + 8, foot_y), (x + tile - 8, foot_y)], fill=line_color, width=1)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path)


def compile_character(char_dir: Path, dist_dir: Path, qa_dir: Path, run_validator: bool) -> dict[str, Any]:
    spec_path = char_dir / "spec.json"
    if not spec_path.exists():
        raise FileNotFoundError(f"Missing spec.json in {char_dir}")
    spec = json.loads(spec_path.read_text(encoding="utf-8"))

    cal_path = char_dir / "calibration.json"
    cal = json.loads(cal_path.read_text(encoding="utf-8")) if cal_path.exists() else {}
    strip_scale_mult = cal.get("stripScaleMultiplier", {})
    frame_offsets = cal.get("frameOffsets", {})
    stand_overrides = cal.get("standFrameOverrides", {})

    action_specs = spec.get("actions") or []
    if not action_specs:
        raise ValueError(f"No actions defined in {spec_path}")

    # Only include actions that have a raw sheet present, while requiring defaultAction to exist.
    available_actions: list[dict[str, Any]] = []
    raw_dir = char_dir / "raw_chroma"
    for a in action_specs:
        tag = a["tag"]
        has_sheet = any((raw_dir / name).exists() for name in (f"{tag}_chroma.png", f"{tag}_chroma.jpg", f"{tag}_chroma.jpeg", f"{tag}.png", f"{tag}.jpg"))
        if has_sheet:
            available_actions.append(a)

    default_action = spec.get("defaultAction", "idle")
    if not any(a["tag"] == default_action for a in available_actions):
        raise FileNotFoundError(f"Required defaultAction '{default_action}' sheet missing in {raw_dir}")

    per_action_extracts: list[tuple[dict[str, Any], list[CellExtract]]] = []
    for a in available_actions:
        per_action_extracts.append((a, extract_sheet(char_dir, a, cal)))

    # Normalize each strip onto 256x256 uniform frames with consistent standing height.
    placed_frames: list[tuple[str, int, np.ndarray]] = []
    frame_entries: list[dict[str, Any]] = []
    frame_tags: list[dict[str, Any]] = []
    actions_meta: list[dict[str, Any]] = []
    frame_metrics: list[dict[str, Any]] = []
    standing_heights: list[int] = []
    qc_failures: list[str] = []

    total_frames = sum(len(ex) for _, ex in per_action_extracts)
    atlas_cols = min(MAX_ATLAS_COLS, max(1, total_frames))
    atlas_rows = math.ceil(total_frames / atlas_cols)
    atlas_w = atlas_cols * FRAME_W
    atlas_h = atlas_rows * FRAME_H
    atlas_arr = np.zeros((atlas_h, atlas_w, 4), dtype=np.uint8)

    global_idx = 0
    for a, extracts in per_action_extracts:
        tag = a["tag"]
        stand_indices = stand_overrides.get(tag, a.get("standFrames") or list(range(len(extracts))))
        stand_raw_heights = [extracts[i].rgba.shape[0] for i in stand_indices if 0 <= i < len(extracts)]
        median_stand_h = float(np.median(stand_raw_heights)) if stand_raw_heights else float(np.median([e.rgba.shape[0] for e in extracts]))
        strip_scale = (TARGET_STAND_H / max(1.0, median_stand_h)) * float(strip_scale_mult.get(tag, 1.0))

        # Clamp strip scale so the tallest/widest frame in the strip fits inside 256x256 with padding.
        max_raw_w = max(e.rgba.shape[1] for e in extracts)
        max_raw_h = max(e.rgba.shape[0] for e in extracts)
        strip_scale = min(strip_scale, (FRAME_W - PAD * 2) / max(1, max_raw_w), (FRAME_H - PAD * 2) / max(1, max_raw_h))

        tag_start = global_idx
        head_ys: list[int] = []

        for ex in extracts:
            nw = max(1, round(ex.rgba.shape[1] * strip_scale))
            nh = max(1, round(ex.rgba.shape[0] * strip_scale))
            resized = np.array(Image.fromarray(ex.rgba, "RGBA").resize((nw, nh), Image.Resampling.LANCZOS))

            cx = core_torso_center_x(resized)
            dx, dy = frame_offsets.get(f"{tag}:{ex.local_idx}", [0, 0])
            px = int(round((FRAME_W / 2.0) - cx + int(dx)))
            py = int(round(FRAME_H - PAD - nh + int(dy)))
            px = max(2, min(FRAME_W - nw - 2, px))
            py = max(2, min(FRAME_H - nh - 2, py))

            cell_out = np.zeros((FRAME_H, FRAME_W, 4), dtype=np.uint8)
            cell_out[py:py + nh, px:px + nw] = resized

            # Place onto atlas
            ar = global_idx // atlas_cols
            ac = global_idx % atlas_cols
            ax = ac * FRAME_W
            ay = ar * FRAME_H
            atlas_arr[ay:ay + FRAME_H, ax:ax + FRAME_W] = cell_out
            placed_frames.append((tag, ex.local_idx, cell_out))

            if ex.local_idx in stand_indices:
                standing_heights.append(nh)
                head_ys.append(py)

            # Frame QC checks
            out_a = cell_out[:, :, 3]
            a_min, a_max = int(out_a.min()), int(out_a.max())
            solid_px = int((out_a >= ALPHA_THRESHOLD).sum())
            if a_min != 0:
                qc_failures.append(f"{tag}:{ex.local_idx} alphaMin={a_min} != 0")
            if a_max < 200:
                qc_failures.append(f"{tag}:{ex.local_idx} alphaMax={a_max} < 200")
            if solid_px < 128:
                qc_failures.append(f"{tag}:{ex.local_idx} solidPixels={solid_px} too small")
            if ex.chroma_spill_ratio > 0.03:
                qc_failures.append(f"{tag}:{ex.local_idx} chromaSpillRatio={ex.chroma_spill_ratio:.4f} > 0.03")

            frame_metrics.append({
                "globalIndex": global_idx,
                "tag": tag,
                "localIndex": ex.local_idx,
                "scaledSize": [nw, nh],
                "placedPos": [px, py],
                "alphaMin": a_min,
                "alphaMax": a_max,
                "solidPixels": solid_px,
                "edgeTouchRaw": ex.edge_touch,
                "chromaSpillRatio": ex.chroma_spill_ratio,
            })

            dur = int(a.get("durationMs", 200))
            frame_entries.append({
                "filename": f"{tag}_{ex.local_idx:02d}.png",
                "frame": {"x": ax, "y": ay, "w": FRAME_W, "h": FRAME_H},
                "rotated": False,
                "trimmed": False,
                "spriteSourceSize": {"x": 0, "y": 0, "w": FRAME_W, "h": FRAME_H},
                "sourceSize": {"w": FRAME_W, "h": FRAME_H},
                "duration": dur,
            })
            global_idx += 1

        if len(head_ys) >= 2:
            head_jitter_px = max(head_ys) - min(head_ys)
            max_allowed_jitter = 28 if tag in ("idle", "walk") else 48
            if head_jitter_px > max_allowed_jitter:
                qc_failures.append(f"{tag} standing head jitter {head_jitter_px}px > {max_allowed_jitter}px")

        frame_tags.append({
            "name": tag,
            "from": tag_start,
            "to": global_idx - 1,
            "direction": a.get("direction", "forward"),
        })
        actions_meta.append({**a, "count": len(extracts)})

    standing_h = int(round(float(np.median(standing_heights)))) if standing_heights else TARGET_STAND_H

    dist_dir.mkdir(parents=True, exist_ok=True)
    atlas_path = dist_dir / "atlas.png"
    Image.fromarray(atlas_arr, "RGBA").save(atlas_path, format="PNG", optimize=True)

    # Extract fallback.png from custom override or defaultAction frame 0.
    fallback_path = dist_dir / "fallback.png"
    custom_fb = raw_dir / "fallback.png"
    if custom_fb.exists():
        fb_img = Image.open(custom_fb).convert("RGBA")
        fb_img.save(fallback_path, format="PNG", optimize=True)
    else:
        fb_frame = next(arr for tag, local_i, arr in placed_frames if tag == default_action and local_i == 0)
        Image.fromarray(fb_frame, "RGBA").save(fallback_path, format="PNG", optimize=True)

    atlas_json = {
        "frames": frame_entries,
        "meta": {
            "app": "folio-companion-pipeline",
            "version": "1.0",
            "image": "atlas.png",
            "format": "RGBA8888",
            "size": {"w": atlas_w, "h": atlas_h},
            "scale": "1",
            "frameTags": frame_tags,
        },
    }
    (dist_dir / "atlas.json").write_text(json.dumps(atlas_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    char_cfg = build_character_config(spec, actions_meta, standing_h)
    (dist_dir / "character.json").write_text(json.dumps(char_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    contact_path = qa_dir / "contact-sheet.png"
    render_contact_sheet(placed_frames, contact_path)

    validator_ok = True
    validator_output = ""
    if run_validator and VALIDATOR_SCRIPT.exists():
        proc = subprocess.run(
            ["node", str(VALIDATOR_SCRIPT), "--only", str(dist_dir)],
            capture_output=True,
            text=True,
        )
        validator_ok = proc.returncode == 0
        validator_output = (proc.stdout + proc.stderr).strip()
        if not validator_ok:
            qc_failures.append(f"validate-companion-packs failed: {validator_output}")

    atlas_bytes = atlas_path.read_bytes()
    fallback_bytes = fallback_path.read_bytes()
    report = {
        "schemaVersion": 1,
        "assetKey": f"{spec['workId']}/{spec['characterId']}",
        "assetVersion": spec["assetVersion"],
        "verdict": "PASS" if not qc_failures else "FAIL",
        "failures": qc_failures,
        "frameCount": total_frames,
        "tags": frame_tags,
        "atlasSize": {"w": atlas_w, "h": atlas_h},
        "atlasBytes": len(atlas_bytes),
        "atlasSha256": hashlib.sha256(atlas_bytes).hexdigest(),
        "fallbackBytes": len(fallback_bytes),
        "fallbackSha256": hashlib.sha256(fallback_bytes).hexdigest(),
        "standingHeightPx": standing_h,
        "validatorPassed": validator_ok,
        "validatorOutput": validator_output,
        "frames": frame_metrics,
    }
    qa_dir.mkdir(parents=True, exist_ok=True)
    (qa_dir / "qc-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Normalize raw sprite sheets into validated Folio companion packs.")
    parser.add_argument("--char-dir", default="", help="Single character workspace dir containing spec.json & raw_chroma/")
    parser.add_argument("--dist-dir", default="", help="Output pack dir for --char-dir")
    parser.add_argument("--qa-dir", default="", help="Output QA dir for --char-dir")
    parser.add_argument("--workspace", default=".local/companion-batch", help="Batch workspace root (used when --char-dir is omitted)")
    parser.add_argument("--character", action="append", default=[], help="Restrict batch normalization to <work>/<char>")
    parser.add_argument("--character-file", default="", help="Optional newline-delimited list of <work>/<char> keys")
    parser.add_argument("--skip-validator", action="store_true", help="Skip calling Node validate-companion-packs.mjs")
    args = parser.parse_args()

    if args.char_dir:
        cdir = Path(args.char_dir).resolve()
        ddir = Path(args.dist_dir).resolve() if args.dist_dir else (cdir / "dist")
        qdir = Path(args.qa_dir).resolve() if args.qa_dir else (cdir / "qa")
        report = compile_character(cdir, ddir, qdir, run_validator=not args.skip_validator)
        print(f"[normalize_pack] {report['verdict']} {report['assetKey']} ({report['frameCount']}f, {report['atlasBytes']//1024} KB)")
        if report["verdict"] != "PASS":
            for msg in report["failures"]:
                print(f"  - {msg}", file=sys.stderr)
            return 1
        return 0

    ws = Path(args.workspace).resolve()
    chars_root = ws / "characters"
    if not chars_root.exists():
        print(f"[normalize_pack] No characters directory found at {chars_root}", file=sys.stderr)
        return 2

    only: set[str] | None = set(args.character) if args.character else None
    if args.character_file:
        from_file = {l.strip() for l in Path(args.character_file).read_text(encoding="utf-8").splitlines() if l.strip()}
        only = (only | from_file) if only else from_file
    passed = 0
    failed = 0
    skipped = 0

    for spec_path in sorted(chars_root.glob("*/*/spec.json")):
        cdir = spec_path.parent
        char_id = cdir.name
        work_id = cdir.parent.name
        key = f"{work_id}/{char_id}"
        if only and key not in only:
            continue
        raw_dir = cdir / "raw_chroma"
        if not raw_dir.exists() or not any(raw_dir.iterdir()):
            skipped += 1
            continue
        ddir = ws / "dist" / work_id / char_id
        qdir = ws / "qa" / work_id / char_id
        try:
            report = compile_character(cdir, ddir, qdir, run_validator=not args.skip_validator)
            if report["verdict"] == "PASS":
                passed += 1
                print(f"[normalize_pack] PASS {key} ({report['frameCount']}f, {report['atlasBytes']//1024} KB)")
            else:
                failed += 1
                print(f"[normalize_pack] FAIL {key}: {report['failures']}", file=sys.stderr)
        except Exception as exc:
            failed += 1
            print(f"[normalize_pack] ERROR {key}: {exc}", file=sys.stderr)

    print(f"[normalize_pack] summary: passed={passed}, failed={failed}, skipped={skipped}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
