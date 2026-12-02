"""指标定义：两个通用检索指标、两个项目风格指标、两个契约指标。"""

from __future__ import annotations

from typing import Any

from deepeval.metrics import (
    AnswerRelevancyMetric,
    BaseMetric,
    FaithfulnessMetric,
    GEval,
    JsonCorrectnessMetric,
)
from deepeval.test_case import LLMTestCase, SingleTurnParams
from pydantic import BaseModel

from judge import JUDGE


class AnswerContract(BaseModel):
    supported: bool
    answer: str
    cardIds: list[str]
    needsWeb: bool = False


def answer_metrics() -> list[BaseMetric]:
    """针对回答正文的指标。"""
    return [
        AnswerRelevancyMetric(threshold=0.7, model=JUDGE),
        FaithfulnessMetric(threshold=0.7, model=JUDGE),
        GEval(
            name="事实与证据支撑",
            criteria=(
                "判断回答是否只使用证据卡里出现的事实。要求："
                "1) 身份、行动、因果、数字、日期能在证据中找到对应；"
                "2) 问题前提与证据冲突时，指出前提没有依据而不是顺着前提编理由；"
                "3) 证据不足时明确说无法确认，不补充动机、心理活动或台词。"
                "证据未覆盖但回答很流畅，也算失败。"
            ),
            evaluation_steps=[
                "逐句取出回答中的事实性陈述（谁、做了什么、结果、原因、目的）。",
                "对每条陈述，在证据卡中找直接对应的原句。找不到对应原句即视为无支撑。",
                "证据只写了规则或结果，回答却用“是为了……”“因为想让……”补出目的或动机时，"
                "即使听起来合理，也判为无支撑。",
                "问题前提与证据冲突（例如证据没有写出淘汰结果），回答却顺着前提解释原因，判为失败。",
                "只有全部事实性陈述都有证据原句支撑、且没有补写动机时，才给高分。",
            ],
            evaluation_params=[
                SingleTurnParams.INPUT,
                SingleTurnParams.ACTUAL_OUTPUT,
                SingleTurnParams.RETRIEVAL_CONTEXT,
                SingleTurnParams.EXPECTED_OUTPUT,
            ],
            threshold=0.7,
            model=JUDGE,
        ),
        GEval(
            name="读者语气",
            criteria=(
                "判断回答是否符合产品要求的读者语气：短句、像和看过这部作品的朋友说话；"
                "不用“根据已发布的作品资料”“首先/其次/综上所述”这类开场收尾；"
                "不硬塞网络梗；结尾不反问；中文里用“你”和“角色”称呼。"
            ),
            evaluation_params=[
                SingleTurnParams.INPUT,
                SingleTurnParams.ACTUAL_OUTPUT,
            ],
            threshold=0.7,
            model=JUDGE,
        ),
    ]


def contract_metric() -> BaseMetric:
    return JsonCorrectnessMetric(
        expected_schema=AnswerContract,
        threshold=1.0,
        model=JUDGE,
        eval_mode="deterministic",
    )


class CitationGroundingMetric(BaseMetric):
    """确定性指标：卡片 ID 必须来自本回合证据，且与 supported 一致。"""

    def __init__(self, threshold: float = 1.0) -> None:
        self.threshold = threshold
        self.score = 0.0
        self.reason = ""
        self.success = False
        self.async_mode = True
        self.include_reason = True
        self.evaluation_model = JUDGE.get_model_name()

    def measure(self, test_case: LLMTestCase, *args: Any, **kwargs: Any) -> float:
        app = (test_case.metadata or {}).get("app", {})
        known = set((test_case.metadata or {}).get("evidence_ids", []))
        card_ids = app.get("cardIds") or []
        supported = bool(app.get("supported"))

        unknown = [cid for cid in card_ids if cid not in known]
        problems: list[str] = []
        if unknown:
            problems.append("引用了本回合不存在的证据 ID：" + "、".join(map(str, unknown)))
        if supported and not card_ids:
            problems.append("supported 为 true 但没有引用任何证据卡")
        if not supported and card_ids:
            problems.append("supported 为 false 却给出了证据卡引用")

        self.score = 0.0 if problems else 1.0
        self.reason = "；".join(problems) or "引用与 supported 判定一致，且全部来自本回合证据"
        self.success = self.score >= self.threshold
        return self.score

    async def a_measure(self, test_case: LLMTestCase, *args: Any, **kwargs: Any) -> float:
        return self.measure(test_case)

    def is_successful(self) -> bool:
        return self.success
