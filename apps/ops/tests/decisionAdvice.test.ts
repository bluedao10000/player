import test from "node:test";
import assert from "node:assert/strict";
import { decisionAdvice, decisionSummary } from "../components/site/decisionAdvice";

test("decision advice follows the actual failure, even if a review mentions another category", () => {
  for (const [issue, label] of [
    ["editor:画面没有依据", "文稿审核"], ["schema", "格式校验"],
    ["visual:人物不符", "视觉审核"], ["reference", "参考图"],
    ["bad frame", "画面裁切"], ["source-404", "章节资料"],
    ["catalogue", "章节资料"], ["constructor", "其他问题"],
  ]) assert.equal(decisionAdvice(issue)[0], label);
  assert.equal(decisionAdvice(null)[0], "其他问题");
});

test("only pending rows count, grouped by cause", () => {
  const pending = (issue: string) => ({stage: "decision", issue});
  assert.equal(decisionSummary([pending("editor:x"), pending("schema"), pending("editor:y"),
    {stage:"verified",issue:"visual:x"}, {stage:"deferred",issue:"visual:y"}]), "文稿审核 2 项、格式校验 1 项");
  assert.equal(decisionSummary([]), "");
});
