# P1 最小世界知识图谱：存储与 HTTP 契约

**实现提案，基线 `3764ed1`，未接入应用或数据库。** P1 把同一发行版已公开的章、段、场冻结为输入，保存有出处的关系，并提供仅运营可读的按集切片。验收问题是「第 4 集两枚铃铛在哪一幕？第 5 集分饭时谁给、谁收？点哪里回原段？」。P1 不交付地图、完整 WG ER、读者入口、蓝图资产、公共 API 或发布指针。`sealed` 只表示封存，不是发布批准。

## 1. 复用现有读模型，不改旧键

| 绑定 | 基线事实与 P1 读法 |
| --- | --- |
| 作品与发行版 | [迁移 006/058](../../database/migrations/init.sql#L144) 中 `work_worlds.work_id` 主键、`slug` 唯一、`(work_id,version_id)` 外键指 `world_releases(work_id,version_id)`；`version_id` 又是 `knowledge_source_versions.id`。从实际活跃 [published_worlds](../../database/migrations/init.sql#L1545) 按 slug 查，记录 `work_id`、slug、`version_id`、`revision`。`edition` 是显示词，不是独立 edition UUID。试点固定 `50b18142-62a8-48e9-a12e-c1ce5dc492d7` / `naruto-tv-2002` / `konoha-bell-trial`，并核对 `works.type='TV'`、`season_year=2002`、`work_sources` 的 `bangumi:3425` 唯一对应此 Work（按 `DISTINCT work_id`，不按 URL 数）；冲突即停，不按同名合并。 |
| 章、场和集号 | [目录查询](../../apps/api/internal/repository/queries/catalog/worlds.queries#L25) 的 `Chapter` / `Scene` 对应 `editor_public_page(editor_raw_chapter/scene(...),work)`。枚举时合并 `published_chapters` / `published_scenes` 与 `published_extensions`，基本表键是 `(v,slug)`，扩展需匹配 `v=published_worlds.version_id`、`world_slug=edition_slug=:work`，章节确为 `readable`。扩展的 `published_extensions.id` 是 `scope_acceptances.id`，不是章节 ID；该视图已按已发布验收、选图未撤下及连续覆盖过滤，不能用 `scope_heads.latest`、`episode_plans` 或通过的候选替代。P1 只接受每集一个可唯一解析的章，扩展记录须 `first_episode=last_episode`；同章可有多个可回跳场景。同章/场、同集冲突或空洞不猜来源。 |
| 角色与地名 | 人物必须是同一 v 下 `published_characters` / `extension_people` 已公开的角色，并在绑定章的 `chapter_appearances` 或该扩展的 `people` 中出现；去重后按 slug 解，不信显示名。这个名册仅用于实体映射，**不是同幕参与证据**。基础 `work_settings` 是 `(v,name)`；扩展的 `place` 是场景上的文字。以已公开的 `scene.place` 加明确编辑绑定分配地点 ID，不做全库同名归并。 |
| 原段及回跳 | 从公开 `Chapter` 的有效 `reader_passages` 取 `key/text/anchors`（含适用 [editor_heads 补丁](../../database/migrations/init.sql#L928)）；非 null 的空数组是权威，不降级。仅基础章在 `reader_passages` 为 null 且无 `research` 时可取 `blocks`；不从研究稿拼读者段落。段证据存真实 `block_key` 和完整 `text` 的 UTF-8 SHA-256，`quote` 必须是原文子串。指定 anchor 必须确在该块 `anchors` 内；若场景还声明 `return_to`，相关场证据的回跳必须和章页的块/锚交叉校验。无锚只返 `chapter.href`，不把 `episode-3` 当 HTML ID，不编 `passage-*`。见 [共享契约](../../packages/shared/knowledge.ts#L91)、[H5 选段](../../apps/web/src/features/reader/chapter-reading.ts)、[回跳页面](../../apps/web/src/features/worlds/pages.tsx#L485)。 |

公开场景 `scene.slug`、`chapter_slug`、`place` 和 `return_to` 由实际投影读取；不能拿 [试点选题 JSON](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json) 当已发布读者库。试点[本机历史核验](naruto-pilot-spec.md#身份与发布范围)中的 `v=10`、`revision=1`、验收 `89…93` 都是当地记录，不硬编码，不跨库按整数 JOIN；实现必须在目标库重新解析。`work_id` 是目录 UUID；P1 `graph_version` 是一次封存的 UUID，与来源 `version_id` 和 P2 蓝图 `metadata.revision` 均不同。

## 2. 五张表与封存

[完整 P1 SQL 草案](p1-ddl.sql)仅作规范，未挂入 GORM [迁移注册表](../../database/migrations/migrate.go#L37)，不执行。未来获准实现时新增独立迁移，查询按工程规范置于命名 `.queries` 资源；不编辑历史版本、不改既有 `work_worlds`、`scope_heads`、`editor_heads` 或发布投影。

| 表 | 键、约束和读用途 |
| --- | --- |
| `wg_versions` | `graph_version` UUID PK；`(work_id,source_version_id)` 复合 FK 锁定同一 Work 的历史来源。`(edition_slug,world_key,idempotency_key)` UNIQUE，服务端另比请求摘要。`through_episode`、`source_manifest`、来源及图摘要、封存人/时间在同一行。读图由 UUID PK 取，另校验路由作用域。 |
| `wg_entities` | `(graph_version,entity_id)` PK；`character:<公开角色 slug>`、`place:<编辑局部键>`、`event:<编辑局部键>`，局部语义身份为 `(work_id,world_key,entity_id)`，每版只存自己完整快照。`first_episode` 是最早展示这条实体的本版集号。事件定在单集、单段；不使用精确剧情时间。新版由编辑复用未换义的键，不得把已使用地点/事件键指向另一实体；P1 没有跨版本自动判同、全局 Registry 或实体身份迁移。 |
| `wg_facts` | `(graph_version,fact_id)` PK，两个同版实体复合 FK；`occurs_at: event→place`（`role=null`，必有 `place_match`）、`participates_in: character→event`（`participant/giver/recipient`，`place_match=null`）。逻辑重复边 `UNIQUE NULLS NOT DISTINCT`；按版/集索引服务切片，按版/目标/谓词索引服务事件参与者反查。`episode` 是该事件的**叙述集号**，不是现实首播日/故事时间；不据同章、坐标或前集推断一直在场。 |
| `wg_evidence` | `(graph_version,evidence_id)` PK；`reader_passage` 和 `published_scene` 两种互斥字段组。阅读证据指向同源清单中的实际章段或场景。这里不是对 `published_extensions` 视图或可编辑公开正文做假 FK；原始来源复合 FK 在版本根上，Go 校验每个跨投影绑定并持久化清单。 |
| `wg_citations` | `(graph_version,fact_id,evidence_id)` PK，加两个同版复合 FK；证据反查索引 `(graph_version,evidence_id,fact_id)`。允许多条证据支持同一事实，一个原段也可支持多条事实；P1 只有支持关系，不建反证链。 |

**事实类别。** P1 仅收能够从本版公开段/场验证、由运营逐条接受的 `DERIVED`；不接受官方链接直接标为 `CANON`，不收 `INFERRED`、`CREATIVE`、模型置信度、未决事实或冲突两说。暂不能确认的边不写入；无边表示「没有已核实记录」，不表示现场无人。同一事件须在指定段有据才标 `giver/recipient`；试点不设「第 5 集出现」到「分饭参与者」的自动规则。木桩的空间归属、村内路网、人物常驻位置不在 P1。

**交叉校验。** `occurs_at` 必须引用事件绑定的 `published_scene`，且显式声明 `place_match`：`primary_scene` 要求地点绑定与事件场景在同集、同章、同场；`reviewed_same_place` 仅用于另一个场景，Go 必须从冻结清单同时解析并比较两处 `scene.place`，编辑用此字段确认此试点中它们指同一地点。比对同名只是必要条件，不是自动建边规则；同集与跨集共用此规则。事实引用仍仅取事实所在集，前一处来源保存在地点实体的冻结源绑定，不伪造同集证据。`participates_in` 的 `place_match=null`，且至少引用同一事件段的 `reader_passage`；运营确认引文实际支持角色与角色功能。所有证据与事实同集；事实集号不得早于两个端点的 `first_episode`，且必须等于事件的 `first_episode`。不允许空图、无证事实、未被任何事实使用的实体或证据。一个事件可以无独立 `scene_slug`，用章段绑定；这类事件不合成 `occurs_at`，也不冒借邻幕锚点。封存触发器检查引用闭包和集号，Go 检查以上语义、与公开出处的绑定和摘要；数据库约束不声称能判断自然语言。

### 冻结和规范化

1. Go 在同一 `REPEATABLE READ` 快照读取 `published_worlds`、两个来源支路及 Chapter/Scene 实际投影。只冻结 `1..through_episode`，先从两个支路枚举并验证集号、章 slug、场 slug 均能唯一定位，再对每项调用已有公开读查询；不得让标量函数在歧义行里静默选第一条。若基础章正文实际采用 `visible_reader_scopes.reader_copy`，记录命中的验收 ID（无记录为 `null`）。扩展章记录当前公开验收 ID；捕捉章、场或正文的补丁变化靠实际值，不以 `work_worlds.revision` 未变为由略过。
2. `source_manifest` 结构为 `{schema_version,work_id,edition_slug,source_version_id,source_world_revision,episodes}`，`schema_version` 为 `1.0.0`。每集 `{episode,chapter_slug,chapter_href,projection_kind,acceptance_id,people,scenes,blocks}`；`projection_kind=base|extension`；`people` 是排序后的公开 slug 数组；`scenes` 每项 `{scene_slug,chapter_slug,place,href,return_to:{block_key,href}}`；`blocks` 每项 `{key,text,anchors,paragraph_sha256}`。整理时保持块的读者顺序，集号升序，按 ASCII 排序角色、场和锚。去掉 H5 的 `next_chapter`、研究稿、全季摘要、图片及富卡片等无关字段。`scene.place` 原样存，不从插画或选题词推导坐标。`source_sha256 = lowerhex(SHA256(JCS(source_manifest)))`；JCS 为 RFC 8785 UTF-8，所有数据库 `bigint` 用无前导零十进制字符串，文章 `text` 哈希不调整换行、不作 Unicode 正规化。场证据 `payload_sha256` 为同一清单中的 `scene` 项 JCS 摘要；段证据为 `paragraph_sha256`。
3. 写入时由 Go 重算冻结输入，和 `expected_source_sha256` 比对，解析出定位和 href，不信客户端拼接链接。只准正好等于对应投影的同站相对 `/work/...` 地址，不接受 scheme、host、查询参数或其他工作路径。摘要、源版本或公开锚点变化时拒收新图，需重新取样、复核；同一一致性快照之后进来的旧库发布，不会修改已封存图，P2 切头前必须另复查当前来源。
4. 同一写事务插入未封存版本、实体/事实/证据/引用，最后 `UPDATE wg_versions SET sealed_at=clock_timestamp() WHERE graph_version=$1 AND sealed_at IS NULL RETURNING graph_version`，恰一行才提交，查缺和权限失败整笔回滚。数据库无未封存的提交态；子表禁止 UPDATE/DELETE 与封存后追加。业务写角色不是表 owner，不给 TRUNCATE 或禁用触发器权限；Go 是唯一写入方，Pi/前端不直写。`graph_sha256` 对 JCS `{schema_version,work_id,world_key,edition_slug,source_sha256,entities,facts,evidence}` 计算；对各数组按 ASCII ID 排，`evidence_ids` ASCII 排；只含 GET 完整切片 `through_episode=版本上限` 的图记录字段，排除时间、UUID、请求号。内容相同可重算两个摘要，不要求根 UUID 一致。

## 3. P1 HTTP（仅运营）

由 Gin [`knowledge.AdminRoutes`](../../apps/api/internal/handler/knowledge/curation.go#L17) 注册在 `/api/v1/admin/knowledge`，下表为相对此前缀的路径。`:work` 是公开 edition slug，不是 UUID；`:worldKey` 是图内稳定范围键。`schema_version` 固定 `1.0.0`，是本图 API 的载荷版本，不是 Blueprint schema。接口返回 `application/json; charset=utf-8`，不接受未知字段、重复 JSON 键、重复查询参数或未定义查询参数。不改现有 `GET /api/v1/knowledge/worlds/:work` 及其 H5/shared/原生契约。

| Method | 路径 | 输入 / 成功响应 |
| --- | --- | --- |
| `GET` | `/worlds/:work/world-graph/:worldKey/source` | 必填 `?through_episode=1..5`。`200 {source_sha256,source_manifest}`，来源清单结构见上。只查当前公开投影，不写表。 |
| `POST` | `/worlds/:work/world-graph/:worldKey/versions` | 必填 `Idempotency-Key: <UUID>` 和 JSON。`201 {schema_version,graph_version,source_sha256,graph_sha256,through_episode}`，`Location` 指向同 scope 的版本路径（需调用方加切片参数）。同键、同请求返回 `200` 原结果，即使来源后来移动；同键不同请求 `409`。 |
| `GET` | `/worlds/:work/world-graph/:worldKey/versions/:graphVersion` | 必填 `?through_episode=1..已封存上限`，不默认读到最新或最后一集。`200` 返回封存版切片；旧版供授权审计，无意确认当前公开资格。没有列表、`latest`、更新、删除或发布操作。 |

- **认证和缓存：** 复用 [router 的运营 Bearer 校验](../../apps/api/internal/router/api.go#L58)，用 `KNOWLEDGE_ADMIN_TOKEN` 和 `KNOWLEDGE_ADMIN_OPERATOR`，身份从上下文 `operator` 获得，不采信请求中的身份或普通读者会话。仅通过 TLS/内网运营入口；不将 token 放到浏览器、URL、日志。全部响应（包括认证失败）`Cache-Control: no-store`，在该前缀的认证拒绝处也确保此头；沿现有中间件 `401` 空正文，无 `ETag` / `304`。不能让 CDN 缓存任何版本或 `404`。
- **严格输入：** slug/ID 使用 SQL 附件的 ASCII 词法，集号须为无符号、无前导零的整数。POST 体上限 256 KiB；每张子表输入最多 256 项、每事实 1–8 个不重复引用；冻结清单上限 1 MiB，超过不截断。下例所列字段均必填，`scene_slug` / `anchor` / `role` / `place_match` 允许显式 `null` 的位置见例与下文。`origin_class`、`href`、`first_episode`、摘要及操作者等派生字段不可由客户端提交。
- **请求幂等：** `request_sha256 = SHA256(JCS({edition_slug,world_key,body}))`，保留请求数组顺序；先查已封存记录，再做当前来源校验。并发同键以唯一约束定胜者，冲突事务回滚后用新快照读赢者并比较摘要（快照序列化失败最多重试一次，否则返回 `503`）。不重复写图。不同键可以封存彼此独立的图，无需竞争「最新」指针。
- **切片：** 先查 `graph_version` 并核对 `edition_slug`、`world_key`、已封存状态，只取 `episode <= through_episode` 的事实，再取这批事实引用的实体与证据；没有命中返回空数组，不是 404。响应只含请求上限、这批实体/事实/证据和版本 ID，不返回整版原始清单、未来章节名、总数或整图摘要。此参数限制响应剧透，不是权限隔离：通过运营认证的人可另请求更高集数。

### 请求、响应示例

以下历史样例只说明契约；`a…a` / `b…b` 为 64 位占位摘要，真实调用使用预检结果。预检的完整响应由 §2 的固定结构生成，不从下面的 POST 反推：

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
Location: /api/v1/admin/knowledge/worlds/naruto-tv-2002/world-graph/konoha-bell-trial/versions/78cdb1f3-fa12-4b0e-8f54-6be6eb35db57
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
| `400` | `invalid_request` | 路径键/UUID/查询格式错误、缺字段、重复键或未知 JSON 字段。 |
| `401` | — | Bearer 缺失、无效或运营凭证未配置；空正文。 |
| `404` | `not_found` | 不在试点 scope、无当前活跃作品（取源/新建）、不存在或不属于路径的图版。 |
| `409` | `source_changed` / `idempotency_conflict` | 提交的预检摘要已失效（含已公开范围撤下、改锚等），或同幂等键不同请求。前者重取源，不自动重绑。 |
| `413` | `payload_too_large` | 请求超上限。 |
| `415` | `unsupported_media_type` | POST 非 JSON。 |
| `422` | `unsupported_schema` / `unbound_source` / `invalid_graph` / `episode_out_of_scope` | 未知载荷版本；预检不能唯一绑定发行版/章/场或超清单上限；证据/角色/类型/图闭包不合法；切片越过允许范围。 |
| `503` | `unavailable` | DB/依赖暂时不可用或重试后事务仍失败；调用端可用相同幂等键重试。 |

`409` 示例：`{"error":"source_changed","message":"已发布章节或原段已变化，请重新获取来源后复核。"}`

## 4. P1 → P2：封存图不授予发表权

P1 不需 CAS/回滚 API：没有可变 head，修正后另封存一个 `graph_version`，工具显式选版。停用 P1 运营路由不改变读者服务。P2 才评审独立不可变 `world_blueprint_releases` 与 `world_blueprint_heads`；蓝图的已批准发布物引用 P1 封存图及来源摘要、资产闭包和审核回执，不把图审批写回来源。Blueprint 已有的 `folio-episode-plan/1` 只支持试点制作输入；生产映射或归档适配器要明确版本并另测，不能声称 P1 图清单天然符合 [现有 Blueprint v1](world-blueprint-spec.md)。`prototype-only`、缺内容或权利回执、来源不再公开的图都不得乘 P2 出站。

### P2 拟议字段与 CAS（不在 P1 SQL 附件）

| P2 表 | 字段与不变量 |
| --- | --- |
| `world_blueprint_releases` | PK `(work_id,blueprint_id,blueprint_sha256)`，`UNIQUE(work_id,blueprint_id,blueprint_revision)`；`graph_version` 外键到封存图，Go 核对图的 `work_id/world_key`（P2 试点 `world_key=blueprint_id`）和 `source_sha256`。`schema_version/blueprint_revision` 对应原始 JSON 的 `schemaVersion/metadata.revision`。`package_manifest` 固定每项 `relative_path,sha256,bytes,media_type,object_key`，含 `blueprint.json`、蓝图 `assets[]` 列出的所有资产，以及 `readerSnapshot` 非 null 时的 `reader-passages.json`。`content_review_ref/rights_review_ref/approved_at` 绑定该包、审核人和审核时点；首次上线事务只填写一次 `first_published_at`，必要时可永久设置 `revoked_at` 禁用该包，但不改对象字节或审批所指摘要。 |
| `world_blueprint_heads` | PK `(work_id,blueprint_id)`；可空 `blueprint_sha256` 用同范围复合 FK 指包；`generation bigint` 从首次插入的 1 单调递增；`updated_at,updated_by` 由数据库时钟与运营上下文记账。未有头行是 generation `"0"`；撤下后保留行和新 generation，空值不算发布。 |
| `world_blueprint_head_ops` | PK `(work_id,blueprint_id,operation_id)`；`operation_id` 来自请求的 `Idempotency-Key`。保存 `request_sha256`、`action`、旧和新 SHA/代次、`operator`、`created_at`。成功回执和 CAS 在同一事务提交。 |

对象先写私有内容地址、按 SHA-256 回读校验，确认类型、许可和严格依赖闭包；对象存储不提供公开或长期签名直链。发布或回滚时，切头事务重新解析当前同版 `published_worlds` 与 P1 清单、核对旧章段和锚仍公开且摘要相同、审批确指候选摘要且仍有效。撤下不依赖来源可用或旧审批仍有效。查 head 状态与按预期代次更新必须同一事务：首发只允许 `expected_generation="0"` 时写入，使用 `INSERT … ON CONFLICT DO NOTHING RETURNING generation`；已有行按 `(work_id,blueprint_id,generation)` 条件 `UPDATE … SET generation=generation+1,… RETURNING generation`。重复操作先检查成功回执，同键同请求返回原回执（即使之后换版），并发重试在冲突事务回滚后重新读取回执。同键不同请求报 `idempotency_conflict`。没有原回执且 CAS 零行报 `head_conflict`；A→B→A 也不能被旧请求覆盖。`publish` 只选从未上线的批准包并同事务设置首次发布时间；`rollback` 只选本范围已上线过且**仍**满足当前来源/授权、未撤销的非当前包；`withdraw` 只清当前非空指针，不删旧包，也不回滚旧读者库。若 P2 的授权管理另行撤销具体包且它仍是当前头，须同事务清头；错误不动 head。P2 每次读在一个一致快照内核对当前头、当前源和有效权利，不能仅依赖切头时的一次检查。旧阅读发布器不参与 CAS；如果其在验证后又改了源，下一次请求不对外读过期包。已授权的在途响应不承诺被追溯撤回。

### P2 拟议 HTTP（P1 不注册）

公共前缀 `R = /api/v1/knowledge/worlds/:work/blueprints/:blueprintId`，`A = /api/v1/admin/knowledge/worlds/:work/blueprints/:blueprintId/head`。`:work` 是已定义的 Gin 参数名和 edition slug；`:blueprintId` 同 P1 world key 词法；`:sha256` 与 `:assetFile` 分别严格匹配 `^[0-9a-f]{64}$` 与 `^[0-9a-f]{64}\.json$`（Gin 写 `:assetFile`，不要注册为 `:sha256.json`）。无 query 参数、无 Range；公开不需登录，只有已批准启用且当前有效的 head 才可读。运营认证、TLS、`no-store` 和 `401` 空正文沿 P1；P2 再检查运营身份的目标作品范围和发布权限，权限不足返回 `403`。

| Method | 路径 | 输入 / 响应 |
| --- | --- | --- |
| `GET` | `R` | 当前可读 head；`200` 为以下 head JSON。把 `world_blueprint_heads.blueprint_sha256` 连接 `world_blueprint_releases`，不暴露内部 graph UUID、审核凭据或对象存储路径。无公开头为 `404`。 |
| `GET` | `R/releases/:sha256/blueprint.json` | `:sha256` 是 `blueprint_sha256`；`200` 原始 UTF-8 JSON 文件，无 HTTP 包装，不重序列化。使用 [Blueprint v1 样本](contract/naruto-pilot.json) 作为成功体形状示例，该样本本身未获准公开。 |
| `GET` | `R/releases/:sha256/assets/:assetFile` | `:assetFile` 是 manifest 的 `assets/<对象 SHA>.json` 文件名，按完整路径查已批准 manifest。`200` 原始 JSON（`folio-primitives/1`），形状见 [试点几何样本](contract/assets/e5fdd22eed1a0a2157b62a404fcfdf36eb18e410c55aeeab5017b6eb05216b76.json)。资产 SHA 不等于包 SHA；不能拿另一包的可用哈希绕开权限。 |
| `GET` | `R/releases/:sha256/reader-passages.json` | 仅当本包的 manifest 含此项且明确批准再分发才提供。`200` 原字节，形状见 [读者节选样本](contract/reader-passages.json)。`sourceSnapshot.path` 是私有验收端的仓库相对路径，不据此开放任意 `apps/` 或 `docs/` 文件。 |
| `GET` | `A` | 返回 `200 {generation,blueprint_sha256}`，未建头 `{"generation":"0","blueprint_sha256":null}`；已撤下则为非零 generation 与 null。按已登记的 `work_worlds` 解析，允许运营查询已下线 Work 的头。 |
| `PUT` | `A` | 必填 `Idempotency-Key: <UUID>`，JSON `{action,expected_generation,blueprint_sha256}`；`action=publish\|rollback\|withdraw`，`blueprint_sha256` 仅 `withdraw` 可且必须为 null。成功 `200 {generation,blueprint_sha256}`；冲突时 `409`，重新读取当前 head 再决定，不盲重试。 |

公共 head 示例 `GET /api/v1/knowledge/worlds/naruto-tv-2002/blueprints/konoha-bell-trial` → `200`。下例摘要与批准状态为协议示例，不是试点已上线证明：

```json
{
  "api_schema_version":"1.0.0",
  "work_id":"50b18142-62a8-48e9-a12e-c1ce5dc492d7",
  "edition_slug":"naruto-tv-2002",
  "blueprint_id":"konoha-bell-trial",
  "blueprint_schema_version":"1.0.0",
  "blueprint_revision":2,
  "blueprint_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "blueprint_href":"/api/v1/knowledge/worlds/naruto-tv-2002/blueprints/konoha-bell-trial/releases/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/blueprint.json"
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

**缓存与撤销。** head 与所有错误 `Cache-Control: no-store`。三个对象端点先确认 `:sha256` **恰为当前可读 head**、路径在该包清单内，再从私有存储取回并在发送前校验对象字节数与 SHA；成功 `Content-Type: application/json; charset=utf-8`、`Cache-Control: public, no-cache, must-revalidate`、`ETag: "sha256-<所取文件的摘要>"`。同一路径固定字节，禁透明重压缩/改写以保强 ETag 与内容哈希。校验及授权通过后才评估 `If-None-Match`，匹配返回无体 `304`；不得开启 `immutable`、`stale-if-error`、离线 Service Worker 兜底或 CDN 跳过回源校验。撤下、源不符、切版后旧 SHA 或某资产不再获准，下一次 GET（含 `If-None-Match`）返回 `404`，不是 `304`；无法撤回客户端已经保存的副本。head 与对象之间若遇切版，客户端重取 head 一次，不混用两版字节，失败回原图文。包本身包含已批准范围内全部故事状态；标明剧透范围后再进入，不把客户端切片当作服务器访问隔离。

**版本和错误。** 公共 head 的 `api_schema_version` 与蓝图的 `blueprint_schema_version` 独立；P2 试点只放行已支持的 Blueprint `1.0.0` 及 `folio-primitives/1`，未知版本不得上头，客户端不识别时回图文。运营 `generation` 是十进制 bigint 字符串，不是蓝图修订号。错误沿 P1 的 JSON 形状：`400 invalid_request`（路径、JSON 或 expected_generation 不合规）、`401`（只对运营）、`403 forbidden`（运营缺作品范围或操作权限）、`404 not_found`（无可读头、对象/包不存在或不属于该 Work/路径；不区分隐藏原因）、`409 head_conflict`（CAS 零行且无回执）、`409 idempotency_conflict`（同键不同请求）、`409 source_changed`（切头时源投影已不同）、`413 payload_too_large`（PUT 体超过 8 KiB）、`415 unsupported_media_type`、`422 release_ineligible`（动作与头/历史不符、审批无效、未知 schema/资产格式，或目标已撤销）、`503 unavailable`（DB/存储不可用或清单所列对象缺失/损坏；告警，禁止改送其他包）。所有这些均是 P2 拟议，不是本次业务变更；P1 不创建 P2 表、不挂这些路由、不部署 CDN。

## 5. 获准实施后的验收

- 对照基线的木叶第 4/5 集：同一地点两事件；第 4 集切片中没有分饭边、参与者绑定或午饭引文，第 5 集能分别返回给、收的证据。分饭回 `#passage-shared-lunch`；「通过」仅从 `episode-4` 读章级证据，不能借午饭锚。
- 在隔离测试库覆盖基础章、独立扩展、同名异版、假锚、错误块、已编辑/撤选的来源变化、集缺口、候选与已公开的差异；验证同长度文本变化也使预检摘要失效。测试图 FK、谓词方向、同集证据、无引用、漏封存、封存后写入与并发同键。
- HTTP 覆盖运营鉴权与不缓存、同键回放、不同请求冲突、不支持 schema、越界和空切片；未授权或无 P2 时不暴露图谱。新增契约不改变旧章节、场景回跳、静态 HTML/SEO 或 iOS 入口。
- P2 单独验收：并发首发仅一胜、旧 generation 不能覆盖回退、缺包/互串 SHA 拒绝；撤下或原段失效后带旧 ETag 也必须 `404`；回退只能到仍获准且来源一致的历史包；操作前后旧读者头、回跳和 sitemap 不变。

本次只核对基线源码、历史试点记录与规范文本；没有接库、没有执行 SQL 或迁移、没有改动公开 API 和业务配置。
