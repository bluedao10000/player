# Folio 最终源码固定题验收

**最终源码在 51 个实际新回合中联合通过 2 题（3.9%）。Golden 为 1/34，发布门槛为 29/34，发布验收未通过。** 通过题是 `bebop-awareness` 和 `R05`。51 个回合都进入 completed，读者实际收到 2 个完整回答、19 个有限回答与 30 个缺口提示。[结构化成绩](scoring/summary.json) · [逐题联合判定](scoring/grades.json)

| 同一组原题 | 历史 D 联合 | 首轮 Foundation 联合 | 最终 Foundation 联合 | 最终事实通过 | 最终两张读稿票通过 | 最终 full / limited / gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Golden](golden.zip) | 6/34 | 2/34 | **1/34** | 18/34 | 17/34 | 1 / 16 / 17 |
| [Acceptance](acceptance.zip) | 0/7 | 0/7 | **0/7** | 0/7 | 0/7 | 0 / 0 / 7 |
| [Regression](regression-v21.zip) | 2/10 | 1/10 | **1/10** | 4/10 | 3/10 | 1 / 3 / 6 |
| 全部 | 8/51 | 3/51 | **2/51** | 22/51 | 20/51 | 2 / 19 / 30 |

首轮与最终批均采用同一 ChatGPT 模型。逐题配对，47 题两轮均失败，1 题两轮均通过，2 题首轮通过而本轮失败，1 题首轮失败而本轮通过。历史 D 的八道通过题在本轮均未联合通过；历史批使用 DeepSeek 生成和审稿。两个时期的差异包含模型及系统的共同变化。同模型两轮也都是每题单次采样。[逐题三方配对、UUID 与正文哈希](comparison.json)

## 失败诊断与六级验收

最终批 51 条回执均有 v2 阶段检查点。44 题的上游证据覆盖被标记为不充分。17 个 limited 通过全部外部审核轨，交付不完整仍记联合失败。所有缺口均有实际交付文本与终态；这批 1,205 次内部模型请求都得到 HTTP 200，说明主要缺口出现在内容生成、证据覆盖与审核决策环节。[实际独立票](editorial.json) · [请求及用量](metering.json)

- A7 有 3 条证据与 8 个事件，上游覆盖判定充分，7 轮候选审核仍未过。事实轨指出正文将逃亡时持有药物扩写成“一直”持有，读者最终收到 gap。[Acceptance 阶段理由](acceptance.zip)
- R06 有 7 条证据与 14 个事件，上游同样判定覆盖充分。四轮审核中，事实轨定位到“悬赏目标已死”的段落引用没有明确说明毛就是悬赏对象。最终为 gap。[Regression 阶段理由](regression-v21.zip)
- `bebop-partners` 的最终快照有 9 条证据、3 个事件。指出两人共同追捕目标有来源；说明其同住地点和共同追查血案则超出该段引用，最终仍为 gap。`naruto-character` 收到有出处的 limited，独立三票通过。[Golden 阶段理由](golden.zip)

| 维度 | 固定题联合通过 | 适用范围 |
| --- | ---: | --- |
| L1 Knowledge | 0/9 | 版本、读者边界及世界设定；事实票另在全部 51 题计分 |
| L2 Character | 2/14 | 决策、动机、人物认知与视角 |
| L3 Relationship | 0/4 | 人物关系与互动 |
| L4 Story Reasoning | 0/14 | 因果、时间、伏笔及回收 |
| L5 Narrative Quality | 0/10 | 分析及讲述题 |
| L6 Long-term Consistency | 无固定题 | 独立真实创作验收第 5 轮有 1/2 部作品提交首幕，0/2 完成长程分支全流程 |

六级映射以题目的主维度为准。L5 的原创创作和 L6 的分支跨轮使用单列回执。《火影忍者》首幕通过双轨、提交且相同请求能重接，后续正文与状态记录不同步；《星际牛仔》首幕的跨角色动作顺序与文本不符。[两作原创与分支验收](../creative-results/README.md)

## 用量、延迟与人审

最终批实际生成和内部审稿使用 12,939,506 token。153 张独立模型票另用 937,825 token，**合计 13,877,331 token**，含供应商报告的缓存。生成任务从上海时间 2026-12-04 14:02:13 至 14:33:06。端到端 p50 为 **130.114 秒**、nearest-rank p95 为 **269.868 秒**；Pi 模型跨度分别为 129.080 和 269.019 秒。首轮端到端为 151.038/288.803 秒，历史 D 为 44.417/104.838 秒。供应商未给出费用，美元金额未知。[计量及响应状态](metering.json)

最终批 51 篇实际交付正文均进入盲审工单。当前绑定最终正文的逐题人工双轨回票为 **0**。真实阅读者可填写两轨结论、理由和姓名后交回。所有模型票均保留模型身份；先行工单已备好相同两道题的新答案。[最终 51 题盲审包](scoring/human-review.json.gz) · [最终两题先行工单](human-first.json)

## 固定输入与重建

本批从提交 `788357f1379f1346608ced13c4eb854871acf603` 的 Git 对象提取源文件、构建 Gin 和启动 Pi。最终 345 个文件的内容指纹为 `300e4d34e96da5346aaec9776125f42410f4007029f877837c85a52a53bd13e3`。评分器来自 `42c061e`，两提交间的受测业务源无差异。[源码与路由](source.json)

全新 loopback 数据库用同一份历史 D 语料 dump 恢复，迁移账本升级至 079。新的测试读者、Gin 进程、Pi SQLite 和 51 对 session/client ID 与首轮隔离。渲染、核验及外部评审使用 Magpie 的 ChatGPT 账号 `codex/gpt-6.2-sol`，四线程运行原有 Golden、Acceptance、Regression 三套题。原始问题、rubric、段落、作品与阅读位置、三轨审稿提示和自动硬门与首轮相同。[首轮配置及报告](../reader-20261204/README.md) · [历史 D](../../delivery-fix/README.md)

首轮 Bruce 对两篇旧正文的整包 “Pass” 绑定旧 UUID 及其正文哈希。最终批次的新答复有独立工单与独立评分。[首轮人工反馈](../reader-20261204/human-feedback.json)


以上三套题、固定语料、候选与修订断言、硬门及回归评分共 9 个输入文件，已对照历史提交逐一核验 SHA-256。评分时每个最终回合还与历史同题逐项核对作品、版本、章、场景和原问题。最终批冻结的源码指纹与归档时工作树业务源码完全一致。[输入哈希](../reader-20261204/inputs.json) · [源码复核](source-difference.json)

从仓库根目录执行以下命令可离线重建成绩。传入已由人填写的独立票可另外统计实际人评覆盖。

```sh
batch=evals/story-runtime/foundation/final-20261204
result="$(mktemp -d)"
python3 -B evals/story-runtime/assess_foundation.py "$batch" --output "$result/scoring"
python3 -B evals/story-runtime/foundation/check_human.py --pack "$batch/human-first.json" --ballots "$RETURNED_HUMAN_BALLOTS"
```
