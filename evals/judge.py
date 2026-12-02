"""裁判模型：复用项目自己的 CONTENT_AI_* 端点，避免额外账号。

DeepEval 默认走 chat.completions，这里显式实现 generate / a_generate，
需要结构化输出时要求 json_object 并按 pydantic schema 校验。
"""

from __future__ import annotations

import json
import re
from typing import Optional

from deepeval.models import DeepEvalBaseLLM
from openai import AsyncOpenAI, OpenAI
from pydantic import BaseModel

import env


def _loads(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError(f"裁判输出不是 JSON：{text[:200]}")
    return json.loads(match.group(0))


class ProjectModel(DeepEvalBaseLLM):
    def __init__(self) -> None:
        self.base_url = env.setting("CONTENT_AI_BASE_URL")
        self.api_key = env.setting("CONTENT_AI_API_KEY")
        self._sync: OpenAI | None = None
        self._async: AsyncOpenAI | None = None
        super().__init__(model=env.setting("CONTENT_AI_MODEL"))

    def load_model(self):
        return self

    def get_model_name(self) -> str:
        return self.name

    def _kwargs(self, schema: Optional[type[BaseModel]]) -> dict:
        kwargs: dict = {}
        if schema is not None:
            kwargs["response_format"] = {"type": "json_object"}
        return kwargs

    def generate(self, prompt: str, schema: Optional[type[BaseModel]] = None, **kwargs):
        if self._sync is None:
            self._sync = OpenAI(base_url=self.base_url, api_key=self.api_key, timeout=180)
        completion = self._sync.chat.completions.create(
            model=self.name,
            messages=[{"role": "user", "content": prompt}],
            **self._kwargs(schema),
        )
        text = completion.choices[0].message.content or ""
        if schema is None:
            return text, 0.0
        return schema.model_validate(_loads(text)), 0.0

    async def a_generate(self, prompt: str, schema: Optional[type[BaseModel]] = None, **kwargs):
        if self._async is None:
            self._async = AsyncOpenAI(base_url=self.base_url, api_key=self.api_key, timeout=180)
        completion = await self._async.chat.completions.create(
            model=self.name,
            messages=[{"role": "user", "content": prompt}],
            **self._kwargs(schema),
        )
        text = completion.choices[0].message.content or ""
        if schema is None:
            return text, 0.0
        return schema.model_validate(_loads(text)), 0.0


JUDGE = ProjectModel()
