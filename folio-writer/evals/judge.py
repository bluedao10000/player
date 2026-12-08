"""用项目配置的复核模型打分，根据 DeepEval 提供的 Pydantic schema 校验输出。"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Optional

from deepeval.models import DeepEvalBaseLLM
from pydantic import BaseModel

from env import model_call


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
        super().__init__(model=model_call("review-model"))

    def load_model(self):
        return self

    def get_model_name(self) -> str:
        return self.name

    def _judge(self, prompt: str, schema: Optional[type[BaseModel]]):
        text = model_call("judge", prompt=prompt, structured=schema is not None)
        if schema is None:
            return text, 0.0
        return schema.model_validate(_loads(text)), 0.0

    def generate(self, prompt: str, schema: Optional[type[BaseModel]] = None, **kwargs):
        return self._judge(prompt, schema)

    async def a_generate(self, prompt: str, schema: Optional[type[BaseModel]] = None, **kwargs):
        return await asyncio.to_thread(self._judge, prompt, schema)


JUDGE = ProjectModel()
