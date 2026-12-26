# FolioHarness 离线基线与 Propose–Compose

`manifest.json` 固定 harness schema、父版本、prompt/policy bundle、离线 runtime、评测套件、随机种子、holdout 和预算。候选配置只有 `promptVersion`、`strategy`、`model` 和安全参数，不能覆盖 verifier、evaluator、fixture、线上 state 或 egress，也不允许把 grader verdict 写入 candidate prompt。

`role-dialogue.json`（v1）、`role-dialogue-v2.json`（v2，8 条训练 + 4 条完全独立留出，含 5 例真多轮 `questions[]` 与有效 `history`）与 `story-qa.json` 是版本化 fixture set，各自包含独立 holdout。`manifest.json` 和 `story-qa-manifest.json` 分别固定两类基线评测的 parent、bundle 与预算；`propose-compose-role-dialogue-manifest.json`（v1 保留不动）、`propose-compose-role-dialogue-v2-manifest.json`（当前版本 `role-dialogue-propose-compose-v2-004`，`parent` 指向 `role-dialogue-propose-compose-v2-003`。`v2-002` 将 36 句 `voice.samples` 替换为无关日常/工作语料，`v2-003` 进一步清理全部 12 例 `scene` 中提前预告后续轮次、虚假前提或评分要求的字段并去掉 `scene.id` 的 `-v2` 后缀，保持题面、人设、分组、历史、问题与 `voice.samples` 不动。`v2-004` 仅更新提示词与硬校验的源码引用，保留既有用例和分组。清单显式包含第五维 `liveliness`，且 `promptBundle.sha256` 对应 `roleplay/turn.go` 源文件、`policyBundle.sha256` 对应 `roleplay/guard.go` 源文件的复现 SHA-256）和 `propose-compose-story-qa-manifest.json` 额外配置了 P2 的 `maxProposals`、`maxComposes` 与 `proposeCompose` 维度。Go 包 `folio.local/apps/agent/harness` 的 `RoleplayAdapter`、`StoryAdapter` 及其离线 `RoleplayCandidateRunner`、`StoryCandidateRunner` 复用生产离线 Turn/Orchestrator，固定 evidence 工具并记录统一 `folio-trace/v1` trace。adapter 与生成器只接受注入接口，不会发起网络调用，也不写死具体模型、厂商或 API。

## 离线测试与 A/B 评估

```sh
go -C ../.. test -count=1 ./...
go -C ../.. test ./harness -run 'TestEvaluateAB'
```

`EvaluateAB` 是最小离线 A/B 入口。调用方先用 `DecodeManifest` 和 `DecodeFixtureSet` 读取本目录文件，再传入 baseline 与 candidate 的 `CandidateRunner`。它会对 training 与 holdout 各执行一次，返回每个 fixture 的 trace 和完成/错误比较。candidate 只收到 manifest 的 `CandidateConfig`，holdout 通过副本用于评估，固定集合不会被写回。

## P2 自动 Propose–Compose 离线示例

`Generator` 实现 Harness² 风格的离线 Propose–Compose–Select：

- **训练/holdout 严格隔离**：`Proposer`、`Composer` 与 `Selector` 只能读取训练 fixture 副本、脱敏后的训练 trace 以及剥离 holdout 后的训练评估结果，不能读取 holdout 内容，也不能修改固定 fixture。
- **可注入接口与配置驱动**：`Proposer`、`Composer`、`Selector` 均通过接口注入；模型与策略来自 `CandidateConfig`、manifest 或显式 `GeneratorConfig`。
- **稳定 ID 与统一 Trace**：生成稳定的 `candidateId`（`cand-...`）、`proposalId`（`prop-...`）、`composeId`（`comp-...`）与 `composeRunId`（`crun-...`），并将 proposal、compose、选择理由、预算、失败与回退事件写入 `folio-trace/v1`（自动脱敏）。
- **有界预算与回退**：`maxProposals`、`maxComposes`、`maxTokens` 与 `timeout` 由配置和 manifest 上界控制；无效 proposal、空回复、grader verdict 泄露、超时或预算耗尽时保留 baseline 或当前最佳候选。
- **多维综合排序**：`MetricComposer` 与 `DeterministicSelector` 基于 trace metrics 综合角色对话的 `voice`、`emotion`、`empathy`、`characterConsistency`、`liveliness`（v2 显式启用五维，v1 保持原四维）和剧情问答的 `evidence`、`citationSafety`，允许缺失维度，采用确定性排序与稳定平局规则。

最小可运行离线示例（分别接入 `RoleplayAdapter` 与 `StoryAdapter`，仅用于离线烟雾验证，不作为发布依据）：

```sh
# 角色对话 v2（默认套件：8 训练 + 4 独立留出）
go -C ../.. run ./evals/harness \
  -manifest ./evals/harness/propose-compose-role-dialogue-v2-manifest.json \
  -fixtures ./evals/harness/role-dialogue-v2.json \
  -eval-holdout -quality-gate

# 角色对话 v1（保留可选）
go -C ../.. run ./evals/harness \
  -manifest ./evals/harness/propose-compose-role-dialogue-manifest.json \
  -fixtures ./evals/harness/role-dialogue.json \
  -eval-holdout

go -C ../.. run ./evals/harness \
  -manifest ./evals/harness/propose-compose-story-qa-v2-manifest.json \
  -fixtures ./evals/harness/story-qa-v2.json \
  -eval-holdout
```

## 剧情问答 v2

默认文件为 `story-qa-v2.json` 和 `propose-compose-story-qa-v2-manifest.json`。短篇、题目、证据卡和评分要点逐例固定，训练与留出各 10 例，作品和问题互不重复。两组都包含单卡查证、跨卡推理、无关卡、错误前提、部分可答和完全缺证的题目。每条 payload 用 `HashJSON` 校验，清单用 `Manifest.Hash()` 校验。清单中的 prompt 和 policy 哈希分别对应 `exploration/companion_voice.go` 与 `harness/story_judge.go` 源文件。v1 文件保留用于回放。

真实 staging 先生成回答，再通过同一网关单独盲评。生成请求不含 `reference`（评分要点）或 `insufficient`（整题缺证）。评委根据题目、前情、证据卡、评分要点、可见回答和实际段落引用打分，看不到候选身份和策略。同一轮评测中，同一用例的盲评输入完全相同时复用分数，引用不同会重新评分。

- `evidence` 取事实支持度与问题覆盖度的较低值。引用存在仍可能编造情节，部分有据时须回答已知部分并指出未知部分。
- `citationSafety` 取解析器引用有效性与盲评段落引用匹配度的较低值。仅整题缺证时，明确表示无法确认且不作事实断言的回答可以不附引用。对可答题一概拒答，两项都得 0 分。
- 0 分参与统计。评委请求失败、缺字段或分数越界会使评测失败，演进按 `technical` 停止。评委用时计入总执行预算，回答延迟指标只统计生成请求。

上面的离线示例使用注入的桩模型和固定评分验证流程。盲评的语义准确率仍需用人工标注的模型回答校准，20 条合成样本不足以估计线上错误率。评测不参与线上回复处理。

## 真实 Staging 评测与不可变 Artifact

`staging_eval.go` 通过明确带 staging 作用域的环境变量配置真实 OpenAI-compatible 或 Magpie 网关（`FOLIO_HARNESS_STAGING_BASE_URL` / `MAGPIE_STAGING_BASE_URL`、`FOLIO_HARNESS_STAGING_API_KEY` / `MAGPIE_STAGING_API_KEY`、`FOLIO_HARNESS_STAGING_MODEL` / `MAGPIE_STAGING_MODEL`、可选 `FOLIO_HARNESS_STAGING_API_STYLE=chat_completions|responses`、`FOLIO_HARNESS_STAGING_ENABLE_THINKING=true|false|auto` 与 `FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS`）。它不会读取通用 `MAGPIE_*` 生产变量。缺失配置时默认 fail closed，不回退到离线桩模型，且绝不把 API key 写入 artifact 或日志。

`staging_eval.go` 支持 `-evolution-rounds` 参数，直接调用 CLI 默认为 0，只接受 0 到 3，并内置 450 秒 context timeout。设为 0 时走旧单轮流程且不写演进字段。设为 1 时只跑首轮不做后续改写。设为 3 时含首轮最多跑 3 轮。开启后单次运行冻结训练基线，训练未达标时按反馈重新组合候选策略块与安全参数，不训练模型。角色对话要求共情严格提升，灵动、人设一致性、声线、情绪各自不退。剧情问答只看证据和引用安全。只有先通过训练集才会跑一次留出集，要求各留出用例综合分与留出组各维度均值均不退。遇到基线封顶（`plateau`）、技术错误（`technical`）、候选重复（`duplicate`）、校验或留出不达标（`validation`）以及轮数耗尽（`budget`）都会停止并输出单个最终 artifact，把结果写入 `traceSummary.evolution` 与 `qualityGate.checks.evolutionPassed`。

```sh
FOLIO_HARNESS_STAGING_BASE_URL="https://gateway.example/v1" \
FOLIO_HARNESS_STAGING_API_KEY="..." \
FOLIO_HARNESS_STAGING_MODEL="provider/model" \
go -C ../.. run ./evals/harness/staging \
  -manifest ./evals/harness/propose-compose-story-qa-v2-manifest.json \
  -fixtures ./evals/harness/story-qa-v2.json \
  -evolution-rounds 3 \
  -out /tmp/story-qa-staging-artifact.json
```

生成的不可变 `folio-harness-artifact/v1` JSON 可直接通过 `folio-ops` 的受保护接口 `POST /api/harness/runs` 或 `scripts/harness-release.ts import` 导入，用于 Ops 指标面板展示和受控灰度/回滚。
