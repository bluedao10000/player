# Folio World Engine · Codex 实施计划

基线 `d3f943018d2001fc4c461f5cd25ed9797ea39825`。下面的文件名用仓库根目录相对路径。「修改」指已有生产入口，「新增」指拟建文件。每个阶段门单独签收。Codex 首批只实施 P1.1，提交隔离库证据供评审，通过后才开始 P1.2。后续阶段分别排队。以下阶段是开发提案，本轮产物在 `docs/world-engine/`。正式迁移、公开开关和上线各由其实施任务验收。

实施协议：[P1 SQL](p1-ddl.sql) · [数据库和 HTTP](p1-storage-api.md) · [生产、运行时和测试](p0.5-engineering-spec.md) · [Blueprint 与模板试验](archetypes-and-compatibility.md) · [六个读者界面](p0.5-experience-spec.md)。业务事实写 PostgreSQL。Pi 持久化执行状态。发布头只引用已经验收并可读取的包。[验收追溯矩阵](acceptance-matrix.md) 记录各阶段的检查。P1、P2B 的数据库集成测试使用隔离 PostgreSQL 和受控假模型，保持现有作品行、版本、作者与章节锚点可读。

## P1 · 最小 World Knowledge Graph

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P1.1 · 基线 | 先用隔离 PostgreSQL 17，将 [DDL 草案](p1-ddl.sql)直接用于临时 schema，按[约束测试](p1-storage-api.md)验证五表。提交版本、测试日志与约束评审结果。通过后再新增 `database/migrations/070_world_graph.sql`、`070_world_graph.go` 并登记 `migrate.go`，实际编号重查空号。新增 `apps/api/internal/repository/worldgraph/repository.go` 和 `apps/api/internal/repository/queries/worldgraph/graph.queries`。 | 五表和内部仓储，先单独测试草案，再核对注册后的全新安装与升级。 | 检查事务提交时延迟触发、重复和跨版引用、封存后变更、证据缺口、并发及回滚。旧 Reader 结果保持一致。失败退回草案评审，已登记迁移按禁用写入口处理。 |
| P1.2 · P1.1 | 把已有章节、段落、场景映射到冻结的来源清单，最先支持 `occurs_at`、`participates_in`。修改 `apps/api/internal/handler/knowledge/curation.go` 的内部组注册。新增 `apps/api/internal/handler/knowledge/world_graph.go`、`world_graph_test.go`、`apps/api/internal/service/worldgraph/source.go` 和 `packages/shared/world-graph.ts`。 | 迁移无。新增管理 `GET …/source`、`POST …/versions`、`GET …/versions/:graphVersion`，路由及字段按存储规格。 | 发布版和独立分集一起读取。固定样本可重建第 4、5 集断言，证据 SHA 每字节一致。过期来源返回冲突，交叉作品和无权调用失败。撤下内部路由，冻结图版本留档，旧站继续读。 |

**阶段门**：用隔离库建一个试点图版本，查出同址两幕及参与者，逐条读回证据。不以集级 cast 推导某幕到场。P1 的提交系列没有公开路由、模型调用、位置或发布头。

## P2A · Blueprint 与确定性装配

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P2A.1 · P1；夹具可先准备 | 先锁定坐标、资源引用、全部时间快照、摘要与失败语义。修改 `packages/shared/package.json` 的公开导出。新增 `packages/shared/world-blueprint.ts`、`packages/shared/world-blueprint.schema.json`、`apps/api/internal/service/worldblueprint/{assemble,validate}.go`，并以研究目录的村落、宫廷数据做跨语言 fixture。 | 无迁移，无 API。以已批准的图版本及人工编制的 Archetype、Style Profile、Asset Kit 和摆放规则为输入。输出 resolved Blueprint、读者来源及资产清单、语义和装配报告。 | Go 和 TS 使用同一合法/不合法基准。种子、配置、资源及排序一致时，多次重复及打乱规则登记顺序都应得到相同规范产物。宫廷庭院至室内及两状态可用独立解释器读回。同一村落图用两份风格编译，至少改变主要建筑几何、环境参数与取景配置，故事语义逐项一致。回退入口至旧兼容解码，已验包按其编译版本读取。 |

**阶段门** 放行以离线 Go 装配命令、跨语言黄金样本、宫廷导航和村落风格对照为凭。输入全部锁定，重复构建的规范摘要一致。交付在本地或 CI 跑完，依赖仅为已批准图与人工输入。[协议与风格层](world-style-profile.md)

## P2B · AI 生产 Harness 与独立发布

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P2B.1 · P2A | 让 Go 运行一次候选生产，Pi 做设计、取证候选和资产计划。修改 `apps/sync/cmd/sync/main.go`、`apps/agent/src/server.ts` 的注册。新增 `apps/sync/internal/service/worldproduction/{service,steps,budget}.go` 与 `apps/agent/src/world-production.ts`，走现有 Durable 接口和模型回执。 | 修改 `database/migrations/migrate.go`，新增 `database/migrations/071_world_production.sql`、`071_world_production.go`（编号按落地时重查），登记运行和步骤回执的持久化。仅内部 Pi 任务及 Go 调度。 | 固定假模型分别打断开始、回执前、资产完成前和验收前。恢复不重复收费、不自动追加预算，无法确定供应商结果时停待处理。关世界调度并保留回执。 |
| P2B.2 · P2B.1 | 存不可变 Blueprint、确认对象闭包、读取和切换 head。修改 `database/migrations/migrate.go` 与 `apps/api/internal/handler/knowledge/api.go`。新增 `apps/api/internal/repository/worldblueprint/{release,head}.go`、其命名 SQL、`apps/api/internal/handler/knowledge/world_blueprint.go` 和隔离库测试。 | 新增 `database/migrations/072_world_blueprint.sql`、`072_world_blueprint.go`（编号按落地时重查），创建 `world_blueprint_releases`、`world_blueprint_heads`、`world_blueprint_head_ops`。按存储规格接有摘要的包/资产读取、head 读和管理 CAS。默认关闭读者入口。 | 旧 head 竞争只有一个成功；未验资产、孤立引用、未授权提交、跨作品 SHA 全失败；回滚后可用旧 head 读齐旧资产，读者锚点保持。关闭入口或 CAS 回上一次可读包。 |

**阶段门** 用假模型完成恢复、预算、审核、验收、独立切头和撤回。启用 AI 制作前，授权下采集固定样本，达到质量门并提交成本记录；人工候选可先跑同一放行线。Go 管理端负责最终发布决定。[模型与资产指标](acceptance-matrix.md#p2b-模型质量与资产经济性)

## P3.1 · HTML、SEO 与 2D 阅读

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P3.1 · P2A；隔离发布端接通时复验 P2B | 实现文字、目录、来源、2D 和 SSR。新增 `apps/web/src/features/world-engine/data.server.ts`、`state.ts`、`reader.tsx`、`fallback.tsx`、`apps/web/src/routes/work.$work.explore.tsx`。让 TanStack 工具生成路由树。在 `apps/web/src/reader-api.ts` 的 Reader HTML 派发和 `apps/web/src/features/seo/landing.server.ts` 接入探索页，覆盖网关 GET/HEAD 与 SSI 路径。 | 迁移无，先用固定包实现，签收时用隔离环境的 P2B 公开读接口和实际构建。 | 直达 URL 的响应 HTML 可直接阅读，canonical、robots、sitemap、状态码和原章锚点对拍。辅助键盘、回退、剧透与无 JS 用例在隔离网关走通。关闭探索路由，原图文继续服务。 |

**阶段门** 独立签收部署形态下的 HTTP 响应、无 JS 回章和旧 URL 的回归记录。P3.2 从该验收通过后启动。[HTML 验收](p0.5-engineering-spec.md#p31-html-与-seo-放行)

## P3.2 · 可选 Three.js Runtime

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P3.2 · P3.1 | 在用户进入后加载 Three 场景。新增 `apps/web/src/features/world-engine/runtime/{scene,camera,assets,interaction}.ts` 和 `view.tsx`，修改该目录新增的 `reader.tsx` 接入。通用 Runtime 只接包内已解析数据。 | 无迁移，无 API 增项。 | 桌面与手机浏览器覆盖 drag/pinch、镜头路径、故事回退、启动失败与资源中断、卸载和回收。iOS Safari 真机跑设备预算；Folio WKWebView 单独核验 App 路径。禁用 3D 开关回 P3.1。 |

**阶段门**：在同一读者路径中互换 3D 和文字，章节回跳一致。使用相同会话在前一幕后恢复，不重读模型或切换书目来源。

## P4 · Naruto Pilot 集成

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P4.1 · P1、P2A、P2B、P3.1 | 用既有同版已发布内容生成首个包、核对资产许可与定稿清单。新增 `worlddata/world-engine/naruto-tv-2002/` 的输入清单与审批记录、`apps/sync/cmd/world-release/main.go`；走已有 `apps/sync/cmd/reader-release` 的运维习惯作为参考。 | 无新迁移与 API，消费 P1、P2A 与 P2B。 | 隔离环境从真实形状的前五集来源建第 4/5 集场景，素材 SHA、因果和证据读回一致。撤销候选或切回旧 head。 |
| P4.2 · P4.1；开启 3D 另需 P3.2 | 在作品页增加有包才可见的入口。修改 `apps/web/src/features/worlds/pages.tsx` 和 `apps/web/src/features/seo/world.ts`，按需改 `apps/ios/Folio/WebReader.swift` 的同源导航限制，新增对应验收用例。 | 无新迁移与 API。旗标默认关闭，允许试点包通过后激活。 | 首屏、社交卡片、原索引 URL 和应用内章节跳转回归；同源容器进出、恢复、无 GPU 和最小手机面板实测。关入口或让 head 退回，原阅读不依赖 World Engine。 |

## P5 · 第二作品验证

| 任务和依赖 | 目标和文件 | 迁移与 API | 测试、验收和回滚 |
|---|---|---|---|
| P5.1 · P4，可提前用 P2A 宫廷样本验证 | 选权利已核的宫廷/药房型作品，取能够覆盖室外到室内且经过其自身发行版定稿核验的范围。新增 `worlddata/world-engine/<edition>/` 的图输入、包、镜头、资源清单和验收记录。共用门、路径和陈设。记录首次建包与返工的模型回执。 | 预期无迁移，无 API 增项。发现契约缺口另开小提交说明旧阅读器兼容。 | 核验室外到室内，角色与道具在同地不同时间的变化，双方释义与来源完全隔离。关闭第二作品自己的 head，不动木叶。 |
| P5.2 · P5.1 | 新增 `docs/world-engine/second-world-verification.md`，记录采用的输入、构建命令、运行产物、实际成本、复用对象和新增代码。 | 无迁移，无 API。 | 同一 Runtime 和生产入口通两部，任何 `if workSlug`/私有轨道或重新实现资产读写都记为未通过。固定样本、运行包与六项经济指标均可复验。撤回仅对应作品的旗标，保留已验结果。 |

## 合并约定

把源码入口和预期新增路径附在每阶段的提交说明。先跑模块内测试，再跑 `npm run check`。有数据库变更的提交另跑隔离升级、冲突和恢复测试。有可见变化的提交沿浏览器真实阅读路径和具体设备测试，测量条件和结论写入验收记录。回滚以入口旗标、停止 worker 和 CAS 旧发布头为主。发布版事实、审计和已写对象随独立保留期处置。
