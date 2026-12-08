# Folio Anime Agent · Phase 0 架构审计

**决策摘要。** 建议保留 Gin/PostgreSQL 的作品知识、授权和发布边界，沿用 Pi 的会话、模型提交和恢复机制。重构入口应选读者的一个完整回合。先统一证据范围、冻结理解、阶段回执和交付判定，再让原有规划与讲述模块接入。D 已实现其中一段，历史 51 题仅 8 题联合通过，目前缺少将其设为默认的验收依据。

[交互架构图和提问流程](index.html) · [架构图源](architecture.mmd) · [流程图源](turn.mmd) · [全部 Agent 源文件及依赖](modules.md) · [数据库与客户端](knowledge.md) · [A–F 执行链](story.md) · [题集、历史成绩与复算](evaluation.md)

## 审计边界

2026-12-04（上海）。开始时本地 main 工作区干净，HEAD 与 `git ls-remote origin refs/heads/main` 均为 `96ea227e1204622f20ab9e7ea309e9cf5c0cc97a`。从该点新建 `refactor/story-intelligence-runtime`。仓库内未找到 AGENTS.md；开发边界依据根 README、文档索引、架构治理、CI 和模块测试。此报告描述仓库接线与本地验证；线上环境变量和实例状态未采样。此次交付限于 Phase 0。[项目入口](../../README.md) · [治理规范](../架构治理.md) · [CI](../../../.github/workflows/folio-player.yml)

## 当前模块和数据流

| 路径 | 谁做决定，写到哪里 |
| --- | --- |
| 读者探索 | H5 与 SwiftUI 提交作品、阅读位置和问题。Gin 绑定读者与作品版本，在 PG 建立 turn，持租约调用 Node。Agent 使用回合凭证回调 Gin 取证。Gin 最后用本 run 的工具回执核对卡片 ID，再按 attempt 写入回答和状态。客户端轮询会话。请求、租约重接、中断、历史过滤逐步列于[知识审计](knowledge.md)。 |
| 故事回答 | 意图匹配后首次创建的 turn 固定 protocol 23 与 variant。未配置时为 A。A/B/C/E/F 复用 wholeAnswer，按变体调整规划、理解、推理或终审；D 走 retrieval → evidence → understanding → reasoning → planning → composition → review，再由 Go 提交回复。普通查证和旧协议另有接线。详见[分派、审核与失败出口](story.md)。 |
| 作品制作与断言入库 | research 读来源、以独立 SQLite 恢复生成与校验；配置和 planning 通过 runProductionModel。story-extract-cli 绑定段落摘要，产生候选；Go 的提案、审核、发布才影响权威知识。Bebop 的人物肖像/画面约束和分集取证规则是制作输入。详见[提取器](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-extraction.ts)、[制作调用](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/research.ts#L92)、[发布服务](../../apps/api/internal/service/story/pipeline.go)。 |
| 运营与旁路 | server 的主 Harness 注册 media 和 growth，Agent 状态计数器区分配置、取证和规划。分集来源 CLI/恢复入口独立运行。工作台使用 pi-ai.streamSimple，经 NDJSON 输出 token、提案和用量，读者探索端点返回 JSON。用量先落独立 model-usage.sqlite outbox，经拉取与 ACK 对账。详见[HTTP 分派](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/server.ts)、[工作台](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/workbench.ts#L57)、[回执](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/model-api.ts#L74)、[生产恢复调用](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/sync/ops/production/recover-episodes.py)。 |

## Pi Durable 实际边界

npm 声明、lockfile 和本机安装的 pi-durable、pi-ai、pi-schema、chord 均锁定 1.5.2。Node v24.13.0。核对安装包 exports、dist/harness/types.d.ts 的 Conversation.fork、Harness.resume、dist/harness/harness.js 的 scheduler 接线，以及 SQLite Node 入口。可用 `npm ls @earendil-works/pi-durable @earendil-works/pi-ai @earendil-works/pi-schema @earendil-works/chord -w @anime/agent` 复查。[依赖声明](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/package.json) · [锁文件](../../package-lock.json) · [Pi 源项目](https://github.com/earendil-works/pi)

- **会话和恢复。** server 打开主库，openExploration 打开独立 exploration.sqlite，注册工具和 lookup task、配置模型与重试、调用 resume。turn 文档按 turnId 记录协议、阶段会话、取消标记及部分完成回复；查证凭证仅属于对应 conversation。Pi 自身提供事务、任务及会话历史，Folio 仍需定义哪些领域步骤可以重试。[入口](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/server.ts#L24) · [注册与作用域](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L96) · [lookup 恢复](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L194)
- **模型与副作用。** submitContentStep 在同一事务中按 conversation/requestId 找回既有提交，固定原模型路由，no_model 时使用 continue。D 在另外的 Pi 文档中保存 Folio 阶段输出与错误，对新增日志验证前缀。已提交阶段可以跳过；外部调用成功到阶段日志落盘之间仍需稳定请求键。Pi 的 conversation fork 可复用为执行能力，业务侧仍缺分支状态与证据继承规则。[模型路由](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/content-provider.ts#L61) · [提交](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/durable-content.ts#L13) · [日志事务](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pi.ts#L15)
- **上下文和工具。** 通用问答指令、意图工具白名单、历史选取、阶段 prompt、模型角色及输出解析已存在，分布在 Go、exploration 和 story 模块。storyPiPhase 给生成与复核分配隔离的无工具 conversation；两个模型引用可配置为同一底模。可从这些现成边界提取 Pi adapter、按任务的 PromptCompiler 与 ContextAssembler。公开读者响应在完成后交付；未来流式输出需要与审核后的可见性协调。[工具与上下文](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L246) · [阶段装配](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L735) · [模型选择](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/content-config.ts#L30)

## 领域能力与所有权清单

| 能力 | 可复用资产 | 仍需建立的契约 |
| --- | --- | --- |
| Worldbook 与事实 | 发布版本、段落来源、关键词排序、断言与带证据的链接、揭晓点和角色认知过滤 | 懒加载元数据目录、向量召回及混合排序、受同样过滤约束的图扩展与召回评测。继续从 PG 取权威事实。[检索证据](knowledge.md) |
| 人物、关系与故事理解 | StoryEvidence / Event / Observation / Knowledge、解释和叙事意义、关系双方行为与情绪、因果父边；快照有 schema_version、work_version 和深冻结校验 | 作品级可修订快照、每条解释的来源/置信与替代记录、人物资产、双方随事件演变的视角、长期人物弧/故事弧、世界约束、未决问题和矛盾登记。角色卡用引用连接知识库；故事阶段和说话样例应有出处。[理解结构和验证](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts) |
| 规划与模拟 | 已有情节入口、原文约束、重述、修稿和复杂问题的推理/证据分面 | 统一 scene schema 约束场景目标、演员状态、各自知情范围和行动目标、冲突、推进、情绪与结尾变化。加入决策/对话模拟和跨场景连续性验证。基于现有复述成绩尚无法判断原创质量。[规划及局限](story.md) |
| 五类记忆 | 作品共享知识在 PG，角色已知事实有 awareness 锚点。读者 turn、已答原文和引用在 PG；Pi 保留模型交互日志 | 以 work/version、角色、reader/session/branch 区分作用域。为用户偏好、剧情经历及角色私有认知定义保留原文的记录，验证 memorize/revise，支持召回、关联、整合、遗忘、溯源。跨实例长期状态建议由 Go/PG 持有，Pi SQLite 保存可恢复的执行引用。[会话和历史](knowledge.md) |
| 剧情事件与分支 | Pi 阶段 reducer、Go 读者会话和本机预置选择各有明确用途 | 需要业务事件、父分支及基准快照、回滚/对比和 Finalize Turn 的幂等提交。提交校验要覆盖引用、canonical 隔离、人物、剧情连续性和目标分支。多个专家读取同一冻结快照，仅向 Astra 提议变更。[状态边界](story.md) |
| 领域服务 / MCP | resolve_entity、get_work_profile、get_character_profile、get_story_timeline 等工具已有 Pi→Gin 实现，get_world_knowledge 已覆盖部分世界查询 | 编排层可复用只读接口；simulate_character_decision、plan_story/create_scene/evaluate_scene 等仍需单独的输入、授权与结果模型。当前工具注册没有证明存在外部 MCP 服务。[工具定义](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-intelligence.ts#L4) |

参考范围：pi-rp 提供角色扮演运行时的设计对照；Narra 展示了角色视角和叙事关系的查询方式。通过 npm 元数据核对 @xicode/pi-roleplay 0.5.0 的 peer 范围涉及 pi-coding-agent、pi-agent-core 和 pi-ai，尚无与本项目 Durable 1.5.2 兼容的运行验证。以上均作设计参照。[pi-rp](https://github.com/2722550596/pi-rp) · [Narra](https://github.com/florinutz/narra) · [pi-roleplay 包](https://www.npmjs.com/package/@xicode/pi-roleplay)

## 保留、重构与删除决策

| 决策 | 本次盘点结论 |
| --- | --- |
| 保留 | Go 发布流程与公开 API、075 断言与引用、读者作用域和工具回执、Pi 固定路由与稳定 requestId、冻结理解校验、现有全篇规划和两轨评审素材、历史协议及全部题目与原始回执。 |
| 优先重构 | 将新 turn 的协议选择、阶段输入输出、错误与重试策略收敛为一条管线，适配既有 Pi 会话。统一 A/旧协议与 D 的选证、规划、修稿和终审契约。把“已复核”“事实通过”“叙事通过”“完整/有限/缺口”分别记录，使终态可追溯。 |
| 延后建模 | 在冻结快照与提交契约稳定后，再决定 understanding snapshots、session events、branch snapshots、memory records 如何映射到现有实体。075 的发布快照只限定可见的断言；长篇剧情快照还需记录事件位置和派生状态。本阶段无迁移。 |
| 删除清单 | **本轮零项。** 候选退役对象是新回合入口中的 A–F 消融分派和重复的规划/审核包装。条件是历史回放兼容、旧回合能重接、统一入口在同题同资料下通过验收。制作、工作台和原生预置选择各自有调用者，继续保留。 |

## 核验与阶段结论

- Agent 工作区 `npm run check --workspace @anime/agent` 通过 TypeScript 检查和 269 项测试，0 失败、0 跳过。单独的 story-*.test.mjs 为其中 163 项。根 `npm run check:imports` 检查 178 个 TS 模块、442 条静态运行时依赖。隔离 PostgreSQL 和读者入口的具体命令及结果见[知识审计](knowledge.md)。
- 历史回执复算为 Golden 6/34、Acceptance 0/7、Regression 2/10。51 个回合中 9 个 full、33 个 limited、9 个 gap。该批 153 张评审票来自同一模型，未见独立人工验收。当前 HEAD 与归档运行源码指纹不同。本次离线复算不产生新版本质量成绩。[历史评测及局限](evaluation.md)
- 两张 Mermaid 图已本地渲染，逐个核对节点来源；离线 HTML 在 Chrome 的 390px 和 1280px 宽度验证视图切换、节点详情和前后导航。

Phase 0 的产物是上述现状、证据与变更清单。Phase 1 由 Bruce 确认后启动。
