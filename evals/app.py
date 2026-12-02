"""被测应用：探索助手的回答阶段。

与 apps/agent/src/content-provider.ts 使用同一套 CONTENT_AI_* 配置与
responses 协议，只把“工具检索”这一前置步骤固定为已给定的证据卡，
因此评的是回答合成质量，而不是检索召回。
"""

from __future__ import annotations

import json
import re
import time

from openai import OpenAI

import env
import prompts

_client: OpenAI | None = None


def client() -> OpenAI:
    global _client
    if _client is None:
        _client = OpenAI(
            base_url=env.setting("CONTENT_AI_BASE_URL"),
            api_key=env.setting("CONTENT_AI_API_KEY"),
            timeout=180,
        )
    return _client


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
    response = client().responses.create(
        model=env.setting("CONTENT_AI_MODEL"),
        instructions=prompts.SYSTEM,
        input=prompts.user_message(case),
    )
    raw = response.output_text
    return {
        "raw": raw,
        "data": _parse(raw),
        "latency_ms": round((time.monotonic() - started) * 1000),
    }
