# Folio Anime Agent Architecture v1.0

读者可以查证某一集的人物与事件，也可以选一次带出处的回答，在自己的分支里写下一幕。Gin 用登录身份、作品版本和阅读位置约束两条路径。作品事实由已发布的 PostgreSQL 资料提供。原创剧情和读者约定写入私人分支，保留每一次修改的原文和来源。[历史架构审计](story-intelligence-audit/README.md) · [运行时基础](story-runtime-foundation.md) · [读者分支接口](story-branch-api.md)

## Runtime 模块依赖图

```mermaid
flowchart TD
  H[H5 读者探索及私人分支] --> G[Gin 读者身份 / 会话 / 作品版本]
  G --> Q[探索回合]
  G --> B[分支命令和任务租约]
  Q --> P[Pi Adapter / 分阶段检查点]
  P --> K[Gin 已发布知识与当前回合回执]
  K --> W[Worldbook 检索 / 证据和视角范围]
  W --> U[冻结 Understanding State]
  U --> A[推理与叙事规划]
  A --> C[生成 / 事实与叙事复核]
  C --> Q
  B --> S[私有场景服务 / Pi 阶段会话]
  S --> W
  U --> V[角色资产 / 双向关系 / 各角色可见信息]
  V --> N[场景计划 / 决策模拟 / 正文与状态提案]
  N --> R[事实审核 / 叙事审核]
  R --> F[Go Finalize Turn / State Reducer]
  F --> E[(PostgreSQL 事件、分支检查点与记忆)]
  E --> S
```

## 从问题到可恢复的回答

1. Gin 将作品、版本、读者、阅读位置和回合 ID 绑定到工具请求。Pi 在首次提交时记录运行时版本。基础运行时用稳定阶段 ID 执行取证、理解、推理、规划、写作和审核。重连复用原阶段及其模型回执。[入口](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts) · [流水线](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts) · [阶段持久化](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pi.ts)
2. Worldbook 在已授权资料池中按显式名称、稀疏词项及字元向量的余弦相似度排序，再沿已知关系补充条目。索引返回 ID，正文按需取用。召回上限、原作版本和资料来源共同约束进入模型的上下文。未命中的同义表达仍可能导致漏召回。[检索实现](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-worldbook.ts)
3. 理解快照区分已知、推断和未知，记录作品、视角、时序、出处和置信度。Context Assembler 按角色生成可见输入。Prompt Compiler 给每个阶段声明任务、输入与输出。状态校验器负责核对回执身份和可交付内容。[理解状态](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts) · [上下文](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-context-assembler.ts) · [提示编译](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-prompt-compiler.ts) · [验证](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-validation.ts)

## 专家角色与领域工具

Anime Domain Service 提供 14 个可调用操作，覆盖实体与作品资料、角色与关系分析、动机、时间线、反事实、决策模拟、规划、创作和审核。每份工具回执标记作品版本、快照 ID 和证据引用。Astra 汇总任务，Sol-1 至 Sol-6 分担取证、人物、关系、时序、创作与审核。内部创作入口调用 create_scene；角色名对应明确的职责和执行轨迹。作品理解投影标记原作事实、解读、假设和用户原创，每项带出处与内容指纹。前后快照可以按项比较。[领域工具与分工](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/anime-domain-service.ts) · [理解修订](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-work-understanding.ts)

## 从查证到原创分支

| 代码契约 | 输入、输出与责任 |
| --- | --- |
| SceneRequest、SceneBranch、CharacterAsset | 本轮问题、获准的证据卡、冻结快照、演员表和私有分支状态。角色资产保留已知特质的来源，缺失项可以保持未知。[领域类型](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/original-scene-domain.ts) |
| OriginalScenePlan、Decision | 计划声明角色、地点、冲突、目标和状态变化。决策阶段按角色收窄可见信息；关系有方向，同一事件可以产生不同反应。[规划与决策](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/original-scene.ts) |
| FinalizedSceneTurn | 正文与事件、状态差值、关系差值、记忆、未解问题和证据引用共同进入审核。计划、角色决策和正文有界修复；重写后的正文重新进入事实与叙事两轨审核。[创作与审核](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/original-scene.ts) |
| storySceneHandler | 内部接口按回合身份及输入摘要合并重复请求。Pi 为该回合独立持久化每个模型阶段。Gin 领取和续接队列任务，最终把经过审核的输出交给 Go 归约。[内部服务](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-scene-service.ts) · [Gin 接口](../apps/api/internal/handler/reader/story_branches.go) |
| Finalize、EditMemory、History | Go 在同一事务内验证版本、原文、角色、引用及状态旧值，写入回合、状态和新版本。分叉和回滚从指定检查点创建新分支，保留全部祖先记录。[Go 服务](../apps/api/internal/service/storysession) · [分支与五类记忆接口](story-branch-api.md) |

迁移 077 创建 story_branches、story_branch_turns 和 story_scene_jobs。迁移 078 为记忆命令和审核诊断分别增加字段。迁移 079 为已提交的理解投影增加检查点格式约束。后续创作读取同一个分支头，分叉读取祖先检查点；读者响应裁掉内部投影。Pi SQLite 保存阶段输出和模型执行记录；PostgreSQL 保存可面向读者恢复的已提交状态。[077](../database/migrations/077_story_branches.sql) · [078](../database/migrations/078_story_memory_and_receipts.sql) · [079](../database/migrations/079_story_understanding_checkpoint.sql)

## 本地运行与验收

先按项目开发流程启动本地 PostgreSQL、Gin 和 Agent。将本地 Gin 和 Agent 两个进程的 FOLIO_STORY_RUNTIME_VARIANT 设为 foundation-v1。使用本机已登录 ChatGPT 的 Magpie 网关时，CONTENT_AI_MODE 设为 magpie，MAGPIE_CONTENT_MODEL 与 MAGPIE_CONTENT_REVIEW_MODEL 均设为 codex/gpt-6.2-sol，MAGPIE_ACCOUNT 记录 ChatGPT。读者进入作品对话，查到出处后展开「我的剧情分支」，选择查证回合即可创作。分支比较、恢复和记忆修订通过同一读者权限访问。[配置解析](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/content-config.ts) · [H5 入口](../apps/web/src/features/worlds/story-branches.tsx)

全仓回归通过 npm run check 执行。固定题从真实 reader HTTP 入口采集，对三套题分别保存阅读位置、资料版本、用量、耗时、分数及失败回执。原创用例另行验证多轮、分叉及回滚。历史 D 来自 2026-12-03 的归档，51 题中 8 题联合通过。新批次使用 ChatGPT 生成和审核，历史批次使用 DeepSeek。模型差异应随分数一同报告。独立人评绑定交付正文哈希，模型票和缺失人评分别记录。达到发布门槛前，默认探索运行时继续使用 A。[历史基线](story-intelligence-audit/evaluation.md) · [首轮评测与人工反馈](../evals/story-runtime/foundation/reader-20261204/README.md) · [最终提交全量验收](../evals/story-runtime/foundation/final-20261204/README.md) · [原创与分支验收脚本](../evals/story-runtime/foundation/creative.py)

工程回归命令、真实作品复测方法、发布门槛和已知局限汇总在[重构验证记录](story-runtime-verification.md)。
