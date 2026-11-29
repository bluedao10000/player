# P1 最小世界知识图谱：存储与 HTTP 契约

**P0.5.1 设计修订，审阅基线 `d3f9430`。** P1 将同一发行版已公开的章、段、场冻结为输入，保存有出处的关系，给运营提供按集切片。试点要能回答「第 4 集两枚铃铛在哪一幕？第 5 集分饭时谁给、谁收？点哪里回原段？」。`sealed` 表示运营确认后封存。读者发布授权属于拟议的 P2B。

**PostgreSQL 基线为 17。** 根 [Compose](../../compose.yaml#L1-L6) include [共享服务](../../deploy/compose.services.yml#L1-L12)，部署 [Compose](../../deploy/docker-compose.yml#L1-L6) 的 `postgres` extends 同一个定义，声明镜像均为 `postgres:17-alpine`。CI 也声明同一镜像。该声明与 [P1 DDL](p1-ddl.sql#L1-L3) 的目标一致，DDL 使用 `UNIQUE NULLS NOT DISTINCT`、`gen_random_uuid()` 和延迟约束触发器。镜像标签是仓库基线，当前设施实际运行的 major、patch、镜像摘要和扩展状态须另行验证。[CI 声明](../../.github/workflows/check.yml#L12)

## 1. 复用现有读模型，不改旧键

| 绑定 | 基线事实与 P1 读法 |
| --- | --- |
| 作品与发行版 | [迁移 006/058](../../database/migrations/init.sql#L144) 中 `work_worlds.work_id` 主键、`slug` 唯一、`(work_id,version_id)` 外键指 `world_releases(work_id,version_id)`；`version_id` 又是 `knowledge_source_versions.id`。从实际活跃 [published_worlds](../../database/migrations/init.sql#L1545) 按 slug 查，记录 `work_id`、slug、`version_id`、`revision`。`edition` 是显示词，不是独立 edition UUID。试点固定 `50b18142-62a8-48e9-a12e-c1ce5dc492d7` / `naruto-tv-2002` / `konoha-bell-trial`，并核对 `works.type='TV'`、`season_year=2002`、`work_sources` 的 `bangumi:3425` 唯一对应此 Work（按 `DISTINCT work_id`，不按 URL 数）；冲突即停，不按同名合并。 |
| 章、场和集号 | [目录查询](../../apps/api/internal/repository/queries/catalog/worlds.queries#L25) 的 `Chapter` / `Scene` 对应 `editor_public_page(editor_raw_chapter/scene(...),work)`。枚举时合并 `published_chapters` / `published_scenes` 与 `published_extensions`，基本表键是 `(v,slug)`，扩展需匹配 `v=published_worlds.version_id`、`world_slug=edition_slug=:work`，章节确为 `readable`。扩展的 `published_extensions.id` 是 `scope_acceptances.id`，不是章节 ID；该视图已按已发布验收、选图未撤下及连续覆盖过滤，不能用 `scope_heads.latest`、`episode_plans` 或通过的候选替代。P1 只接受每集一个可唯一解析的章，扩展记录须 `first_episode=last_episode`；同章可有多个可回跳场景。同章/场、同集冲突或空洞不猜来源。 |
| 角色与地名 | 人物必须是同一 v 下 `published_characters` / `extension_people` 已公开的角色，并在绑定章的 `chapter_appearances` 或该扩展的 `people` 中出现；去重后按 slug 解，不信显示名。这个名册仅用于实体映射，**不是同幕参与证据**。基础 `work_settings` 是 `(v,name)`；扩展的 `place` 是场景上的文字。以已公开的 `scene.place` 加明确编辑绑定分配地点 ID，不做全库同名归并。 |
| 原段及回跳 | 从公开 `Chapter` 的有效 `reader_passages` 取 `key/text/anchors`（含适用 [editor_heads 补丁](../../database/migrations/init.sql#L928)）；非 null 的空数组是权威，不降级。仅基础章在 `reader_passages` 为 null 且无 `research` 时可取 `blocks`；不从研究稿拼读者段落。段证据存真实 `block_key` 和完整 `text` 的 UTF-8 SHA-256，`quote` 必须是原文子串。指定 anchor 必须确在该块 `anchors` 内；若场景还声明 `return_to`，相关场证据的回跳必须和章页的块/锚交叉校验。无锚只返 `chapter.href`，不把 `episode-3` 当 HTML ID，不编 `passage-*`。见 [共享契约](../../packages/shared/knowledge.ts#L91)、[H5 选段](../../apps/web/src/features/reader/chapter-reading.ts)、[回跳页面](../../apps/web/src/features/worlds/pages.tsx#L485)。 |

公开场景 `scene.slug`、`chapter_slug`、`place` 和 `return_to` 由实际投影读取；不能拿 [试点选题 JSON](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json) 当已发布读者库。试点[本机历史核验](naruto-pilot-spec.md#身份与发布范围)中的 `v=10`、`revision=1`、验收 `89…93` 都是当地记录，不硬编码，不跨库按整数 JOIN；实现必须在目标库重新解析。`work_id` 是目录 UUID；P1 `graph_version` 是一次封存的 UUID，与来源 `version_id` 和 P2 蓝图 `metadata.revision` 均不同。

## 2. 五张表与封存

[完整 P1 SQL 草案](p1-ddl.sql)当前仅作规范。`P1-PRE-REGISTER` 是 [P1.1 注册前关卡](implementation-plan.md#p1--最小-world-knowledge-graph)。获准实施后，先在隔离 PostgreSQL 17 的临时 schema 安装既有基线，再单独测试未注册的草案，执行 §5 的 `DB-*`、事务和并发用例，记录实际服务版本、SQLSTATE、事务结果和旧 Reader 对照。通过且经评审后，才将新编号的独立迁移加入 [GORM 注册表](../../database/migrations/migrate.go#L37)，另测空库安装和旧库升级。查询按工程规范置于命名 `.queries` 资源，沿用既有 `work_worlds`、`scope_heads`、`editor_heads` 和发布投影。

| 表 | 键、约束和读用途 |
| --- | --- |
| `wg_versions` | `graph_version` UUID PK；`(work_id,source_version_id)` 复合 FK 锁定同一 Work 的历史来源。`(edition_slug,world_key,idempotency_key)` UNIQUE，服务端另比请求摘要。`through_episode`、`source_manifest`、来源及图摘要、封存人/时间在同一行。读图由 UUID PK 取，另校验路由作用域。 |
| `wg_entities` | `(graph_version,entity_id)` PK；`character:<公开角色 slug>`、`place:<编辑局部键>`、`event:<编辑局部键>`，局部语义身份为 `(work_id,world_key,entity_id)`，每版只存自己完整快照。`first_episode` 是最早展示这条实体的本版集号。事件定在单集、单段；不使用精确剧情时间。新版由编辑复用未换义的键，不得把已使用地点/事件键指向另一实体；P1 没有跨版本自动判同、全局 Registry 或实体身份迁移。 |
| `wg_facts` | `(graph_version,fact_id)` PK，两个同版实体复合 FK；`occurs_at: event→place`（`role=null`，必有 `place_match`）、`participates_in: character→event`（`participant/giver/recipient`，`place_match=null`）。逻辑重复边 `UNIQUE NULLS NOT DISTINCT`；按版/集索引服务切片，按版/目标/谓词索引服务事件参与者反查。`episode` 是该事件的**叙述集号**，不是现实首播日/故事时间；不据同章、坐标或前集推断一直在场。 |
| `wg_evidence` | `(graph_version,evidence_id)` PK；`reader_passage` 和 `published_scene` 两种互斥字段组。阅读证据指向同源清单中的实际章段或场景。这里不是对 `published_extensions` 视图或可编辑公开正文做假 FK；原始来源复合 FK 在版本根上，Go 校验每个跨投影绑定并持久化清单。 |
| `wg_citations` | `(graph_version,fact_id,evidence_id)` PK，加两个同版复合 FK；证据反查索引 `(graph_version,evidence_id,fact_id)`。允许多条证据支持同一事实，一个原段也可支持多条事实；P1 只有支持关系，不建反证链。 |

**事实类别与审核事务。** P1 仅收有本版公开段/场支持并由运营逐条接受的 `DERIVED`。最终确认者以本人运营凭据提交 `P1-SEAL`。Go 从认证上下文写 `sealed_by`、用数据库时钟写 `sealed_at`，事实 `(graph_version,fact_id)`、证据 `(graph_version,evidence_id)` 和支持引用在同一事务落库。审计用 `(graph_version,fact_id,graph_sha256)` 定位接受的断言与内容，沿 `wg_citations` 查本版证据，以根行定位接受人和时间。这里选择**一批一个最终审核人和时点**，作者、候选审核历程及逐条决定身份留在图外。请求失败整笔回滚；同键成功重放保留首个审核人、时点和图版。`acceptance_id` 是旧读模型出处，`evidence_id` 是图版内引用键，两者均不承担审核身份。无边表示「没有已核实记录」。

### 冲突审计

把审阅记录作为内部制作输入归档。每条决定使用独立的不可变 JSON 和 SHA-256 存档，保留 `conflict_id`、本次决定 ID、前次决定引用、审核人、时点和所审来源摘要。封存后在同一内部审阅归档附 `graph_version` 和 `graph_sha256`，以图版反查被排除的命题。归档失败时这次试点审核未完成。记录不进入公开包或五表读接口。

发现互斥说法时，先在运营审阅记录并列原话、定位、适用发行版/集、各自语义和处置。最小记录含 `conflict_id`、`work_id/edition_slug/world_key`、`episode`、待审命题、出处及定位、`status`、理由、审阅记录引用。之后人工追记时须保存审阅人、时间、所审出处摘要和前次决定引用。P1 使用图外审阅记录追踪 `withheld` / 后续澄清，五表事务只承诺接受的事实和证据闭包。独立复核者、争议证据与正反立场、逐条追加决定及其同库原子性，留给后续 `wg_review` / `wg_citation.stance` 评审。图外记录不得成为自动封存或公开的凭据。

| 字段 | 已审阅的试点冲突 |
| --- | --- |
| `conflict_id` / 范围 | `naruto-tv-2002-e04-passing-count`，`50b18142-62a8-48e9-a12e-c1ce5dc492d7` / `naruto-tv-2002` / `konoha-bell-trial` / 第 4 集 `survival-test`。待审命题为「本次铃铛考验有几个通过名额」。 |
| 日文出处 | 官方第 4 集简介「三人のうち一人しか合格できないといわれている」，即据说三人中只有一人能过。措辞含传闻限定。[官方日文简介](https://naruto-official.com/anime/naruto1/list/01_228) |
| 英文出处 | 同集官方英文简介「only two of them will pass」，写两人可通过。[官方英文简介](https://naruto-official.com/en/anime/naruto1/list/01_228) |
| 站内出处 | 已审阅记录载站内第 4 集 `survival-test` / `episode-3` / `passage-two-bells` 写两人。仓库节选只保存两枚铃铛的引文及完整段摘要。[历史试点审阅](naruto-pilot-spec.md#人物关系与时间) · [原段节选](contract/reader-passages.json#L6-L14) |
| `status=withheld` | 简介的通过说法有分歧，且「据说」与本次明定规则的语义未对齐。保留两枚铃铛、考验地点等独立有据内容；名额命题不进 WG、切片或下游定稿。第 5 集 `episode-4` 宣告第七班通过是另一个有章级出处的事件，不能反推第 4 集规则。当前记录引用历史审阅，未来如有同版可定位材料，重新审议并另封存图版。[三事件审阅](naruto-pilot-spec.md#人物关系与时间) |

### 领域案例与关系扩展

| 合同键 | P1 对应行为 |
| --- | --- |
| `DOMAIN-LOCATIONS` | `two-bells`（第 4 集）与 `shared-lunch`（第 5 集）独立绑定场景，都可指经编辑确认的 `place:training-ground`。一章多个地点可分别建有据事件；单个事件在 P1 仅有一处绑定场景的 `occurs_at` 目的地。横跨多地的事件只在各自有段/场证据时拆为多个事件片段，否则留待多地点关系设计。 |
| `DOMAIN-PEOPLE` | 第 5 集同段给 `character:sasuke`、`character:sakura` 各一条 `giver`，给 `character:naruto` 一条 `recipient`，复用一条段证据。卡卡西在集名册中，单凭名册不得新增参加分饭的边。`team-accepted` 可取 `episode-4` 章级证据，但没有场景定位。 |
| `DOMAIN-EDITION` | 同名「鸣人」或「木叶」在 2002 TV、续作、漫画和重制版独立解析，试点此处只接受已核对的 2002 TV Work 与 `bangumi:3425`。译名和人名只能协助审阅，跨版别名映射需另案确认，旧经历不继承。 |
| `DOMAIN-PLACEMENT` | P1 允许同一角色在同一集支持多个事件，不由此推导站位。每个 Blueprint 观察态对同一角色只接受一个场上地点；同一集两个观察态可分别摆在不同地点。测试同态重复角色被装配拒绝，同集不同态换位通过。 |
| `DOMAIN-IDENTITY` | `(work_id,world_key,entity_id)` 在图修订间保留语义身份，`(graph_version,entity_id)` 定位某次快照。展示名、绑定章段、公开修订或来源版本可变，含义相同的地点/事件沿用键，换义分配新键。角色沿用仍存在的公开 slug。上游改 slug 后按 P1 规则另用新键，旧键及旧图保留，别名/迁移另评审。 |
| `DOMAIN-SCOPE` | `1..5`、一集一章、一事件一集一段是木叶试点边界。第 6 集、跨集章或多集事件须在后续审议中明确范围和身份，正式 WG、其他作品与各发行版可采用不同的披露与时间策略。 |

P1 谓词固定 `occurs_at`、`participates_in`。后续先在 [目标关系模型](world-knowledge-graph.md#二目标关系模型) 中登记端点种类、方向、基数、故事有效期、披露范围、证据与审核要求，再另审数据库约束、接口版本和旧图读法。各阶段可独立放行：

| 后续评审 | 谓词及最低验收 |
| --- | --- |
| 证据化空间层级 | `contains` 容器→所含区域、地点或设施，同一时间切片禁止自环和包含环。`located_in` 将设施、人物状态或物件绑定到地点，附故事有效期；若产品将部分端点定义为 `contains` 的逆向读取，只存一条断言。人物位置与事件 `occurs_at` 分别举证。 |
| 证据化拓扑 | `connected_to` 表示有证据的通道，明确方向和适用条件；双向通道才按稳定端点顺序去重。`adjacent_to` 表示经证实的相邻，对称且按端点排序存一条。相邻本身不足以证明相通、距离或可走。 |
| 归属、时序与原因 | `belongs_to` 的主体→群体须有成员身份和适用期；`owns` 的角色/组织→物件须有持有权证据，所在位置和临时使用均不足。`precedes` 的事件→事件须同时间线并验无环；`causes` 的事件→结果另需因果证据，不能从读序、集号或 `precedes` 自动生成。 |

演示路线、摆放、坐标、观察点、镜头、天气与可走空间保存在蓝图的 `CREATIVE` 层。它们可引用 WG 中的有据实体，WG 的事实与空间拓扑只接收经核定的出处。

**交叉校验。** `occurs_at` 必须引用事件绑定的 `published_scene`，且显式声明 `place_match`：`primary_scene` 要求地点绑定与事件场景在同集、同章、同场；`reviewed_same_place` 仅用于另一个场景，Go 必须从冻结清单同时解析并比较两处 `scene.place`，编辑用此字段确认此试点中它们指同一地点。比对同名只是必要条件，不是自动建边规则；同集与跨集共用此规则。事实引用仍仅取事实所在集，前一处来源保存在地点实体的冻结源绑定，不伪造同集证据。`participates_in` 的 `place_match=null`，且至少引用同一事件段的 `reader_passage`；运营确认引文实际支持角色与角色功能。所有证据与事实同集；事实集号不得早于两个端点的 `first_episode`，且必须等于事件的 `first_episode`。不允许空图、无证事实、未被任何事实使用的实体或证据。一个事件可以无独立 `scene_slug`，用章段绑定；这类事件不合成 `occurs_at`，也不冒借邻幕锚点。封存触发器检查引用闭包和集号，Go 检查以上语义、与公开出处的绑定和摘要；数据库约束不声称能判断自然语言。

### 冻结和规范化

1. Go 在同一 `REPEATABLE READ` 快照读取 `published_worlds`、两个来源支路及 Chapter/Scene 实际投影。只冻结 `1..through_episode`，先枚举并验证集号、章 slug、场 slug 可唯一定位，再调用已有公开读查询。基础集号取 `published_chapters.episode`，扩展取 `first_episode=last_episode`。碰到多条 `visible_reader_scopes` 覆盖同一基础章也停下，避免标量子查询多行。基础章实际采用 `visible_reader_scopes.reader_copy[chapter_slug]` 时记命中的验收 `id`，其它来源为 `null`；扩展章记录当前公开验收 ID。比较实际公开投影中的字段，正文经过编辑补丁时也按读者最终看到的字节冻结，即使 `work_worlds.revision` 未变。[投影选择](../../database/migrations/init.sql#L889-L947)
2. `source_manifest` 结构为 `{schema_version,work_id,edition_slug,source_version_id,source_world_revision,episodes}`，`schema_version` 为 `1.0.0`。每集 `{episode,chapter_slug,chapter_href,projection_kind,acceptance_id,people,scenes,blocks}`；`projection_kind=base|extension`；`people` 是排序后的公开 slug 数组；`scenes` 每项 `{scene_slug,chapter_slug,place,href,return_to:{block_key,href}}`；`blocks` 每项 `{key,text,anchors,paragraph_sha256}`。保持块的读者顺序，集号升序，角色、场和锚按其键的 ASCII 序。无场、锚或名册时用 `[]`。原样保留 `scene.place`，场景单独的展示文案、`next_chapter`、研究稿、全季摘要和图片均不在清单中。场证据只支持场、地点与回跳绑定；文字主张取章段。`source_sha256 = lowerhex(SHA256(JCS(source_manifest)))`。JCS 用 RFC 8785 UTF-8，数据库 `bigint` 用无前导零的十进制字符串。`paragraph_sha256` 对 `text` 的 UTF-8 字节计算，保留换行和 Unicode 形式。场证据 `payload_sha256` 取同一清单中 `scene` 项的 JCS 摘要；段证据取 `paragraph_sha256`。
3. Go 重算冻结输入，与 `expected_source_sha256` 比对，再解析定位和 `href`。只采用与对应投影完全相同的同站相对 `/work/...` 地址，拒绝 scheme、host、查询参数或其他作品路径。摘要、源版本或公开锚点变化时重新取样、复核；冻结快照之后的读者端发布不修改已封存图。P2B 切头与读包时复查当前来源。
4. 同一写事务插入未封存版本、实体/事实/证据/引用，最后 `UPDATE wg_versions SET sealed_at=clock_timestamp() WHERE graph_version=$1 AND sealed_at IS NULL RETURNING graph_version`，恰一行才提交，查缺和权限失败整笔回滚。数据库无未封存的提交态；子表禁止 UPDATE/DELETE 与封存后追加。业务写角色不是表 owner，不给 TRUNCATE 或禁用触发器权限；Go 是唯一写入方，Pi/前端不直写。`graph_sha256` 对 JCS `{schema_version,work_id,world_key,edition_slug,source_sha256,entities,facts,evidence}` 计算；对各数组按 ASCII ID 排，`evidence_ids` ASCII 排；只含 GET 完整切片 `through_episode=版本上限` 的图记录字段，排除时间、UUID、请求号。内容相同可重算两个摘要，不要求根 UUID 一致。

## 3. P1 HTTP（仅运营）

由 Gin [`knowledge.AdminRoutes`](../../apps/api/internal/handler/knowledge/curation.go#L17) 注册在 `/api/v1/admin/knowledge`，下表为相对此前缀的路径。`:work` 是公开 edition slug，不是 UUID；`:worldKey` 是图内稳定范围键。`schema_version` 固定 `1.0.0`，是本图 API 的载荷版本，不是 Blueprint schema。接口返回 `application/json; charset=utf-8`，不接受未知字段、重复 JSON 键、重复查询参数或未定义查询参数。不改现有 `GET /api/v1/knowledge/worlds/:work` 及其 H5/shared/原生契约。

| 合同键 | 方法与路径 | 请求与成功响应 |
| --- | --- | --- |
| `P1-SOURCE` | `GET /worlds/:work/world-graph/:worldKey/source` | 必填 `?through_episode=1..5`。`200 {source_sha256,source_manifest}`，来源清单结构见 §2。读取当前公开投影。 |
| `P1-SEAL` | `POST /worlds/:work/world-graph/:worldKey/versions` | `Content-Type: application/json`、`Idempotency-Key: <UUID>`，无 query。`201 {schema_version,graph_version,source_sha256,graph_sha256,through_episode}`；`Location` 含同范围版本路径及本版 `?through_episode=N`，可直接用运营凭据 GET。同键同请求回 `200`，重放原体及 `Location`；同键不同请求 `409`。 |
| `P1-SLICE` | `GET /worlds/:work/world-graph/:worldKey/versions/:graphVersion` | 必填 `?through_episode=1..已封存上限`。`200 {schema_version,graph_version,work_id,edition_slug,world_key,through_episode,entities,facts,evidence}`。旧版供运营审计。 |

- **认证和缓存。** 复用 [router 的运营 Bearer 校验](../../apps/api/internal/router/api.go#L58)，客户端送 `Authorization: Bearer <operator-token>`，服务从 `KNOWLEDGE_ADMIN_TOKEN` / `KNOWLEDGE_ADMIN_OPERATOR` 解析上下文 `operator`。仅走 TLS 运营入口。所有成功与错误均带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`，须在认证拒绝前设置。沿现有中间件 `401` 空正文，此响应省略 `Content-Type`；其它响应体用 `application/json; charset=utf-8`。P1 读取忽略 `If-None-Match`，不生成 `ETag` 或 `304`。
- **严格输入。** slug/ID 使用 SQL 附件的 ASCII 词法，路径及幂等 UUID 使用标准连字符格式；UUID 解析为同一 128 位值。查询集号用 `0|[1-9][0-9]*`，JSON 集号也用无符号十进制整数字面量；合法整数超范围回 `422`，格式不符回 `400`。GET 无请求体。POST 体上限 256 KiB，JSON 可声明 UTF-8；`entities`、`facts`、`evidence` 分别最多 256 项、每事实 1–8 个不重复引用。冻结清单的 JCS 字节上限 1 MiB，超过即拒绝。下例各字段均必填，按字段组接收显式 `null`；`origin_class`、`href`、`first_episode`、`payload_sha256` 和操作者由服务派生。
- **请求幂等。** `request_sha256 = lowerhex(SHA256(JCS({edition_slug,world_key,body})))`，保留请求数组顺序。完成认证、路由作用域和结构校验后，先查封存记录，再校验当前源；即使来源后来移动，同键同请求仍可回放。并发同键由唯一约束定胜者，冲突事务回滚后用新快照查赢者并比较摘要。序列化失败最多重试一次，再失败回 `503`。不同键可封存独立图。
- **切片。** 校验 UUID、`edition_slug`、`world_key` 与已封存状态；取 `episode <= through_episode` 的事实及其引用实体和证据。无命中回三个空数组。响应省略整版原始清单、未来章节名、总数与整图摘要。集数参数用于控制本次剧透，持运营凭据仍可请求更高的有效上限。

### 请求、响应示例

以下示例展示历史试点形状。`a…a` / `b…b` 为 64 位占位摘要，调用时从预检复制 `source_sha256`。九个端点的完整请求、成功及错误响应见 [HTTP JSON 夹具](contract/storage-http-examples.json)，其中 P1 用合成来源和可重算摘要。

```http
GET /api/v1/admin/knowledge/worlds/naruto-tv-2002/world-graph/konoha-bell-trial/source?through_episode=5
Authorization: Bearer <operator-token>
```

预检响应 `200` 的顶层只有 `source_sha256`、`source_manifest`。下面是其中 `source_manifest.episodes[3].scenes[0]` 的回包对象（不是完整响应）：

```json
{"scene_slug":"two-bells","chapter_slug":"survival-test","place":"木叶演习场","href":"/work/naruto-tv-2002/scene/two-bells","return_to":{"block_key":"episode-3","href":"/work/naruto-tv-2002/chapter/survival-test#passage-two-bells"}}
```

```http
POST /api/v1/admin/knowledge/worlds/naruto-tv-2002/world-graph/konoha-bell-trial/versions
Authorization: Bearer <operator-token>
Content-Type: application/json
Idempotency-Key: 3e7b0ca1-f9a6-4020-9cac-62a0672efe13
```

```json
{
  "schema_version":"1.0.0",
  "through_episode":5,
  "expected_source_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "entities":[
    {"id":"place:training-ground","label":"木叶演习场","source":{"episode":4,"chapter_slug":"survival-test","scene_slug":"two-bells"}},
    {"id":"event:two-bells","label":"两枚铃铛","source":{"episode":4,"chapter_slug":"survival-test","scene_slug":"two-bells","block_key":"episode-3"}},
    {"id":"event:shared-lunch","label":"分享午饭","source":{"episode":5,"chapter_slug":"kakashis-decision","scene_slug":"shared-lunch","block_key":"episode-3"}},
    {"id":"character:sasuke","label":"佐助","source":{"episode":5,"chapter_slug":"kakashis-decision","character_slug":"sasuke"}},
    {"id":"character:naruto","label":"鸣人","source":{"episode":5,"chapter_slug":"kakashis-decision","character_slug":"naruto"}}
  ],
  "facts":[
    {"id":"bells-at-training","subject_id":"event:two-bells","predicate":"occurs_at","object_id":"place:training-ground","role":null,"place_match":"primary_scene","episode":4,"evidence_ids":["bells-scene"]},
    {"id":"lunch-at-training","subject_id":"event:shared-lunch","predicate":"occurs_at","object_id":"place:training-ground","role":null,"place_match":"reviewed_same_place","episode":5,"evidence_ids":["lunch-scene"]},
    {"id":"sasuke-gives-lunch","subject_id":"character:sasuke","predicate":"participates_in","object_id":"event:shared-lunch","role":"giver","place_match":null,"episode":5,"evidence_ids":["lunch-passage"]},
    {"id":"naruto-receives-lunch","subject_id":"character:naruto","predicate":"participates_in","object_id":"event:shared-lunch","role":"recipient","place_match":null,"episode":5,"evidence_ids":["lunch-passage"]}
  ],
  "evidence":[
    {"id":"bells-scene","kind":"published_scene","episode":4,"chapter_slug":"survival-test","scene_slug":"two-bells"},
    {"id":"lunch-scene","kind":"published_scene","episode":5,"chapter_slug":"kakashis-decision","scene_slug":"shared-lunch"},
    {"id":"lunch-passage","kind":"reader_passage","episode":5,"chapter_slug":"kakashis-decision","block_key":"episode-3","anchor":"passage-shared-lunch","quote":"佐助和小樱还是决定把自己的便当分给鸣人"}
  ]
}
```

这是部分事实示例，未录小樱不表示小樱未参与。`entity.source` 必须匹配对应实体种类的字段组；`character_slug` 等于角色 ID 去掉前缀；`place` 须绑场；`event.scene_slug` 可为 null，`block_key` 仍必填。若场非 null，事件段必须对应其 `return_to.block_key`。`first_episode` 就是该实体绑定的 `source.episode`（不是猜测的初登场），标签不允许预告后续。段证据 `anchor:null` 只回章节；场证据服务端提取并验证真实 `return_to.href`，不另接受 anchor。多个事实要复用同一个证据 ID，而不是复制原文。

```http
HTTP/1.1 201 Created
Content-Type: application/json; charset=utf-8
Cache-Control: no-store
X-Content-Type-Options: nosniff
Location: /api/v1/admin/knowledge/worlds/naruto-tv-2002/world-graph/konoha-bell-trial/versions/78cdb1f3-fa12-4b0e-8f54-6be6eb35db57?through_episode=5
```

```json
{"schema_version":"1.0.0","graph_version":"78cdb1f3-fa12-4b0e-8f54-6be6eb35db57","source_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","graph_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","through_episode":5}
```

```http
GET /api/v1/admin/knowledge/worlds/naruto-tv-2002/world-graph/konoha-bell-trial/versions/78cdb1f3-fa12-4b0e-8f54-6be6eb35db57?through_episode=4
Authorization: Bearer <operator-token>
```

```json
{
  "schema_version":"1.0.0",
  "graph_version":"78cdb1f3-fa12-4b0e-8f54-6be6eb35db57",
  "work_id":"50b18142-62a8-48e9-a12e-c1ce5dc492d7",
  "edition_slug":"naruto-tv-2002",
  "world_key":"konoha-bell-trial",
  "through_episode":4,
  "entities":[
    {"id":"event:two-bells","label":"两枚铃铛","first_episode":4,"source":{"episode":4,"chapter_slug":"survival-test","scene_slug":"two-bells","block_key":"episode-3"}},
    {"id":"place:training-ground","label":"木叶演习场","first_episode":4,"source":{"episode":4,"chapter_slug":"survival-test","scene_slug":"two-bells"}}
  ],
  "facts":[{"id":"bells-at-training","subject_id":"event:two-bells","predicate":"occurs_at","object_id":"place:training-ground","role":null,"place_match":"primary_scene","episode":4,"origin_class":"DERIVED","evidence_ids":["bells-scene"]}],
  "evidence":[{"id":"bells-scene","kind":"published_scene","episode":4,"chapter_slug":"survival-test","scene_slug":"two-bells","payload_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","href":"/work/naruto-tv-2002/chapter/survival-test#passage-two-bells"}]
}
```

GET 中 `evidence` 保留输入的种类字段组，再加 `payload_sha256`、`href`，不适用字段省略。GET 的 `entities`、`facts`、`evidence` 各按 ID ASCII 升序；`evidence_ids` 也升序。不使用共享读者端的原有类型冒充返回契约。

### 错误契约

除 `401` 以外用 `{"error":"<code>","message":"<中文说明>"}`；可选 `field` 指向无效输入的 JSON Pointer。错误不回显引文、token、内部 SQL 或更高集数的内容。所有错误同样不缓存。

| 状态 | `error` | 语义 |
| --- | --- | --- |
| `400` | `invalid_request` | 路径键、UUID（含缺失或重复幂等头）、查询或 JSON 结构错误。包括缺字段、重复键、未知字段及非法 `null`。 |
| `401` | — | Bearer 缺失、无效或运营凭证未配置；空正文。 |
| `404` | `not_found` | 路由超出试点作用域，取源/新建时作品不活跃，或图版不存在、不属于路径或未封存。 |
| `409` | `idempotency_conflict` | 同一作用域和幂等键已封存另一请求。若需要提交新请求，先确认旧回执，再换键。 |
| `409` | `source_changed` | 新建时活跃试点的源摘要不相等，或当前章/场/锚的来源已失去唯一可绑定性。重新取源与审阅，成功后用新键提交。 |
| `413` | `payload_too_large` | POST 请求字节超过 256 KiB。 |
| `415` | `unsupported_media_type` | POST 的媒体类型缺失或不受支持。 |
| `422` | `unsupported_schema` | 结构正确，`schema_version` 不受支持。 |
| `422` | `unbound_source` | `P1-SOURCE` 无法唯一绑定所请求的发行版/章/场、公开覆盖有缺口，或清单超 1 MiB；先修复取源问题。 |
| `422` | `invalid_graph` | 当前源摘要匹配，但输入的证据、角色、端点、引用、大小项数或闭包不合法；修正内容后重提。 |
| `422` | `episode_out_of_scope` | 合法整数字面量超出试点、封存版范围或本次请求的事实/实体/证据集上限。 |
| `503` | `unavailable` | DB/依赖暂时不可用或有限事务重试耗尽；重新发送同一幂等键和请求。 |

`409` 示例：`{"error":"source_changed","message":"已发布章节或原段已变化，请重新获取来源后复核。"}`

## 4. P1 → P2B：封存图与独立发布

P1 修正内容时另封存 `graph_version`，运营工具显式选版。P2A 装配 Blueprint，P2B 管理不可变的 `world_blueprint_releases` 与可变的 `world_blueprint_heads`。已批准的发布包引用 P1 封存图与来源摘要、资产闭包和审核回执。现有 `folio-episode-plan/1` 只支持试点制作输入，生产映射或归档适配器须明确版本并单独验收。[Blueprint v1](world-blueprint-spec.md) 定义蓝图形状，P1 清单按本文 §2 提供来源。上线门拒绝 `prototype-only`、缺内容或权利回执、来源已不公开的包。

### P2B 拟议字段与 CAS（不在 P1 SQL 附件）

| P2 表 | 字段与不变量 |
| --- | --- |
| `world_blueprint_releases` | PK `(work_id,blueprint_id,blueprint_sha256)`，`UNIQUE(work_id,blueprint_id,blueprint_revision)`；`graph_version` 外键到封存图，Go 核对图的 `work_id/world_key`（P2B 试点 `world_key=blueprint_id`）和 `source_sha256`。`schema_version/blueprint_revision` 对应原始 JSON 的 `schemaVersion/metadata.revision`。`package_manifest` 固定每项 `relative_path,sha256,bytes,media_type,object_key`，含 `blueprint.json`、蓝图 `assets[]` 列出的所有资产，以及 `readerSnapshot` 非 null 时的 `reader-passages.json`。`content_review_ref/rights_review_ref/approved_at` 绑定该包、审核人和审核时点；首次上线事务只填写一次 `first_published_at`，必要时可永久设置 `revoked_at` 禁用该包，但不改对象字节或审批所指摘要。 |
| `world_blueprint_heads` | PK `(work_id,blueprint_id)`；可空 `blueprint_sha256` 用同范围复合 FK 指包；`generation bigint` 从首次插入的 1 单调递增；`updated_at,updated_by` 由数据库时钟与运营上下文记账。未有头行是 generation `"0"`；撤下后保留行和新 generation，空值不算发布。 |
| `world_blueprint_head_ops` | PK `(work_id,blueprint_id,operation_id)`；`operation_id` 来自请求的 `Idempotency-Key`。保存 `request_sha256`、`action`、旧和新 SHA/代次、`operator`、`created_at`。成功回执和 CAS 在同一事务提交。 |

对象先写私有内容地址，按 SHA-256 回读校验类型、许可和严格依赖闭包。对象存储只供受控服务读取。发布或回滚时，切头事务重新解析当前同版 `published_worlds`，按所引用图的 `through_episode` 重算 P1 `source_sha256`，核对章段和锚仍公开且摘要相同、审批确指候选摘要且仍有效。因清单含库内数值 ID，跨库上线须在目标库重新绑定来源并形成受审快照，不能把源库的 `version_id` 或 `acceptance_id` 当全局键。撤下不依赖来源可用或旧审批仍有效。查 head 状态与按预期代次更新必须同一事务：首发只允许 `expected_generation="0"` 时写入，使用 `INSERT … ON CONFLICT DO NOTHING RETURNING generation`；已有行按 `(work_id,blueprint_id,generation)` 条件 `UPDATE … SET generation=generation+1,… RETURNING generation`。重复操作先检查成功回执，同键同请求返回原回执（即使之后换版），并发重试在冲突事务回滚后重新读取回执。同键不同请求报 `idempotency_conflict`。没有原回执且 CAS 零行报 `head_conflict`；A→B→A 也不能被旧请求覆盖。`publish` 只选从未上线的批准包并同事务设置首次发布时间；`rollback` 只选本范围已上线过且**仍**满足当前来源/授权、未撤销的非当前包；`withdraw` 只清当前非空指针，不删旧包，也不回滚旧读者库。若 P2 的授权管理另行撤销具体包且它仍是当前头，须同事务清头；错误不动 head。P2 每次读在一个一致快照内核对当前头、当前源和有效权利，不能仅依赖切头时的一次检查。旧阅读发布器不参与 CAS；如果其在验证后又改了源，下一次请求不对外读过期包。已授权的在途响应不承诺被追溯撤回。

### P2B 拟议 HTTP（P1 不注册）

P2B 接入 [独立发布的包与发布头](implementation-plan.md#p2b--ai-生产-harness-与独立发布)。公共前缀 `R = /api/v1/knowledge/worlds/:work/blueprints/:blueprintId`，运营路径 `A = /api/v1/admin/knowledge/worlds/:work/blueprints/:blueprintId/head`。`:work` 为发行版 slug，`:blueprintId` 同 P1 world key 词法。`:sha256` 和 `:assetFile` 分别严格匹配 `^[0-9a-f]{64}$` 和 `^[0-9a-f]{64}\.json$`（Gin 参数名用 `:assetFile`）。所有路径均无 query，GET 无体。任何 `Range` 请求回 `400 invalid_request`。公共 GET 匿名可用，读时须校验已批准的当前 head；运营的 Bearer、TLS、`no-store`、`nosniff`、空体 `401` 沿 P1，并检查作品范围及读头/切头权限。

| 合同键 | 方法与路径 | 请求与成功响应 |
| --- | --- | --- |
| `P2B-HEAD` | `GET R` | `200 {api_schema_version,work_id,edition_slug,blueprint_id,blueprint_schema_version,blueprint_revision,blueprint_sha256,blueprint_href}`。字段来自当前可读 head 和发布包；省略图 UUID、审核凭据和对象存储路径。 |
| `P2B-BLUEPRINT` | `GET R/releases/:sha256/blueprint.json` | `:sha256` 为 head 的 `blueprint_sha256`。`200` 原始 UTF-8 JSON 文件；可发送 `If-None-Match`。 |
| `P2B-ASSET` | `GET R/releases/:sha256/assets/:assetFile` | `:assetFile` 取包清单的 `assets/<对象 SHA>.json` 文件名。按完整相对路径从同一个包的 manifest 查 `folio-primitives/1` 对象，`200` 原始 JSON；可发送 `If-None-Match`。 |
| `P2B-PASSAGES` | `GET R/releases/:sha256/reader-passages.json` | 本包 manifest 含此项且批准再分发才提供。`200` 原字节；可发送 `If-None-Match`。`sourceSnapshot.path` 只供私有验收解析。 |
| `P2B-ADMIN-HEAD` | `GET A` | `200 {generation,blueprint_sha256}`。试点已配置的 Work/蓝图范围未建头时回 `{"generation":"0","blueprint_sha256":null}`。已撤下回非零代次和 `null`。按 `work_worlds` 解析，允许运营查询已下线 Work 的头。 |
| `P2B-ADMIN-CAS` | `PUT A` | 必填 `Content-Type: application/json`、`Idempotency-Key: <UUID>`，体 `{action,expected_generation,blueprint_sha256}`。`action=publish\|rollback\|withdraw`；发布/回滚给目标 SHA，撤下给 `null`。`200 {generation,blueprint_sha256}`，同键同请求重放原回执。 |

`expected_generation` 为 `0|[1-9][0-9]*` 格式的 JSON 字符串、上限为有符号 `bigint` 最大值。代次唯一定位该作用域之前的 head 及其 SHA（含空头）。请求摘要为 `lowerhex(SHA256(JCS({work_id,blueprint_id,body})))`。Go 从认证上下文写操作回执的 `operator`，出处、权利决定与发布理由沿受审制作记录保留。完成输入和权限检查后先查幂等回执，再判断当前代次和候选资格。落库时仍用原子 CAS 防竞态。`head_conflict` 先重读 `P2B-ADMIN-HEAD`，重新决定操作后用新键。

公共 head 示例 `GET /api/v1/knowledge/worlds/naruto-tv-2002/blueprints/konoha-bell-trial` → `200`。下例采用仓库原型文件摘要，发布资格仅在协议夹具中模拟。

```json
{
  "api_schema_version":"1.0.0",
  "work_id":"50b18142-62a8-48e9-a12e-c1ce5dc492d7",
  "edition_slug":"naruto-tv-2002",
  "blueprint_id":"konoha-bell-trial",
  "blueprint_schema_version":"1.0.0",
  "blueprint_revision":1,
  "blueprint_sha256":"674ebbec24496ff0961f8a2e8de2b3dc0e621bb8dc76d3bf993c6dae07c2626a",
  "blueprint_href":"/api/v1/knowledge/worlds/naruto-tv-2002/blueprints/konoha-bell-trial/releases/674ebbec24496ff0961f8a2e8de2b3dc0e621bb8dc76d3bf993c6dae07c2626a/blueprint.json"
}
```

```http
PUT /api/v1/admin/knowledge/worlds/naruto-tv-2002/blueprints/konoha-bell-trial/head
Authorization: Bearer <operator-token>
Content-Type: application/json
Idempotency-Key: 562ed237-eb0c-4ed6-afa1-3be7fb592adf
```

```json
{"action":"rollback","expected_generation":"2","blueprint_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

```json
{"generation":"3","blueprint_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

**原文件映射。** 在隔离夹具中假定 head 指向下表蓝图的原字节，但仓库样本 `metadata.rights=prototype-only`，上线预检必须拒绝它。下表的请求路径在 `R` 下，`S=674ebbec24496ff0961f8a2e8de2b3dc0e621bb8dc76d3bf993c6dae07c2626a`（仓库样本的 `blueprint_sha256`）。[HTTP JSON 夹具](contract/storage-http-examples.json) 给出展开后的请求、响应头和仓库根相对体文件。

| 合同键 | `GET` 路径 | `200` 原文件 | 文件 SHA-256 |
| --- | --- | --- | --- |
| `P2B-BLUEPRINT` | `R/releases/S/blueprint.json` | [naruto-pilot.json](contract/naruto-pilot.json) | `674ebbec24496ff0961f8a2e8de2b3dc0e621bb8dc76d3bf993c6dae07c2626a` |
| `P2B-ASSET` | `R/releases/S/assets/e5fdd22eed1a0a2157b62a404fcfdf36eb18e410c55aeeab5017b6eb05216b76.json` | [试点几何 JSON](contract/assets/e5fdd22eed1a0a2157b62a404fcfdf36eb18e410c55aeeab5017b6eb05216b76.json) | `e5fdd22eed1a0a2157b62a404fcfdf36eb18e410c55aeeab5017b6eb05216b76` |
| `P2B-PASSAGES` | `R/releases/S/reader-passages.json` | [reader-passages.json](contract/reader-passages.json) | `89ef76e3bdd5a2d008feaaf3d42745ad51d48df3d5699692df2a1e9a606927ab` |

`blueprint_sha256` 始终是 `blueprint.json` 的**原字节**摘要，用于整包路径作用域；它不等于图或源 JCS 摘要，也不替代各对象的 SHA。资产文件名取该资产的字节摘要，节选的文件摘要与 `readerSnapshot.sha256` 相同，且不等于单段 `paragraphSha256`。manifest 校验每个文件的原字节长度、媒体类型和摘要，公共 GET 的体恰为文件字节，不包 JSON envelope。

**缓存与撤销。** 所有响应带 `X-Content-Type-Options: nosniff`。head、运营与错误响应带 `Cache-Control: no-store`，有体时用 `Content-Type: application/json; charset=utf-8`。三个对象 GET 先核对 `:sha256` 恰为当前可读 head，再核对本包清单和各对象的权限，发送前验证字节数与 SHA。`200` 带 `Content-Type: application/json; charset=utf-8`、`Content-Length`（原字节数）、`Cache-Control: public, no-cache, must-revalidate`、强 `ETag: "sha256-<所取文件的摘要>"`；保持 identity 字节，省略 `Content-Encoding`。只有这些对象 GET 在校验与授权通过后处理 `If-None-Match`，支持列表与 `*`、按 HTTP 弱比较匹配。匹配回无体 `304`，保留 `ETag`、缓存控制和 `nosniff`，省略 `Content-Type`、`Content-Length`。head 忽略条件头且不发 ETag。必须让每次缓存重验抵达源站，禁用透明重压缩、`immutable`、陈旧缓存兜底和离线 Service Worker 回填。撤下、来源失效、已切换的旧 SHA 或无权对象，即使带匹配的 `If-None-Match` 也回无 ETag 的 `404`。若 head 与后续对象请求之间切版，客户端最多重取一次 head，按同一包的字节完整装载，失败回原图文。已保存的副本无法被服务端撤回。包内有已批准范围的全部状态，进入前提示剧透。

**版本与错误。** 公共 head 的 `api_schema_version` 固定 `1.0.0`，`blueprint_schema_version` 反映文件的真实 `schemaVersion`。P2B 只允许 P2A 通过装配、跨语言验证和读取验收后登记的 schema、该 schema 下的必需能力及资产格式。候选 `2.0.0` 要求规范化 `requiredFeatures` 列表，核对每项能力均在该 schema 的允许名单内且与启用字段一致；候选能力为 `scene-environment/1`、`state-props/1`、`resolved-style/1`，资产格式限 `folio-primitives/1`。名单经过阶段验收才生效。未登记的 schema、未知或漏报的必需能力、未支持的资产格式均拒绝切头；现有头若不再符合读取策略，公共路由回 `404`。客户端遇无法解释的版本或必需能力退回可信图文。上述 v1 原型 fixture 只演示 HTTP 封包和原字节映射，`prototype-only` 始终不能发布。沿用 P1 错误 JSON 和仅运营空体 `401`。[P2A 最小契约提案](world-blueprint-spec.md#7-p2a-最小契约提案)

| 状态 | `error` | 触发与调用方动作 |
| --- | --- | --- |
| `400` | `invalid_request` | 路径、query、Range、幂等头或 JSON 不合规。包括未知/重复键、非法代次、未知动作、撤下与 SHA 的 `null` 规则。 |
| `401` | — | 运营 Bearer 缺失或无效，空正文。 |
| `403` | `forbidden` | 已认证运营缺该作品范围或该读/写权限。 |
| `404` | `not_found` | 公共无可读 head、旧 SHA、对象不在该包清单或对象未获准。运营范围、目标包不存在或不属于该作品/蓝图时同码。 |
| `409` | `head_conflict` | 无回执且期望代次失配，或 CAS 写入零行；重读 head 再决定。 |
| `409` | `idempotency_conflict` | 同操作键已有不同请求；核对原操作，再为不同动作分配新键。 |
| `409` | `source_changed` | 发布/回滚时公开源与所审包的图快照不同；重新冻结并复核。 |
| `413` | `payload_too_large` | PUT 体超过 8 KiB。 |
| `415` | `unsupported_media_type` | PUT 媒体类型缺失或不受支持。 |
| `422` | `release_ineligible` | 动作与当前头/历史不符，审批无效、包已撤销，或 schema、`requiredFeatures`、资产格式未通过发布约束。 |
| `503` | `unavailable` | DB/存储暂不可用，或已授权文件在存储缺失、长度或摘要不符；告警，保留原来的 head。写请求使用同键同体重试。 |

## 5. 获准实施后的验收

下表是待执行用例。SQL 用例在隔离 PostgreSQL 17 中用固定图行逐个施加变更，检查 SQLSTATE 及回滚后的五表行数。Go/HTTP 用例从相同来源构造，检查返回码、响应头和已提交状态。`23514` 包含 CHECK 及草案中显式抛出该码的触发器；`23505` 为唯一键，`23503` 为外键，`23502` 为非空错误。约束同时可能命中时，让用例只触发指定的一条。

| 验收键 / 约束位置 | 正例 | 反例及预期 |
| --- | --- | --- |
| `DB-ROOT-KEY` · `wg_versions` PK、复合来源 FK、幂等 UNIQUE | 同一 Work 的旧 `world_releases` 修订可封存；不同操作键或不同作用域可复用相同内容。 | 重 UUID 或同 `(edition_slug,world_key,idempotency_key)` 拒绝 `23505`；借另一 Work 的 `source_version_id` 拒绝 `23503`。 |
| `DB-ROOT-CHECK` · `wg_versions` | 1、5 两个边界；正 revision、对象清单、三个 64 位小写摘要，非空审核人。 | 0/6、非正 revision、数组清单、非法 slug/超长、错长度或大写摘要、空白 `sealed_by` 分别拒绝 `23514`；缺非空列 `23502`。 |
| `DB-ENTITY` · `wg_entities` | 同一 `entity_id` 可分别写在两个图版，各自引用有效根；合法种类、标签、集号、对象绑定。 | 同版重实体 `23505`；错前缀、分隔符、长度、空白标签、集号 0/6、非对象绑定分别 `23514`。缺失根由 `wg_guard_child` 拦截 `23514`。 |
| `DB-FACT-KEY` · `wg_facts` | 同版端点可引用；不同参与者可同角色；同一参与者有不同且各自有据的角色可独立成边。 | 同版重 `fact_id` 或相同逻辑边改 ID 重送均 `23505`；空 `role` 的 `occurs_at` 换 `place_match` 仍触发 `UNIQUE NULLS NOT DISTINCT`。主体/客体只存在另一图版各自触发 `23503`。 |
| `DB-FACT-CHECK` · `wg_facts` | `event→place` 的两种 `place_match` 和空 `role`；`character→event` 的三种 `role` 和空 `place_match`；默认 `DERIVED`。 | 逆向端点、未知谓词、任一互斥字段错误、`CANON`/`INFERRED`/`CREATIVE`、非法 ID 和集号分别 `23514`；空必填项 `23502`。 |
| `DB-EVIDENCE` · `wg_evidence` | 独立场证据；段证据带有效锚或 `anchor=null`；相同证据 ID 在不同图版独立存放。 | 重 `(graph_version,evidence_id)` 拒绝 `23505`；混合场与段字段、缺该类必需字段、坏集号/ID/slug/锚/摘要、空白或超长块键/引文、非 `/work/` href 分别 `23514`。真实链接及引文匹配由 `SRC-BIND` 验。 |
| `DB-CITATION` · `wg_citations` | 一事实多证据，一证据支持多个事实；每条引用键唯一。 | 只在另一图版存在的事实或证据分别拒绝 `23503`；同版重三元组拒绝 `23505`。 |
| `DB-CLOSURE` · `wg_guard_version` | 事实与证据同集，事实集号不早于两个端点、等于事件的集号；图非空，实体及证据都被引用。 | 分别改为空图、无证事实、悬空实体/证据、事实超上限、端点晚于边、事件与事实集号不等、引用证据集号不等；封存 `UPDATE` 均拒绝 `23514`，事务失败无残留。 |
| `DB-SEAL` · `wg_guard_version` / `wg_versions_require_sealed` | 同一事务先插未封存根和子行，再只改一次 `sealed_at`，提交后读回审核人、时间及证据闭包。 | 直接插已封存根、封存时同时改其它列、重复封存、清空封存时间或删除根均 `23514`；插未封存根后直接 `COMMIT` 被延迟触发器拒绝 `23514`。 |
| `DB-IMMUTABLE` · 四张子表的 `wg_guard_child` | 首次封存前允许插入，封存后可重复读取。 | 对每张子表分别测试 UPDATE/DELETE（含封存前）及封存后 INSERT，各拒绝 `23514`。业务角色尝试 TRUNCATE 或禁用触发器应被权限拒绝，根和子行保持原样。 |
| `SRC-PROJECTION` · `P1-SOURCE` | 基础章、独立扩展各走实际 `Chapter/Scene`。非 null 空 `reader_passages` 保持为空；基础章无研究且该字段为 null 时可读 `blocks`。 | 同集双章、章/场 slug 在公开解析器作用域内重名、集缺口、只有 `latest` 候选或跨集章不能充当完整取源，回 `422 unbound_source`。跨版人名/地点名不能补齐。 |
| `SRC-BIND` · `P1-SEAL` | 分饭回 `#passage-shared-lunch`，「通过」用第 5 集 `episode-4` 及章级链接。不同场可各自有地点，跨集复用经审阅的演习场。 | 伪锚、外链、错章块、相同地名跨版绑定、集名册冒充同幕、同场绑定成两个目的地或请求写创作边，均不封存。源未变时回 `400 invalid_request`（非法输入形状）或 `422 invalid_graph`（不合语义）。改锚、同长度改正文或撤选导致有效源变动，旧摘要新提交回 `409 source_changed`。 |
| `REVIEW-CONFLICT` · 冲突与审核身份 | 日、英、站内出处均可定位并见 `withheld` 决定；同图有铃铛与场景证据；以根行回查接受人的事务记录。 | 填数字名额作为确定事实或把争议移到预告型标签，审核拒绝；请求填 `reviewer` / `origin_class` 回 `400`。故障回滚没有成功审核根；换认证身份回放同键也不能覆盖首位审核人。 |
| `P1-IDEMPOTENCY` · `P1-SEAL` | 同键同请求并发只有一次 `201`、一组五表写入，重放 `200` 且图 UUID、摘要和 `Location` 相同；源移动后仍可回放。 | 同键异参并发至多一个封存，胜者之外 `409 idempotency_conflict`；模拟写中断或事务重试耗尽，应整笔回滚且同键可重试。 |
| `P1-HTTP` · 三运营端点 | 认证 `200/201` 且禁缓存；4 集切片无分饭/通过的边、引文或名册；5 集可读两位给饭者、一位收饭者。有效的早期空切片为 `200`。 | 无凭据 `401` 空体且 `no-store`；错误作用域、图 UUID 不属路径 `404`；重复键 `400`，大体 `413`，坏 MIME `415`，未知版本或超集 `422`；运营 GET 条件头不会返回 `304`。 |
| `P2B-CAS` · `P2B-ADMIN-HEAD`, `P2B-ADMIN-CAS` | 代次 `0→1→2→3` 首发、换版、回退，再撤空并加一；回退到仍符合当前源及授权的包；重放返回原回执。 | 两请求抢同代至多一胜；`A→B→A` 后旧代次仍 `409`；错 Work/包 `404`、无操作权限 `403`、过期源 `409`、失效授权/原型包 `422`。均不改 head。 |
| `P2B-SCHEMA` · `P2B-ADMIN-CAS`, `P2B-HEAD` | 用已登记的 P2A schema 和已验证的 `requiredFeatures` 子集切头；公共 head 的 `blueprint_schema_version` 与实际文件一致。 | 未登记 schema、未知能力或启用功能未声明时报 `422 release_ineligible`，不变更头。读时不再受支持的 head 回 `404`。 |
| `P2B-RAW` · 四公共端点 | head 读回三种原文件；逐字节校验长度/摘要，真实授权且 ETag 匹配返回 `304`，带原 ETag。 | `Range` 或额外 query `400`；混用包/对象 SHA、撤下/改源/切旧头后带旧 ETag 仍回 `404`，无 ETag；manifest 所列对象丢失或篡改回 `503`，无备用字节。 |
| `READER-COMPAT` · 新入口开关和旧读模型 | 比较实施前后作品 UUID、旧章节与场景回跳、读者发布指针、HTML/SEO、sitemap 和 iOS 入口。 | 关闭或撤下新入口后，猜测新路径、历史 SHA 或无凭据均不得读到图或包；旧入口路径仍可访问。 |

P0.5.1 的核验范围是基线源码、仓库声明、历史审阅、文件摘要、JSON 与文档链接。上表数据库、HTTP 与发布用例留待对应实现验收。本轮没有连接 PostgreSQL 或执行 DDL、迁移。
