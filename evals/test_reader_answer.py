"""探索助手回答阶段的 eval 套件。

运行：evals/.venv/bin/deepeval test run evals/test_reader_answer.py
"""

from __future__ import annotations

import pytest
from deepeval import assert_test
from deepeval.test_case import LLMTestCase

from dataset import CASES, prefetch
from metrics import CitationGroundingMetric, answer_metrics, contract_metric

# 并行跑一次被测应用；每个用例复用同一份输出，避免重复计费。
RESULTS = prefetch()


def result_of(case: dict) -> dict:
    result = RESULTS[case["id"]]
    if "error" in result:
        pytest.fail(f"被测应用调用失败：{result['error']}")
    return result


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_answer_quality(case: dict) -> None:
    result = result_of(case)
    data = result["data"]
    print(f"\n[{case['id']}] supported={data.get('supported')} {result['latency_ms']}ms")
    print(f"回答：{data.get('answer')}")

    test_case = LLMTestCase(
        input=case["question"],
        actual_output=data.get("answer", ""),
        expected_output=case["expected"],
        retrieval_context=[card["text"] for card in case["evidence"]],
        metadata={"case": case["id"], "app": data},
    )
    assert_test(test_case, answer_metrics())


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_contract_and_citations(case: dict) -> None:
    result = result_of(case)
    test_case = LLMTestCase(
        input=case["question"],
        actual_output=result["raw"],
        metadata={
            "case": case["id"],
            "app": result["data"],
            "evidence_ids": [card["id"] for card in case["evidence"]],
        },
    )
    assert_test(test_case, [contract_metric(), CitationGroundingMetric()])
