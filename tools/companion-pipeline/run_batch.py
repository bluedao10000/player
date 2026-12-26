#!/usr/bin/env python3
"""
Unified orchestrator for the Folio chat companion batch factory:
  - sync       : pull catalog & character portraits into local workspace
  - generate   : batch generate references & chroma sheets (or export prompt-pack)
  - normalize  : chroma-key, scale-lock, pack atlas.png/json + fallback.png + character.json + QA
  - review     : build a self-contained HTML animation & QA review board (<workspace>/review.html)
  - stage-ops  : upload validated packs to Folio Ops (POST /api/companion/packs)
"""

from __future__ import annotations

import argparse
import base64
import html
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent


def run_step(script: str, extra_args: list[str]) -> int:
    cmd = [sys.executable, str(HERE / script), *extra_args]
    return subprocess.run(cmd).returncode


def build_review_board(workspace: Path) -> Path:
    ws = workspace.resolve()
    cards_html: list[str] = []
    pack_data_list: list[dict[str, Any]] = []

    for qc_path in sorted((ws / "qa").glob("*/*/qc-report.json")):
        char_id = qc_path.parent.name
        work_id = qc_path.parent.parent.name
        key = f"{work_id}/{char_id}"
        qc = json.loads(qc_path.read_text(encoding="utf-8"))
        dist_dir = ws / "dist" / work_id / char_id
        char_dir = ws / "characters" / work_id / char_id
        atlas_path = dist_dir / "atlas.png"
        atlas_json_path = dist_dir / "atlas.json"
        char_json_path = dist_dir / "character.json"
        contact_path = qc_path.parent / "contact-sheet.png"
        portrait = next(iter(sorted(char_dir.glob("source-portrait.*"))), None)
        ref_path = char_dir / "reference.png"

        if not (atlas_path.exists() and atlas_json_path.exists() and char_json_path.exists()):
            continue

        cfg = json.loads(char_json_path.read_text(encoding="utf-8"))
        atlas = json.loads(atlas_json_path.read_text(encoding="utf-8"))

        def rel(p: Path | None) -> str:
            return p.relative_to(ws).as_posix() if p and p.exists() else ""

        idx = len(pack_data_list)
        pack_data_list.append({
            "idx": idx,
            "assetKey": key,
            "atlasRel": rel(atlas_path),
            "config": cfg,
            "atlas": atlas,
        })

        verdict = qc.get("verdict", "UNKNOWN")
        badge_cls = "pass" if verdict == "PASS" else "fail"
        failures_html = "".join(f"<li>{html.escape(str(f))}</li>" for f in qc.get("failures") or [])
        portrait_tag = f'<img src="{html.escape(rel(portrait))}" alt="portrait" class="thumb" />' if portrait else '<span class="muted">无立绘</span>'
        ref_tag = f'<img src="{html.escape(rel(ref_path))}" alt="ref" class="thumb" />' if ref_path.exists() else '<span class="muted">无参考图</span>'
        contact_tag = f'<img src="{html.escape(rel(contact_path))}" alt="contact" class="contact" />' if contact_path.exists() else ""
        action_buttons = "".join(
            f'<button type="button" onclick="setPackAction({idx}, {json.dumps(t["name"])})">{html.escape(t["name"])}</button>'
            for t in atlas.get("meta", {}).get("frameTags", [])
        )

        cards_html.append(f"""
        <section class="card">
          <header>
            <div>
              <h2>{html.escape(cfg.get("displayName", char_id))} <code>{html.escape(key)}</code></h2>
              <div class="meta">v{html.escape(cfg.get("assetVersion", ""))} · {qc.get("frameCount", 0)} 帧 · atlas {qc.get("atlasBytes", 0)//1024} KB · fallback {qc.get("fallbackBytes", 0)//1024} KB</div>
            </div>
            <span class="badge {badge_cls}">{html.escape(verdict)}</span>
          </header>
          <div class="row">
            <div class="stage-box">
              <canvas id="canvas-{idx}" width="192" height="192"></canvas>
              <div class="controls">{action_buttons}</div>
            </div>
            <div class="refs">
              <div><div class="lbl">官方立绘</div>{portrait_tag}</div>
              <div><div class="lbl">Chibi 参考</div>{ref_tag}</div>
            </div>
          </div>
          {f'<ul class="fails">{failures_html}</ul>' if failures_html else ''}
          <details><summary>展开明/暗底接触表 QA</summary>{contact_tag}</details>
        </section>
        """)

    page_html = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Folio Companion 批量制图验收面板</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 24px; }}
    h1 {{ margin: 0 0 8px; font-size: 22px; }}
    .sub {{ opacity: 0.72; margin-bottom: 20px; font-size: 13px; }}
    .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(460px, 1fr)); gap: 18px; }}
    .card {{ background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; }}
    .card header {{ display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; }}
    .card h2 {{ margin: 0; font-size: 16px; }}
    .card code {{ font-size: 12px; opacity: 0.75; font-weight: 400; }}
    .meta {{ font-size: 12px; opacity: 0.75; margin-top: 4px; }}
    .badge {{ padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; }}
    .badge.pass {{ background: #166534; color: #dcfce7; }}
    .badge.fail {{ background: #991b1b; color: #fee2e2; }}
    .row {{ display: flex; gap: 16px; align-items: center; margin-bottom: 10px; }}
    .stage-box {{ background: linear-gradient(180deg, #f5f1e8 0%, #ebe3d5 100%); border-radius: 10px; padding: 8px; text-align: center; }}
    .controls {{ display: flex; gap: 6px; justify-content: center; flex-wrap: wrap; margin-top: 6px; }}
    .controls button {{ border: 1px solid #475569; background: #0f172a; color: #f8fafc; border-radius: 6px; padding: 3px 8px; font-size: 12px; cursor: pointer; }}
    .refs {{ display: flex; gap: 12px; }}
    .lbl {{ font-size: 11px; opacity: 0.75; margin-bottom: 4px; }}
    .thumb {{ width: 96px; height: 96px; object-fit: cover; border-radius: 8px; border: 1px solid #475569; background: #0b0e1a; }}
    .contact {{ width: 100%; border-radius: 8px; margin-top: 8px; }}
    .fails {{ color: #fca5a5; font-size: 12px; padding-left: 18px; }}
    .muted {{ font-size: 12px; opacity: 0.6; }}
  </style>
</head>
<body>
  <h1>Folio Companion 批量制图验收面板</h1>
  <div class="sub">共 {len(pack_data_list)} 个角色包 · 请通过本地静态服务打开（如 <code>python3 -m http.server -d {html.escape(str(ws))} 4399</code>）以预览透明精灵动画</div>
  <div class="grid">{"".join(cards_html) or '<p class="muted">暂无已编译角色包。</p>'}</div>
  <script>
    const PACKS = {json.dumps(pack_data_list, ensure_ascii=False)};
    const states = PACKS.map(p => ({{ pack: p, img: new Image(), action: p.config.defaultAction, frameOffset: 0, elapsed: 0 }}));
    for (const st of states) {{ st.img.src = st.pack.atlasRel; }}
    window.setPackAction = (idx, act) => {{
      if (!states[idx]) return;
      states[idx].action = act;
      states[idx].frameOffset = 0;
      states[idx].elapsed = 0;
    }};
    let last = performance.now();
    function tick(now) {{
      const dt = Math.min(100, now - last);
      last = now;
      for (const st of states) {{
        const canvas = document.getElementById('canvas-' + st.pack.idx);
        if (!canvas || !st.img.complete || !st.img.naturalWidth) continue;
        const tag = st.pack.atlas.meta.frameTags.find(t => t.name === st.action) || st.pack.atlas.meta.frameTags[0];
        const actCfg = st.pack.config.actions[tag.name];
        const count = tag.to - tag.from + 1;
        const durs = (actCfg && actCfg.frameDurationsMs) || Array(count).fill(180);
        st.elapsed += dt;
        const curDur = durs[st.frameOffset % durs.length] || 180;
        if (st.elapsed >= curDur) {{
          st.elapsed -= curDur;
          st.frameOffset = (st.frameOffset + 1) % count;
        }}
        const frame = st.pack.atlas.frames[tag.from + st.frameOffset].frame;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(st.img, frame.x, frame.y, frame.w, frame.h, 0, 0, canvas.width, canvas.height);
      }}
      requestAnimationFrame(tick);
    }}
    requestAnimationFrame(tick);
  </script>
</body>
</html>
"""
    out = ws / "review.html"
    out.write_text(page_html, encoding="utf-8")
    print(f"[run_batch] wrote review board ({len(pack_data_list)} packs) -> {out}")
    return out


def stage_to_ops(workspace: Path, ops_origin: str, ops_token: str, only_chars: set[str] | None, auto_approve: bool, auto_publish: bool) -> int:
    ws = workspace.resolve()
    dist_root = ws / "dist"
    if not dist_root.exists():
        print(f"[run_batch] Missing dist directory: {dist_root}", file=sys.stderr)
        return 2

    headers = {"Content-Type": "application/json"}
    if ops_token:
        basic = base64.b64encode(f"ops:{ops_token}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {basic}"

    def post_json(path: str, payload: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(
            f"{ops_origin.rstrip('/')}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))

    staged = 0
    failed = 0
    for cfg_path in sorted(dist_root.glob("*/*/character.json")):
        pack_dir = cfg_path.parent
        char_id, work_id = pack_dir.name, pack_dir.parent.name
        key = f"{work_id}/{char_id}"
        if only_chars and key not in only_chars:
            continue
        qc_path = ws / "qa" / work_id / char_id / "qc-report.json"
        qc_report = json.loads(qc_path.read_text(encoding="utf-8")) if qc_path.exists() else None
        if qc_report and qc_report.get("verdict") != "PASS":
            print(f"[run_batch] SKIP {key}: QC verdict={qc_report.get('verdict')}", file=sys.stderr)
            failed += 1
            continue
        payload = {
            "config": json.loads(cfg_path.read_text(encoding="utf-8")),
            "atlas": json.loads((pack_dir / "atlas.json").read_text(encoding="utf-8")),
            "atlasPngBase64": base64.b64encode((pack_dir / "atlas.png").read_bytes()).decode("ascii"),
            "fallbackPngBase64": base64.b64encode((pack_dir / "fallback.png").read_bytes()).decode("ascii"),
            "qcReport": qc_report,
        }
        try:
            res = post_json("/api/companion/packs", payload)
            version_id = res["pack"]["id"]
            print(f"[run_batch] STAGED {key} -> versionId={version_id}")
            if auto_approve:
                post_json("/api/companion/packs/review", {"versionId": version_id, "decision": "approved", "note": "batch pipeline auto-approved after QC PASS"})
                print(f"[run_batch] APPROVED {key}")
            if auto_publish:
                pub = post_json("/api/companion/packs/publish", {"action": "publish", "versionId": version_id, "reason": "batch pipeline publish"})
                print(f"[run_batch] PUBLISHED {key} -> manifestVersion={pub.get('manifest', {}).get('manifestVersion')}")
            staged += 1
        except Exception as exc:
            failed += 1
            print(f"[run_batch] FAIL {key}: {exc}", file=sys.stderr)

    print(f"[run_batch] stage-ops summary: ok={staged}, failed={failed}")
    return 0 if failed == 0 else 1


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] in ("sync", "generate", "normalize"):
        script_map = {
            "sync": "sync_catalog.py",
            "generate": "generate_batch.py",
            "normalize": "normalize_pack.py",
        }
        return run_step(script_map[sys.argv[1]], sys.argv[2:])

    parser = argparse.ArgumentParser(description="Orchestrate Folio chat companion batch production.")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("sync", help="Sync live/snapshot catalog into workspace")
    sub.add_parser("generate", help="Run batch sprite generation (or export prompt-pack)")
    sub.add_parser("normalize", help="Compile raw chroma sheets into validated packs")

    p_rev = sub.add_parser("review", help="Build interactive HTML visual QA review board")
    p_rev.add_argument("--workspace", default=".local/companion-batch")

    p_ops = sub.add_parser("stage-ops", help="Stage validated packs into Ops API (and optionally approve/publish)")
    p_ops.add_argument("--workspace", default=".local/companion-batch")
    p_ops.add_argument("--ops-origin", default=os.environ.get("OPS_ORIGIN", "http://127.0.0.1:3000"))
    p_ops.add_argument("--ops-token", default=os.environ.get("OPS_ACCESS_TOKEN", ""))
    p_ops.add_argument("--character", action="append", default=[])
    p_ops.add_argument("--approve", action="store_true")
    p_ops.add_argument("--publish", action="store_true")

    ns = parser.parse_args()
    if ns.command == "review":
        build_review_board(Path(ns.workspace))
        return 0
    if ns.command == "stage-ops":
        return stage_to_ops(
            Path(ns.workspace),
            ns.ops_origin,
            ns.ops_token,
            set(ns.character) if ns.character else None,
            ns.approve or ns.publish,
            ns.publish,
        )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
