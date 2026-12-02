"""读取仓库根目录 .env，供 eval 使用（不覆盖已有环境变量）。"""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    for key, value in values.items():
        os.environ.setdefault(key, value)
    return values


def setting(name: str) -> str:
    if name not in os.environ:
        load_env()
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"缺少环境变量 {name}（检查根目录 .env）")
    return value


load_env()
