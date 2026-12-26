#!/usr/bin/env python3
"""
Automatically choose a conflict-free chroma-key background (#00FF00 vs #FF00FF) for each
character by inspecting non-background pixel colors in its generated reference.png.

Default is #00FF00 (safe for pink, purple, red, blue, brown, black, white, gold).
Switches to #FF00FF when the character has significant green/teal hair or clothing pixels.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image


def pick_chroma_hex(ref_path: Path) -> tuple[str, float, float]:
    arr = np.array(Image.open(ref_path).convert("RGB"), dtype=np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    # Exclude off-white paper background (#F4F3EE)
    bg = (np.abs(r - 244.0) < 25.0) & (np.abs(g - 243.0) < 25.0) & (np.abs(b - 238.0) < 25.0)
    fg = ~bg
    fg_count = max(1, int(fg.sum()))

    # Measure noticeable green/mint pixels vs magenta/pink/purple pixels on character body/hair.
    green_px = fg & ((g - np.maximum(r, b)) > 18.0) & (g > 70.0)
    teal_px = fg & ((g - r) > 25.0) & (g >= b * 0.85) & (g > 85.0)
    pink_mag_px = fg & ((np.minimum(r, b) - g) > 18.0) & (r > 100.0) & (b > 100.0)
    lavender_px = fg & ((b - g) > 14.0) & ((r - g) > 4.0) & (b > 150.0)
    peach_pink_px = fg & ((r - g) > 35.0) & ((b - g) > 8.0) & (r > 170.0)

    green_ratio = float((green_px | teal_px).sum()) / float(fg_count)
    mag_ratio = float((pink_mag_px | lavender_px | peach_pink_px).sum()) / float(fg_count)

    # Prefer #FF00FF only if green/teal is prominent AND clearly higher than pink/magenta.
    if green_ratio >= 0.04 and green_ratio > mag_ratio * 1.25:
        return "#FF00FF", round(green_ratio, 4), round(mag_ratio, 4)
    return "#00FF00", round(green_ratio, 4), round(mag_ratio, 4)


def main() -> int:
    parser = argparse.ArgumentParser(description="Auto-assign conflict-free chromaHex in spec.json from reference.png.")
    parser.add_argument("--workspace", default=".local/companion-batch")
    parser.add_argument("--character-file", default="")
    parser.add_argument("--character", action="append", default=[])
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    ws = Path(args.workspace).resolve()
    only = set(args.character) if args.character else None
    if args.character_file:
        from_file = {l.strip() for l in Path(args.character_file).read_text(encoding="utf-8").splitlines() if l.strip()}
        only = (only | from_file) if only else from_file

    updated = 0
    for spec_path in sorted((ws / "characters").glob("*/*/spec.json")):
        cdir = spec_path.parent
        key = f"{cdir.parent.name}/{cdir.name}"
        if only and key not in only:
            continue
        ref = cdir / "reference.png"
        if not ref.exists():
            continue
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        if spec.get("chromaHex") and not args.force:
            continue
        chroma, gr, mr = pick_chroma_hex(ref)
        spec["chromaHex"] = chroma
        spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        updated += 1
        print(f"[auto_chroma] {key} -> {chroma} (green={gr:.3f}, mag={mr:.3f})")
    print(f"[auto_chroma] updated={updated}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
