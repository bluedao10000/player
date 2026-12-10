"""通过项目的 Node 模型路由运行评测，模型密钥只由该进程读取。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def model_call(operation: str, **payload) -> str:
    args = ["node"]
    if (ROOT / ".env").is_file():
        args.append("--env-file=.env")
    result = subprocess.run(
        [*args, "evals/model.mjs", operation],
        cwd=ROOT, input=json.dumps(payload), capture_output=True, text=True, timeout=190,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "评测模型调用失败")
    return result.stdout
