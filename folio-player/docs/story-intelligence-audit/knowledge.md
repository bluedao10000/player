# 读者入口、知识检索和数据所有权

审计基线为 `96ea227`。下面的调用链来自当前源码，数据库行为用临时 PostgreSQL 17.12 实例复核。文中路径以仓库根为起点，行号以该提交为准。

## 一轮真实请求的边界

| 谁执行 | 输入、动作与可见结果 | 可复查代码 |
|---|---|---|
| H5 / iOS | Web 在 `submit` 中生成 client UUID，携带 chapter、scene、session 提问，存在 running turn 时每 1.5 秒重新读取。iOS 从作品、角色、章节进入 Exploration，提交和读取使用同一 reader API。 | [H5 的请求与轮询](../../apps/web/src/features/worlds/exploration.tsx#L152)、[iOS 页面入口](../../apps/ios/Folio/Reading.swift#L7)、[iOS 提交](../../apps/ios/Folio/Exploration.swift#L395) |
| Gin 身份与接单 | `/api/v1/reader/exploration/:work` 绑定 reader。事务锁住 session，比对已提交 client ID 的原问题和位置，解析当前发布版本与阅读锚点，写入 turn。重复提交可复用原请求，冲突返回 409。 | [身份中间件](../../apps/api/internal/handler/reader/auth.go#L30)、[路由](../../apps/api/internal/handler/reader/exploration.go#L51)、[提交事务](../../apps/api/internal/handler/reader/exploration.go#L205) |
| PostgreSQL 与 Go worker | `respondExploreState` 尝试领取 run，返回 turn 列表；另有每 5 秒的恢复扫描，可在读者离开后继续。领取时设置 160 秒租约并递增 attempt，完成时按 run、running 和 attempt 比较更新。可重试故障最多尝试四次。 | [读取与派发](../../apps/api/internal/handler/reader/exploration.go#L174)、[后台启动](../../apps/api/cmd/api/main.go#L55)、[租约、历史与 Finish SQL](../../apps/api/internal/repository/queries/reader/exploration.queries#L80)、[执行与回收](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_agent.go#L125) |
| Agent 工具回调 | Go 发给内部 Agent 的 job 包含 turn、问题、阅读位置、历史、限定到该 run 的工具令牌。TS 工具只向 Gin 回调。Gin 从 running turn 重取版本、锚点、原问题与发布快照，自行授权查询，把每次证据卡记录到 exploration_calls。 | [构造 job 与调用](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_agent.go#L243)、[TS 工具传输](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L175)、[HMAC 与读取边界](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_agent.go#L52) |
| Gin 验收与读者返回 | 校验大小、answerStatus、finalReviewed 等字段。full / limited 要求已审且有引用，gap 要求无引用与 artifact。每个引用必须出现在该 run 的记录中；按分支再做角色、artifact、gap 检查。写入 answer、artifact、cards、answer_status 后，客户端通过会话查询得到结果。旧响应允许缺省 answerStatus。 | [回复验证与卡片回查](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_agent.go#L271)、[最终更新](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_agent.go#L208)、[status 兼容约束](../../database/migrations/076_exploration_answer_status.sql) |

`publishedStoryTransport.send` 还有一套根据预置话题读取已发布章节或角色的逻辑。检索 Web 源码，仅见该对象的导出定义。实际作品页通过 ExplorationPanel 将 submit 交给 WorkChat，故本审计把后者作为读者 Agent 路径。iOS 私人试玩将一个选择下标按作品 slug 写入 AppStorage；这与服务器会话中的剧情分支有不同的持久化语义。[旧 transport](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/web/src/features/worlds/work-chat-transport.ts#L95) · [当前接线](../../apps/web/src/features/worlds/exploration.tsx#L387) · [iOS 试玩](../../apps/ios/Folio/Reading.swift#L243)

## 数据所有权与写入入口

| 权威数据 | 当前所有者与不变量 | 对重构的约束 |
|---|---|---|
| 作品身份、来源、版本以及角色、章节、场景、设定 | PostgreSQL。source_versions / records 与 works 管理作品身份和源记录。world_releases、work_worlds、world_evidence 及版本化子表承载发布。导入代码读取 manifest、记录摘要，发布 SQL 更新 work_worlds 当前指针。 | 复用版本和原证据 ID。公开作品资料路由直接调用 catalog；应继续独立于 Agent。 [基础 schema](../../database/migrations/init.sql#L30) · [版本及证据](../../database/migrations/init.sql#L144) · [导入](../../../folio-knowledge/apps/api/internal/service/knowledge/world_import.go#L57) · [发布指针](../../apps/api/internal/repository/queries/knowledge/world_import.queries#L28) · [公开读取](../../apps/api/internal/handler/knowledge/world_api.go#L10) |
| 原作断言与经过审核的解读 | 同一 PostgreSQL 内的 story_assertions 按 version、stable_key、revision 保存 provenance、confidence、时间、supersedes、审核与发布人。story_citations 保存 evidence、reveal、awareness 和 digest。story_assertion_links 按版本绑定 source / target revision 与支持引用。fact / interpretation 都可经审核发布且保留标签；hypothesis / reader_theory / generated_content 不能进入发布路径。 | 保留提案、独立复核与发布流程。提案时校验作品版本、角色和每条来源；审核与发布再次检查。公开解读仍需携带类型，禁止将“已发布”等同于“原作事实”。 [075](../../database/migrations/075_story_assertions.sql#L7) · [提案与状态迁移](../../apps/api/internal/service/story/pipeline.go#L41) · [验证证据](../../apps/api/internal/service/story/sources.go#L60) · [运营 CLI](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/sync/cmd/knowledge/story.go#L57) |
| 读者 turn、回答、引用、原始交互 | PostgreSQL 070–073、075、076。071 回填旧会话，主键 reader/work/session；每 session 最多一个 running turn。072 新增 reading_anchor，073 保存 artifact / 搜索状态，075 给新增 turn 固定断言可见性。跨实例共享的用户问答以 Gin 写入的 turn 为准。 | 保留现有会话和 raw log。历史查询仅取同读者、作品、会话、版本、章、场景、锚点的最近六条 completed；它支持局部续聊，跨章长期记忆仍需独立契约。 [迁移注册](../../database/migrations/migrate.go#L77) · [会话迁移](../../database/migrations/071_exploration_sessions.sql) · [历史查询](../../apps/api/internal/repository/queries/reader/exploration.queries#L87) |
| Agent 执行态 | Pi Durable 使用 SQLite 存储；Go 决定读者业务状态与发布可见性。运营 workbench_run_events 绑定 workbench_runs，与 reader scope 不同。 | SQLite 继续服务执行恢复。长期跨实例剧情状态优先延伸 PostgreSQL 的 reader/work/version/session 归属。 [Pi 存储](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L22) · [工作台实体](../../database/migrations/066_workbench.sql#L7) |

## 检索能力及失效边界

1. **元数据与候选集**。每个查找在只读 repeatable-read 事务内，根据 published_worlds 获取当前版，拒绝固定版本与当前版不符的请求。普通检索从已发布人物、场景、原文或验收稿构造证据卡。SQL 分别计算场景、段落和阅读锚点的截断位置，并将验收稿与研究 claims、文档 URL 和 locator 对齐。[范围与段落 SQL](../../apps/api/internal/repository/queries/exploration/knowledge.queries#L1) · [查询分派](../../apps/api/internal/service/exploration/knowledge.go#L91)
2. **词项与图**。名称/别名匹配权重 3，正文 1，结果去重，最多 12 张。专用工具通过 domain / predicate 选候选断言，再按名字、内容、可见目标端点得分。因果、伏笔、回收等 directed links 绑定具体修订和证据。在可见性校验中，端点也必须满足时域、角色和来源限制。get_context 在有查询词时并入当前章关联的图证据。[词项与排序](../../apps/api/internal/service/exploration/knowledge.go#L172) · [工具映射](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/service/exploration/story.go#L18) · [图扩展与排序](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/service/exploration/story.go#L350)
3. **剧透与认知边界**。检索检查 reader 的 reveal、角色 awareness、人物已知时间、故事时间区间，以及每个引用的 digest。若指定人物视角，通用 passage 工具禁止回退到读者全知信息。部分角色知识评估可返回 reader_assessment，卡上显式标注。[断言到卡的转换](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/service/exploration/story.go#L78) · [指定认知时间](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/service/exploration/story_time.go#L46) · [普通工具视角限制](../../apps/api/internal/service/exploration/knowledge.go#L121)
4. **快照的覆盖面**。075 给新增 turn 写入 pg_current_snapshot，查询通过 pg_visible_in_snapshot 选择该时刻可见的已发布断言头。旧 turn 的 NULL 经 Scope 映射到保守值 `1:1:`。普通资料每次回调单独打开只读事务，校验当前发布版；更换作品版本后调用会拒绝。跨阶段冻结全部 evidence、历史、理解、规划的任务快照无法用这个 pg_snapshot 代替。[迁移](../../database/migrations/075_story_assertions.sql#L1) · [头修订选择](../../apps/api/internal/repository/queries/story/assertions.queries#L58) · [Scope](../../apps/api/internal/repository/queries/reader/exploration.queries#L92)
5. **外部资料**。`search_web` 经原问题分类授权，仅允许公开研究问题；启动检索前必须有已完成的库内查找。同 run/query 记录成功、失败或进行中，支持重取。外部卡不会自动发布为原作断言。[Web 回调](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_web.go#L18) · [取证与重放条件](../../apps/api/internal/repository/queries/reader/exploration.queries#L120)
6. **Worldbook 的空缺**。现有代码已经按问题和域读取，但 story.Published 先返回该域可见 head 的 payload，再在 Go 中排序；没有可检索的向量列、向量索引或向量召回步骤。中文 queryTerms 依空白和标点切分，连续短语的匹配取决于上下游实际给出的查询。未来可沿版本化断言建立可重建的派生索引，候选仍由现有 scope、digest 和视角检查裁剪。[数据库检索](../../apps/api/internal/repository/queries/story/assertions.queries#L58) · [查询词](../../apps/api/internal/service/exploration/knowledge.go#L172)

## 保留、重构和删除决策

| 对象 | 决策与理由 |
|---|---|
| 作品、角色、世界规则、人物心理与关系资料 | 保留发布视图和 075；稳定且经过复核的心理、认知、关系解读可由有类型的断言表达。角色卡复用证据引用，聚合模型推导时保留版本、类型与来源。暂缓新建 character_psychology、character_perspectives、relationship_states 作为共享事实表。 |
| understanding_snapshots | 现有 pg_snapshot 和查询得到的证据卡可作为上游引用。完整冻结理解对象若需要跨运行重用，应明确 schema 版本、release、evidence revision、范围和内容摘要，再决定是否落表。 |
| story_session_events、story_state_snapshots | 070–076 没有分支父节点、分叉位置、事件序列、reducer 版本或可回放的角色/关系/世界状态变化。可沿现有 reader/work/session 增加私有分支及事件所有权，按 turn + branch 去重，显式传递 release；快照应可由某个事件序号重建。 |
| story_memory_records | 当前只有局部问答历史、调用证据及 Pi 执行态。用户偏好、创作约定、人物私有认知与原创剧情记忆需要不同读写作用域、证据锚点和修订策略。优先防止跨用户/版本/分支泄露，再引入联想、遗忘与合并。 |
| 工具接口与删除 | 内部已有 resolve_entity、get_character_profile、get_story_timeline 等实际读取，可由未来 MCP 门面复用。读者访问鉴权和 scope 应留在 Go。Phase 0 删除清单为空；重复的导读 transport 先查外部消费与专项测试，再决定是否归档。所有已发布知识 API、迁移和评测输入均应保留。 |

## 本次验证

使用新建的 PostgreSQL 17.12 临时集群和 Unix socket，Go 1.25.6。测试辅助函数为每项测试创建独立 schema，运行现有迁移后清理。三个 Go 包中入选的九个顶层用例通过，覆盖提案并发幂等、已发布端点与引用、排序与边界、知识 Golden、回合生命周期、会话隔离、Web 回执与权限。浏览器用例初次因开关跳过，随后单独启用 Playwright Chromium，运行 `TestExplorationBrowserRestoresChapter` 通过（包用时 7.373 秒）。因此合计十个顶层用例通过。该浏览器用例使用真实 H5、Gin、PostgreSQL 和本地 Agent HTTP 替身。这里的 Golden 是 Gin 的知识与生命周期 fixture，不能换算成模型叙事联合通过率。[测试库隔离](../../apps/api/internal/testsupport/database.go#L18) · [断言测试](../../apps/api/internal/service/story/pipeline_test.go#L17) · [剧透边界测试](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/service/exploration/story_test.go#L21) · [浏览器测试](../../apps/api/internal/handler/reader/exploration_browser_test.go#L22)

在 `apps/api` 下将 `KNOWLEDGE_TEST_DATABASE_URL` 指向专用测试库后，复查命令如下。

```sh
go test -p 1 -count=1 ./internal/service/story ./internal/service/exploration ./internal/handler/reader -run 'TestAssertionPublication|TestReaderStoryBoundaries|TestPublishedKnowledgeScope|TestSelectCards|TestExploration|TestSearchSnapshotAndAnswerCard|TestPublicResearchScope'
FOLIO_RUN_BROWSER_TESTS=1 go test -count=1 ./internal/handler/reader -run '^TestExplorationBrowserRestoresChapter$'
```
