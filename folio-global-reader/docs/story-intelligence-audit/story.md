# Story Runtime 执行与状态审计

> 此文档保留纯 H5 改造前的记录。已移除组件的路径用于定位改造前的提交，当前运行方式见技术架构和运维手册。

基线为 `96ea227e1204622f20ab9e7ea309e9cf5c0cc97a`。下文行号均指该提交。核心结论是 A–F 共享入口和取证逻辑，只有 D 使用完整的七阶段任务日志。代码默认 A。实际部署的环境变量未经核实。

## 读者请求的真实调用链

1. Node 的 `POST /internal/exploration` 进入 `handleExploration`。Agent 核验服务凭证、解析作用域和 turnId，并设置断线与 120 秒期限。超时返回 HTTP 202，取消返回 409，固定模型不可用返回 503。[server.ts](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/server.ts#L60) · [exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L1186)
2. `answerTurn` 读取 Go 与 Agent 共用的意图规则，按首个匹配选择模式及工具。它校验请求摘要，将意图、协议和 variant 固定到 turn 文档。新故事回合使用 protocol 23，重接读取存量字段，22/23 完成的答案从 `completedStory` 返回。普通探索和部分老协议的段落查证仍走单独路径。[story-intelligence.ts](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-intelligence.ts#L28) · [exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L1013)
3. `collectStory` 受限于当前意图工具集。角色视角、问题子项、章节、开篇原段和角色决定均影响候选集。Pi 的真实工具回执构成引用来源；补查使用 `requiredLookup` 的持久任务。D 将 collect 包进 retrieval 阶段，可再按未覆盖小问扩查。[exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L323) · [收集与裁剪](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L642) · [D 补查](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L790)
4. `storyPiPhase` 按阶段名创建并复用 Pi conversation，固定 generation 或 review 模型，禁用编辑阶段工具，以稳定请求 ID 提交 JSON。D 等支持的阶段另经 wire 层编码和一次格式修复。审核格式修复只有在可机械解析且结论等价时才采纳。[exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L734) · [story-runtime-wire.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-wire.ts#L125)
5. 通过审核的段落形成含引用的 artifact。D 显式返回 full、limited 或 gap，写作失败走 writing_failed。wholeAnswer 家族成功分支写 finalReviewed 并返回，不显式附相同的三态字段。回合结束将结果保存在 Pi 文档并清空本次凭证，HTTP 返回 JSON。这里提交的是读者答案；流程未追加角色或世界的剧情事件。[exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L826) · [完成与恢复](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L1042)

## 六个开关实际切换的能力

下表适用于新建 protocol 23 故事回合。`FOLIO_STORY_RUNTIME_VARIANT` 默认 A。旧协议 22 与 23 共享 wholeAnswer，但只有 23 设置 compositionEnabled；保存的旧回合可走更早的 renderer、sourceReview、storyPlanner、fidelity 和摘录恢复逻辑。切换变量只影响随后新建的故事回合。[分派与默认值](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L91) · [版本接线](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L835) · [兼容渲染](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L863)

| Variant | 实际执行 | 审核与状态 |
|---|---|---|
| A | makeStoryBrief → wholeAnswer。讲述题可做 composition plan，按题型建立 continuity 约束，组织全文、选择来源、局部修稿 | 事实范围、因果、连续性和讲述检查按条件执行，最后用 finalVerdict |
| B | 同 A，disableNarrativeComposition 关闭讲述 composer | 保留连续性和最终审批，不能理解为关闭所有规划 |
| C | 同 A，额外抽取冻结 understanding 并运行 reasonStoryUnderstanding | 对象形态的 legacy phase payload 同时附上理解和推理；编排仍归 wholeAnswer |
| D | runStoryTask 运行 retrieval → evidence → understanding → reasoning → planning → composition → review | 记录阶段输出、失败、修复与两轨结果，可按 taskId 恢复 |
| E | 同 A，附加冻结 understanding | 保留 A 审核，不附 C 的独立 reasoning 输出 |
| F | 同 A，将最终 verifier 替换为 reviewStoryTracks | 使用当前 cards 核对，不提供 D 的冻结快照；其余 wholeAnswer 规则仍执行 |

B 的实测覆盖包括保持 continuity 与最终审批。F 的三次模型评审采用事实、故事编辑和首次读者三种指令，其结果属于两个轨道，共用配置的 verifier 路由。它们并不构成独立人工审阅。[wholeAnswer](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-whole-answer.ts#L260) · [finalVerdict 接线](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-whole-answer.ts#L392) · [reviewStoryTracks](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-review.ts#L43)

## 冻结状态实际表达了什么

| 能力 | 已实现的语义 | 尚待补全 |
|---|---|---|
| 证据与版本 | 只接纳同作品版本且有来源的回执；相同 ID 的矛盾回执从候选集剔除。事实映射 grounded，解读映射 complementary | 候选默认 visible，依赖上游授权与进度裁剪。schema_version 和 work_version 已存在，尚无持久理解修订号、父修订和矛盾处理历史。[取证](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-evidence.ts#L39) |
| 角色与视角 | Knowledge 区分读者评估和具体角色的 knows、believes、suspects、unaware；可按类别和证据强度选择解释，返回依据、替代解释、置信度 | 线上从主工具到 reasoning 的映射主要给 category，未直接设置请求角色 ID。画像工具可以查询已有断言，尚缺可独立运行的心理状态修订、角色决策模拟、角色弧和对白资产模型。[状态](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts#L76) · [推理](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-reasoning.ts#L74) · [工具映射](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-reasoning.ts#L236) |
| 人际关系 | 已有双方行动、冲突、变化、情绪推断等级；行为须绑定角色、事件和共同证据，缺乏依据的情绪保持 unknown | 快照内的变化尚未串成跨场景、双向认知与信任演化的修订链。[关系抽取](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-evidence.ts#L382) · [约束](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts#L412) |
| 事件与世界 | 有故事时间、叙事顺序、揭示时间、因果父边与防环校验。观察、角色所知和叙事意义分层。世界规则可从既有断言召回 | 构建器对事件前后条件和禁止变化初始化为空；未发现其作为跨轮规则或世界冲突校验器使用。动机、伏笔和回收的可用性取决于实际知识覆盖。[事件构建](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-evidence.ts#L240) · [因果边](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-evidence.ts#L311) · [状态合法性](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts#L361) |
| 叙事规划 | 先选 beats 和切入点，再检查时间与动作状态；可表达冲突、结尾及 0–4 张力。规划格式失败时阻止常规起草，另有有限事实回答路径 | beats 允许合法空数组；场景目标、各角色所知与行动目标、冲突生成、对白模拟和结束时持久状态变化均非强制计划字段。[Plan](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-narrative.ts#L16) · [规划](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-narrative.ts#L141) · [写作](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-narrative.ts#L208) |

状态经过结构、引用、作品版本、因果环和角色行为校验，再复制并深冻结；序列化支持恢复。reasoning 只读这份快照。规划和审核还接收同轮原始证据卡、读者可见投影和已检查的派生结果，因此统一接口时须保留证据和读者视角的边界。[冻结与恢复](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts#L471) · [读者投影](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-narrative.ts#L41) · [阶段接线](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts#L169)

## 恢复、审核和交付边界

- D 的 taskId 由 turnId 与固定后缀构成。阶段 reducer 按日志恢复签入的输出，只重跑尚未签入的阶段；工作流错误与 agent 错误使用不同预算，普通异常默认记为不可重试 stage_error。线上 D 提供 interruption 判断，没有传入 resolveAgentFailure。其他阶段一般只做 JSON 拷贝与冻结，understanding 单独执行领域 schema 校验。[任务类型与单执行者假设](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L87) · [重放与失败处理](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L142)
- Pi 存储适配器比较前缀并在事务中保存序列化日志。执行动作与签入输出之间仍有窗口。中断后可以再次进入该未签入阶段；阶段名和稳定的模型请求 ID 帮助复用结果。此机制未提供跨实例剧情写入的 exactly-once 保证。[阶段执行](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L209) · [Pi 适配器](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pi.ts#L15)
- 完整稿的事实轨检查准确性、身份、时间、因果、可见与覆盖；叙事轨需要编辑与读者两票。还检查引用、断言强度、因果与讲述结构。失败保留段落号、criterion、reason 和每轮投票，随后有限次局部修稿或重写。[双轨](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-review.ts#L12) · [聚合与修稿](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts#L181)
- 有限回答仍运行两轨，事实 coverage 只检查已答的结论。最终仅按 fact.pass 允许交付，允许带叙事失败票。证据覆盖不足时，即使全文审核联合通过也标为 limited。不能把 `finalReviewed`、HTTP 200、limited 或单项事实通过计作联合达标。[有限交付](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts#L399) · [回归用例](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/test/story-runtime-pipeline.test.mjs#L301)
- 阶段日志记录的是一次答题任务。iOS Reading 的 StoryBranch 保存预置选项索引，Web 数据来自静态目录；现有产品可保留这一体验。服务端探索执行链尚缺对话结束后的剧情 Event Log、State Reducer、Finalize Turn、按角色和用户隔离的五类持久记忆，以及分支创建、恢复、比较、回滚。iOS 选择（原路径 `apps/ios/Folio/Reading.swift#L244`） · 目录数据（原路径 `../../../folio-player/apps/web/src/features/reader/ios-data.server.ts#L119`） · [任务终点](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L3)

## 保留、重构、退役

| 决策 | 范围与前提 |
|---|---|
| 保留 | 意图共享契约、真实工具回执、已有来源/视角过滤、冻结类型和关系约束、显式失败原因、Pi journal 和稳定模型步骤、A–F 历史回放与全部评测资产。检查故事断言写入时，沿用 Go 的 Propose → Verify → Publish 边界。[发布路径](../../apps/api/internal/service/story/pipeline.go#L41) |
| 重构 | 用一条生产管线承载意图、上下文、证据、冻结、推理、规划、生成、双轨审核和状态提交。收口 exploration 内的会话装配与版本分派，并保持老 turn 的协议与输出可重放。把 full、limited、gap 和两个 verdict 作为同一交付契约。 |
| 合并重复职责 | 旧 narrativePlan/fidelity、wholeAnswer 的 composition/continuity、D 的 beats/validTimeline 各自表达计划与修稿；保留任务差异，统一输入/输出和证据绑定。复用当前已经共享的选证、强度、因果和 sceneEntry，避免再实现一套。[fidelity](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-fidelity.ts#L52) · [continuity](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-continuity.ts#L181) · [D sceneEntry](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-narrative.ts#L117) |
| 候选退役 | 统一路径通过冻结题集和真实读者入口验收后，移除新 turn 对 A–F 消融分派及重复 prompt/解析器的生产依赖。旧协议读取、已有完成答案和历史评测驱动先保留，确认历史 turn 完结与回放兼容后再定具体删除项。Phase 0 删除项为零。 |

## 本地回归证据

2026-12-04，在仓库根目录使用 Node v24.13.0 执行 `node --test apps/agent/test/story-*.test.mjs`。共 163 项通过、0 失败、0 跳过。覆盖深冻结、角色知识越界、因果环、已签入阶段恢复、多轮审核、有限交付、B 消融与 wholeAnswer 修稿。该命令运行离线测试，未产生新模型质量评分。[阶段测试](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/test/story-task-runtime.test.mjs#L34) · [快照测试](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/test/story-understanding-state.test.mjs#L81) · [管线测试](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/test/story-runtime-pipeline.test.mjs#L38)
