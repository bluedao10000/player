# 从作品知识库到可探索世界：能力与缺口审计

**结论：可以把世界中的热点接回有出处的章节，不能从现有关系直接还原地图。** 以《火影忍者》2002 TV 为例，读接口能证明第 4 集「两枚铃铛」和第 5 集「分享午饭」都标为木叶演习场；后者能回到第三段。它不能证明演习场在学校的哪一侧、两幕之间谁一直在场，或村内道路的长度。应先锁定作品版本与时间范围，再补地点、事件、空间关系和逐条出处；构图留在设计层。实施顺序见[生成流水线](world-generation-pipeline.md)。

## 审计口径

- **源码**：业务基线 `028732f`，从共享客户端 → Gin → 命名 SQL / 发布视图，再逆查 Go 写入和迁移。文中的「未建模」指这些业务路径没有提供相应结构，不是否认原文里提到过它，也不评价此目录的设计原型。
- **运行**：2026-11-29 08:25 UTC 左右，仅读取本机已启动的 Gin 与 PostgreSQL（`BEGIN READ ONLY`）。本机迁移账本 67 条、最大 `067.sql`；[源码注册至 069](../../database/migrations/migrate.go#L37-L53)，不能把 068 的肖像预算或 069 的阅读事件说成本机已运行。没有连接正式站或生产库，没有发起采集、模型、入库或投递。
- **文档**：[产品对发行状态、可读范围与完整度的定义](../产品架构.md#L14-L22)是三个不同分母；[实体注册表评审](../Knowledge-Entity-Registry-Architecture.md#L1-L9)基于 065、是提案；[历史公网核验](../架构实现核验.md#L3-L23)是有日期的运行记录，不是本次在线证明。

## 逐项能力矩阵

评级针对每行写明的能力，不给整部作品打总分。`IMPLEMENTED` 有实际业务读写路径；`PARTIAL` 有可用输入或局部行为，尚不能满足整项；`MISSING` 在本次业务基线没有该结构或交付路径；`NEEDS_VERIFICATION` 已有实现或历史记录，但本次环境不能验证目标运行行为。

| 能力 | 状态 | 已有行为 / 证据 | 缺项或验收边界 |
|---|---|---|---|
| 作品 canonical 身份与外部来源映射 | IMPLEMENTED | [归并](../../apps/api/internal/repository/queries/knowledge/queries.queries#L1-L91)、[治理保护](../../apps/api/internal/repository/queries/knowledge/curation.queries#L24-L36)，本机 39,095 个 active work | 不外推为角色判同。 |
| 作品语言标题 / 别名检索 | IMPLEMENTED | [搜索与标题投影](../../apps/api/internal/repository/queries/catalog/works.queries#L1-L15)，本机木叶作品详情返回 26 条标题 | 不是实体通用别名库。 |
| 当前公开作品修订 | IMPLEMENTED | [作品与来源版本复合键](../../database/migrations/init.sql#L144-L154)，本机三个样板可取 revision | 沿用已有公开 URL，不是世界蓝图发布版本。 |
| 系列 / 媒介 / 续作谱系 | PARTIAL | [关联 URL](../../database/migrations/init.sql#L58-L65)可解析到另一 Work UUID | 缺关系类型、方向语义、适用版本和反证。 |
| 作品内角色身份与原名 | IMPLEMENTED | [版本内唯一键](../../database/migrations/init.sql#L161-L165)及[外部 ID 校验](../../apps/api/internal/service/knowledge/world_enrich.go#L188-L201) | 只在本版解析。 |
| 跨作品 / 跨修订角色身份 | MISSING | [存储键仍含版本](../../database/migrations/init.sql#L158-L165)，[评审提案](../Knowledge-Entity-Registry-Architecture.md#L19-L25)不是迁移 | 无持久身份、别名映射与冲突仲裁链。 |
| 地点身份、别名和层级 | PARTIAL | [基础地名及场景外键](../../database/migrations/init.sql#L179-L184)，两集都返回「木叶演习场」 | 无跨场景稳定地点 ID、父子区域或多语言名称解析。 |
| 地理、建筑、道路与物件 | MISSING | [场景读模型](../../packages/shared/knowledge.ts#L91-L101)只有地点文字和章节引用 | 无方位证据、坐标、可行走路径、建筑和道具实例。 |
| 制作方名称 | IMPLEMENTED | [作品详情](../../apps/api/internal/repository/queries/catalog/works.queries#L14-L21)返回 studios/producers | 只标记制作方，不表示虚构组织。 |
| 故事组织、阵营和现实人物 | MISSING | [组织规则](../../database/migrations/init.sql#L2028-L2033)为 `no_data`，[目录表](../../database/migrations/init.sql#L58-L62)为名称 | 缺组织实体、成员关系及声优/主创 Person 身份与演职边。 |
| 故事线 / 分集 / 段落 / 场景及回跳 | IMPLEMENTED | [基础图外键](../../database/migrations/init.sql#L171-L184)与[扩展读模型](../../database/migrations/init.sql#L597-L619)；三条本机抽查均命中真实 block | 保持旧 slug 与 `passage-*`。 |
| 角色在某章 / 某场出场 | IMPLEMENTED | [复合外键](../../database/migrations/init.sql#L176-L184)、[详情响应](../../packages/shared/knowledge.ts#L121-L153)；午饭一幕返回 3 人 | 共现不能解释社会关系。 |
| 人物关系语义、有效期 | MISSING | [关系完整度规则](../../database/migrations/init.sql#L2022-L2025)为 `no_data` | 缺有类型、方向、证据和生效范围的关系边。 |
| 世界设定与剧情内因果 | PARTIAL | [设定词与剧情验收](../../apps/api/internal/service/knowledge/episode_plan.go#L406-L452)、[段落种类](../../packages/shared/knowledge.ts#L128-L145)可定位有据描述 | 缺可检索规则、类型化因果边与语义冲突校验。 |
| 事件与时间线 | PARTIAL | [验收](../../apps/api/internal/service/knowledge/episode_plan.go#L438-L452)检查本集句号递增 | 缺 Event ID、跨集次序、条件、并发和事件状态；[时间线规则](../../database/migrations/init.sql#L2029-L2033)并未实现。 |
| 时间切片与角色/物件位置 | MISSING | [公开 SceneDetail](../../packages/shared/knowledge.ts#L146-L153)有静态 cast 与回链 | 缺按幕有效的位置、迁移、初态/终态；不得从前集插值。 |
| 来源快照、可定位引用 | IMPLEMENTED | [Go 校验并回填 URL/locator/quote](../../apps/api/internal/service/knowledge/research.go#L58-L142) | 单官方来源与双来源是不同策略，不保证独立佐证。 |
| 空间断言逐条溯源、冲突与撤销 | PARTIAL | [版本证据](../../database/migrations/init.sql#L158-L165)与[来源复核](../../database/migrations/init.sql#L2114-L2133)可复用 | 缺逐条世界断言的来源类别、多个支持/反对证据与失效传播。 |
| 选题、配置、研究、重试与费用准入 | IMPLEMENTED | [分 lane 调度](../../apps/sync/internal/service/scheduler/production.go#L50-L79)、[调用预留](../../database/migrations/init.sql#L1505-L1525)；本机有 ready 和 failed run | 只证明现有制作任务，不代表已能生成可探索世界。 |
| 委托肖像的按请求预算归属 | NEEDS_VERIFICATION | [068 的预算路由](../../database/migrations/068_portrait_budget.sql#L5-L24)已注册；本机最大 067 | 需在已应用 068 的环境查同次调用的 reservation 与结算；本次未运行。 |
| 角色肖像与分集场景图 | IMPLEMENTED | [状态机及肖像发布](../../apps/api/internal/service/knowledge/media.go#L101-L166)、[选图](../../apps/api/internal/service/knowledge/acceptance.go#L334-L375)，本机 256 个 passed 槽 | 只证明栅格候选和选图，不能为衍生建模授予许可。 |
| GLB / 网格 / 材质 / 动画资产的世界交付 | MISSING | [当前媒体发布接口](../../apps/image/openapi.yaml#L56-L74)为图片；[接收器](../../apps/sync/cmd/reader-release/main.go#L153-L224)安装分集定稿 | 缺生产资产闭包、许可审查、移动端 LOD/碰撞/动画验收；原型可加载不等于业务可发布。 |
| 五维验收与连续冻结范围 | IMPLEMENTED | [范围定稿](../../apps/api/internal/service/knowledge/acceptance.go#L406-L446)、[前置集约束](../../database/migrations/init.sql#L597-L605)；本机有 63 个可见范围 | 仅衡量指定维度，不推导空间准确性。 |
| 正式站分集投递当前可用性 | NEEDS_VERIFICATION | [发送与读回](../../apps/sync/cmd/reader-release/send.go#L43-L102)已实现，且有[历史回执](../架构实现核验.md#L19-L23) | 本机投递 0 行；当前正式接收器和公网图未复测。 |
| 世界蓝图装配、验收、发布及回滚 | MISSING | [现有投递准入](../../apps/api/internal/repository/queries/release/send.queries#L7-L17)按 topic/acceptance；新世界发布物是相邻架构提案 | 缺业务运行记录、独立世界 head、依赖闭包与回滚实测。 |
| 制作运行、缺项、回执观测 | IMPLEMENTED | [run/events/evidence](../../apps/api/internal/repository/queries/workbench/reads.queries#L124-L179)、[完整度取值](../../apps/api/internal/repository/queries/knowledge/completeness.queries#L176-L186)；本机 150 条 `no_data` | 指标按工作项分母，不能解释地点或路线是否真实。 |
| 读者增长埋点在目标环境生效 | NEEDS_VERIFICATION | [069 事件表](../../database/migrations/069_growth.sql#L6-L17)已注册 | 本机账本未到 069；未验证生产事件采样和回传。 |
| 世界热点、降级与切片质量观测 | MISSING | [现有读模型](../../packages/shared/knowledge.ts#L106-L153)及[工作台证据类别](../../apps/api/internal/repository/queries/workbench/reads.queries#L161-L179)均以阅读/制作为中心 | 缺世界版本维度的可达率、切片冲突、读回、资源/设备退化和单位交付成本。 |

## 身份与图：什么能当键，什么只是文字

| 对象 | 已实现与证据 | 对空间世界的边界 / 误用后果 |
|---|---|---|
| 作品、发行版本、修订 | `works.id` 为作品 UUID；标题含语言，provider/外部 ID 与来源版本可追。目录检索左连已发世界，没世界的作品也能返回。[目录 DDL](../../database/migrations/init.sql#L30-L65) · [共享 WorkDetail](../../packages/shared/knowledge.ts#L2-L28) · [检索和 provenance](../../apps/api/internal/repository/queries/catalog/works.queries#L1-L23) | `world_releases.version_id` 是资料快照，`work_worlds` 一部作品选一个当前修订；`edition` 是显示文字，不是通用的跨媒介谱系键。[复合外键](../../database/migrations/init.sql#L139-L154)。不要用译名、年份或相同 slug 合并 TV、剧场版、续作。 |
| 判同、别名、关联作品 | AOD/Bangumi 由 [Go 适配器](../../apps/api/internal/service/knowledge/upstream.go#L52-L115)探测；[归并与候选](../../apps/api/internal/repository/queries/knowledge/queries.queries#L1-L91)和[投影](../../apps/api/internal/repository/queries/knowledge/queries.queries#L92-L147)按来源、可靠 ID、冲突情况处理。治理有[加锁和已发布身份保护](../../apps/api/internal/repository/queries/knowledge/curation.queries#L24-L36)。`work_relations` 由关联 URL 左连，`related_work_id` 可空。[关系定义](../../database/migrations/init.sql#L58-L65) | 作品间的 URL 连通不说明「续作」「改编」「同一宇宙」，更不说明两版中有同一人。作品级来源许可也不自动覆盖每个场景、美术或二创用途。 |
| 人物、组织、现实人物 | 基础角色 `(v,slug)`，外部 ID 仅在 `v` 内唯一，原名可存；[DDL](../../database/migrations/init.sql#L158-L170)。Bebop 的日文 alias 是抓取核对条件，命中后存原名和证据，而非多语言角色别名库。[清单](../../apps/api/internal/service/knowledge/worlddata/cowboy-bebop-tv.json#L10-L37) · [核对逻辑](../../apps/api/internal/service/knowledge/world_enrich.go#L185-L201)。扩展角色来自[分集 people 投影](../../database/migrations/init.sql#L597-L619)。 | `work_id + 子项 slug` 是公开身份约定；版本内出场能复用，不是跨作品全局 Character。studio/producer 是作品内名称，不是剧情组织，也没有由这些表关联的声优、制作人、阵营成员或有效期。 |
| 故事线、章节、场景、出场 | 基础图按版本连接故事线 → 有序章节 → block；章节出场有证据，场景 cast 必须属于同章，场景外键指定 block 和地点。[DDL](../../database/migrations/init.sql#L171-L184) · [入图批写](../../apps/api/internal/service/knowledge/world_import.go#L241-L288)。扩展另走 `episode_extensions` + 连续验收视图，不能只扫基础表。[扩展视图](../../database/migrations/init.sql#L597-L619) | 出场不是人与人的师徒/敌对边；篇章次序不是事件发生的绝对时间；同一角色出现在两章不代表中间的位置或移动路径。关系缺类型、方向、适用时间、证据与审核的统一结构。 |
| 地点、层级与布局 | `work_settings(v,name)`；`work_scenes.place` 引用版本内地名。扩展场景也返回 `place` 字符串。[建表](../../database/migrations/init.sql#L179-L184) · [SceneCard](../../packages/shared/knowledge.ts#L91-L101)。木叶样本在[第 4 集](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json#L295-L305)与[第 5 集](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json#L368-L379)分别登记同名地点。 | 可按名找候选，不能按同名认定同一建筑。缺独立地点 ID、译名、父子/相邻/路径、方位、尺度、楼层、建筑/道具实例、导航和坐标证据。`scene` 是一次阅读入口，不是可实例化 3D 场景。 |
| 事件、时间线、世界设定与因果 | 配置指定分集、beat、人物、设定词及原句；验收检查人物与设定词命中、事件句在本集顺序递增。[四维检查](../../apps/api/internal/service/knowledge/episode_plan.go#L406-L452)。研究段落区分 motive/turn/cause，携引用；[类型](../../packages/shared/knowledge.ts#L128-L145)。 | 有剧情描述，缺可寻址 Event、参与者角色、起止状态、因果边、跨集 chronology 与时间切片；没有可执行的条件、分支、角色时态位置、物品状态。天气、镜头、建筑装饰不得从描述升级为原作事实。 |

下图实线表示当前可以从键、发布指针或冻结正文走通的读取路径。虚线标的是缺口，不是隐藏接口；左边的角色和地名不能直接填入右边的时态事实。

```mermaid
flowchart LR
  W[目录作品 UUID] --> V[当前发布版本]
  V --> C[本版角色与分集扩展]
  V --> P[章节及冻结段落]
  P --> S[带回跳锚点的场景]
  S --> N[场景地名]
  S --> A[场景出场人物]
  N -.需消歧与地理证据.-> L[独立地点及空间关系]
  A -.需限定集幕和事件.-> T[时态位置及状态变化]
  L -.拟议.-> B[可探索世界蓝图]
  T -.拟议.-> B
```

## 谁在产出、谁在使用

| 路径 | 源码事实 | 可复用 / 仍欠缺 |
|---|---|---|
| 原创与外部资料 | `loadWorld` 给本地 manifest 记 URI、locator 和摘要；外部样板额外取证。[导入](../../apps/api/internal/service/knowledge/world_import.go#L55-L79)。潮汐邮局本就有手编人物、邮路、稳定 `/story` 和段落，[原件](../../apps/api/internal/service/knowledge/worlddata/tidepost.json#L10-L56)；Bebop 资料核对 subject 253、26 集中前两集，而非通用世界抽取器。[外部取证](../../apps/api/internal/service/knowledge/world_enrich.go#L154-L176) · [解析作品身份](../../apps/api/internal/service/knowledge/world_import.go#L210-L228) | 区分编辑创作、外部佐证、模型推导。把同一摘要挂到 manifest 中多个条目不等于逐个空间断言有原作佐证。 |
| 证据与审核 | `world_evidence` 有 `(v,key,uri,locator,digest)`；研究 run 有快照、句子索引与 claims，Go 从已存原句解析 quote / URL。[DDL](../../database/migrations/init.sql#L158-L165) · [指纹与引文校验](../../apps/api/internal/service/knowledge/research.go#L58-L142)。上游变更有[复核标记](../../database/migrations/init.sql#L2114-L2133)，工作台 evidence 聚合快照变动、缺项、投递和五维回执。[查询](../../apps/api/internal/repository/queries/workbench/reads.queries#L161-L179) | 足以回答「这段解释依据哪句」；未把任意空间/关系断言与多来源、冲突、许可或撤销依赖相连。公开 scene 的 attribution 可空，不宜直接当作世界事实清单。 |
| 生产与质量 | Go 负责选题、研究回执、定稿；Pi 可恢复执行，不写业务 head。[lane 循环](../../apps/sync/internal/service/scheduler/production.go#L50-L79) · [SQLite](../../apps/agent/src/server.ts#L20-L30)。配置式选题通常双来源，显式 `official_only` 允许单官方来源，并非所有集都做了独立交叉验证。[来源策略](../../apps/api/internal/service/knowledge/source_evidence.go#L14-L33)。五维通过才冻结正文和锚点。[定稿](../../apps/api/internal/service/knowledge/acceptance.go#L406-L446) | 五维是在选定集、指定词句、指定图的规则上通过，不是整个世界的事实完备性，更不是 3D 放行。现有预算/重试可借用，空间提取和世界发布需独立门槛。 |
| 图片与资产 | 有参考 SHA、候选槽位、生成/重裁/视觉回执，Go 确认肖像，场景选图按原图与手机裁切校验。[媒体状态机](../../apps/api/internal/service/knowledge/media.go#L101-L166) · [选图](../../apps/api/internal/service/knowledge/acceptance.go#L242-L284)。图片库支持栅格上传、发布、签名与衍生。[资产接口](../../apps/image/openapi.yaml#L56-L74) · [发布与签名](../../apps/image/openapi.yaml#L133-L172) | 可用合规的既有图做参考或降级卡片；不能直接当多视图几何/角色模型。缺世界资产清单、网格/材质/LOD、尺寸、骨骼动画、碰撞体、资源预算、3D 衍生许可与验收。图片库 SQLite 和 Pi SQLite 不是业务图数据库。[归属](../图片库架构.md#L7-L16) |
| 发布与读取 | [Gin](../../apps/api/internal/handler/knowledge/world_api.go#L23-L55) → [catalog SQL](../../apps/api/internal/repository/queries/catalog/worlds.queries#L25-L35) → 发布投影，首页/发现按 slots 合并基础与扩展卡片。[发现查询](../../apps/api/internal/repository/queries/catalog/worlds.queries#L1-L23)。[共享详情](../../packages/shared/knowledge.ts#L106-L153) → [H5 loader](../../apps/web/src/features/worlds/api.ts#L20-L23) → [回跳按钮](../../apps/web/src/features/worlds/pages.tsx#L451-L485)。 | 可保留原 URL、读者存档与段落锚点。接口不返回空间 blueprint、地点详情、时段位置、资产闭包或场景变体；不能以 `WorldCard.revision` 代替新世界发布版本。 |
| 可观测性 | 工作台可查[按 scope 分组的缺项](../../apps/api/internal/repository/queries/workbench/reads.queries#L66-L104)、[运行/事件与证据](../../apps/api/internal/repository/queries/workbench/reads.queries#L124-L179)；生产可看研究 attempt、媒体 round/step、验收缺项和公网投递。调用回执按供应商标识去重；未知不是零成本。[用量口径](../模型用量与计费.md#L84-L91)。 | `people.relationships`、组织、设定类型、时间线事件/关联章节/顺序六项明确 `no_data`；[规则](../../database/migrations/init.sql#L2022-L2033)和[计算](../../apps/api/internal/repository/queries/knowledge/completeness.queries#L176-L186)返回 NULL，不得算成 0% 或 100%。069 有[阅读事件](../../database/migrations/069_growth.sql#L6-L17)，不等于可观测地图热点覆盖、切片矛盾、GPU 降级或世界交付成本。 |

## 本机读回：三个容易误读的分母

| 核验 | 本次观察 | 解释 |
|---|---|---|
| 目录与阅读图 | 39,095 个 active work；`work_relations` 452,794 行，本机都解析到目标 ID。`GET /api/v1/knowledge/discovery`：25 个作品卡，合计 68 章、70 张人物卡；基础 `work_characters` 9 行，`extension_people` 61 行，`work_scenes` 仅 4 行。 | 目录数量不是可探索世界数量；70 是作品内角色卡，不是去重后的全局人物。仅看基础表会漏掉配置分集。 |
| 制作、缺项、开销 | 本机 `episode_plans` 61；研究 ready 70、failed 15；媒体 passed 256、held 1、failed 2；63 个 `scope_heads` 均有 published。完整度 available 275 行、no_data 150 行；`model_calls` 823、去重视图 823。 | 一集可对应多个 policy/尝试，一个范围也可涵盖两集；通过的候选不等于入选图数，823 次回执不是 823 token。 |
| 公布与投递 | 本机 `reader_release_attempts` 0 行；一个制作请求为 `local_ready`。历史文档先记第 10 集本地通过未投递，[制作记录](../知识库构建流程.md#L66-L74)，后记正式回执 `5491`，[发布记录](../架构实现核验.md#L19-L23)。 | 三者是不同环境和时刻，不互相推翻；不据此判断全站最新发布、计费或 GPU 状态。 |

**读者路径抽查**：木叶 `shared-lunch` 返回佐助、小樱、鸣人，`return_to.block_key=episode-3`，章节 `reader_passages` 的对应块含 `passage-shared-lunch`；`two-bells` 与它同地点名，但不共享事件 ID。《星际牛仔》1998 TV 的可读范围 1–10，`ganymede-alisa-bar` 回第 10 集 `episode-2`；原创潮汐邮局 `completed_scope=null`，`ferry-register` 仍能回 `/story/last-ferry#passage-ferry-register` 的 `missing-ticket`。核对的是 Gin 返回的链接和正文，不是浏览器渲染或公网可达性。

复查本地现状不需要运行生产任务。以下是本次口径，可对已有读库执行；当前环境不同，数量应允许变化。

```sql
BEGIN READ ONLY;
SELECT max(version), count(*) FROM knowledge_migrations;
SELECT count(*) FROM works WHERE active;
SELECT count(*), count(related_work_id) FROM work_relations;
SELECT stage, count(*) FROM research_runs GROUP BY stage;
SELECT stage, count(*) FROM media_candidates GROUP BY stage;
SELECT data_state, count(*) FROM knowledge_completeness_results GROUP BY data_state;
SELECT count(*), count(published) FROM scope_heads;
SELECT count(*), count(target_id) FROM reader_release_attempts;
COMMIT;
```

## 建设顺序与停止条件

1. **先复用、不搬库**：以现有作品 UUID、世界 slug、冻结章段和图像摘要作为只读依赖。木叶两幕是最小回归对；两次场景回跳和旧角色页必须保持不变。
2. **再补事实**：给地点、事件、局部实体与逐条断言分配版本内稳定 ID，附来源定位、可信类别与适用集/幕。人物位置必须有同幕证据；只知道「在木叶」就不下推到演习场。冲突待审，不用同名或视觉相似做自动归并。
3. **最后做空间与发布**：布局和镜头属于原创设计；路网没证据就标示意，资产没有衍生许可就用原创几何。缺事实退回资料层，缺美术降级二维，缺权利禁止发布。每个候选世界应可解释哪一版输入、哪笔成本、哪条断言或哪份素材阻止放行；没有独立 head 和旧版回退演练前，不改读者默认入口。
