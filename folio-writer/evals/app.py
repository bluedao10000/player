"""被测应用：探索助手的回答阶段。

与 apps/agent/src/content-provider.ts 使用同一路由配置与协议，只把“工具检索”这一前置步骤固定为已给定的证据卡，
因此评的是回答合成质量，而不是检索召回。
"""

from __future__ import annotations

import json
import re
import time

import prompts
from env import model_call


def _parse(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError(f"回答不是 JSON：{text[:200]}")
    return json.loads(match.group(0))


def answer(case: dict) -> dict:
    """跑一次回答，返回 {'raw', 'data', 'latency_ms'}。"""
    started = time.monotonic()
    raw = model_call("answer", instructions=prompts.SYSTEM, prompt=prompts.user_message(case))
    return {
        "raw": raw,
        "data": _parse(raw),
        "latency_ms": round((time.monotonic() - started) * 1000),
    }
