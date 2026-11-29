# 世界知识图谱：把「这一幕谁在哪里」存进 PostgreSQL

**设计提案，未实施。** 世界图谱应当是现有作品知识库之上的一层：给定作品发行版、可探索世界、已发布图版和故事时间，返回有依据的实体、状态和关系，并能回到对应集或原段。没有证据时返回「未知」。不能从「第 5 集两人都出场」推出「两人在这一幕同处演习场」，更不能用地图上的摆放证明这一点。

本文保留目标关系模型。P1 实施范围以[五表 DDL 草案与运营 HTTP](p1-storage-api.md)为准，先冻结来源、封存地点与同幕参与断言，再按集读回证据。蓝图、发布头和读者路由分期实现。[P1–P5 实施计划](implementation-plan.md)。

## 一、已有的身份和发布边界

以下是仓库行为，不是拟建表。本文按[迁移注册表](../../database/migrations/migrate.go)所列至 `069.sql` 的代码核对，未查询任何运行库。

| 已有数据 | 实际身份与用途 | 设计必须保留什么 |
| --- | --- | --- |
| 作品目录 | `works.id` 是 canonical UUID。`knowledge_source_records` 以 `(source_id,record_key)` 区分来源记录，当前行随同步更新；不可把它当历史快照。`work_sources` 的 provider + ID 可参与判同，并非全库强唯一键。 | 同名、译名、同年、相同角色名只产生候选；有矛盾的供应商 ID 不自动合并。沿用已有 pin、rejection 和有审计的治理，不为建图重编号。见[归并与投影](../../apps/api/internal/repository/queries/knowledge/queries.queries)、[治理](../knowledge-base.md)。 |
| 发行版与世界修订 | TV 版、续作、电影可对应不同 Work。`work_worlds` 以 `work_id` 为主键，`slug` 唯一，`edition` 是展示文字；`(work_id,version_id)` 指向 `world_releases`。后者的 `version_id` **也是** `knowledge_source_versions.id`，是导入修订，不是另一部发行版。 | 此处「作品版本」指已核对媒介、年份、provider 的 Work。已有《星际牛仔》选择器要求活跃 1998 TV、Bangumi subject 253 唯一。`importWorld` 在同一事务写图并切指针；不另建第二张作品表。[导入代码](../../apps/api/internal/service/knowledge/world_import.go) · [FindTVEdition / SaveWorld](../../apps/api/internal/repository/queries/knowledge/world_import.queries) |
| 版本内的阅读图 | `work_characters`、`work_chapters`、`work_scenes` 都以 `(v,slug)` 为键；`work_settings` 以 `(v,name)` 为键。`chapter_blocks(v,chapter,key)` 是段落锚点。场景外键同时锁住所在章段、地点、证据。`scene_appearances` 必须对应同章的 `chapter_appearances`；故事线章节有自己的位置。 | 不把 slug、`external_id`、地点名提升为全局身份，不以段落序号重生锚点。保留 Work UUID、世界/子项 slug、书签与回跳链接。[基线 006–007](../../database/migrations/init.sql#L138) |
| 证据、增量与定稿 | `world_evidence(v,key)` 存 `uri/locator/digest`；`research_runs` 按 topic、v、policy、attempt 保存 documents/claims；`edition_reader_*` 有版本展示文案及入选图。`scope_acceptances` 冻结范围、研究运行、正文和选图，`scope_heads.latest` 和 `.published` 有别。增量章节、人物和场景还经 `published_extensions` 等公开视图，不全在基础表。 | 研究 ready、本地通过、正式站可见是三件事。读者端只认实际公开指针、连续已验收范围、未撤选图片及适用的已发布编辑稿；图谱不可把生产草稿直接送给读者。保留图片内容地址和摘要。[取证](../../apps/api/internal/repository/queries/knowledge/research.queries) · [验收](../../apps/api/internal/repository/queries/knowledge/acceptance.queries) · [正式包校验](../../apps/api/internal/repository/queries/release/queries.queries) · [公开读取](../../apps/api/internal/repository/queries/catalog/worlds.queries) |

[分集构建流程](../知识库构建流程.md)说明既有五维验收；[实体身份评审](../Knowledge-Entity-Registry-Architecture.md)提出的全局 Registry、关系修订是方向，不是现有表。下文先用**世界内稳定身份**解决空间阅读，不以跨作品判同或新全文库作为上线条件。

## 二、目标关系模型

一个 Work 仍至多有一个 `work_worlds` 阅读入口，但可以有零至多个可探索 **World**（例如同版作品中分别建设村落和边境）。`wg_world` 是探索范围，不是系列、Work 或新发行版。每个图版固定一个 `w = world_id`、一个 `r = graph_version_id` 和一个 `v = world_releases.version_id`。**客户端的 `world_version` 对应 `r`，不是 `v`。** 演示蓝图中的字符串键在导入时按世界和种类解析；没有解析成功的键只在草稿内有意义，不伪装成数据库 UUID。

以下三幅 Mermaid ER 是同一个模型，按查阅任务分图；同名表为同一实体。`WG_` 前缀表示提案新增，其他节点为接入的既有表。图一表示范围和审核，图二表示完整业务实体及边，图三表示证据与阅读锚点。`||` 为恰好一，`o|` 为零或一，`o{` 为零至多；多列键、互斥来源和跨行检查在图后给出。

### 图一：作品、图版与事实修订

```mermaid
erDiagram
    WORKS ||--o{ WORLD_RELEASES : "有导入修订"
    KNOWLEDGE_SOURCE_VERSIONS ||--o| WORLD_RELEASES : "固定来源版本"
    WORLD_RELEASES ||--o| WORK_WORLDS : "当前阅读指针"
    WORK_WORLDS ||--o{ WG_WORLD : "可选探索范围"
    WG_WORLD ||--o{ WG_VERSION : "拥有草稿或封存版"
    WORLD_RELEASES ||--o{ WG_VERSION : "固定同一作品修订"
    WG_VERSION o|--o{ WG_VERSION : "草稿以封存版为基线"
    WG_WORLD ||--o| WG_HEAD : "至多一个公开指针"
    WG_VERSION ||--o| WG_HEAD : "只指向本世界封存版"
    WG_WORLD ||--o{ WG_ITEM : "分配稳定身份"
    WG_ITEM ||--o{ WG_FACT : "各版的事实行"
    WG_VERSION ||--o{ WG_FACT : "隔离一次快照"
    WG_FACT ||--o{ WG_REVIEW : "记录逐条决定"
    WG_FACT ||--o{ WG_BASIS : "派生结果"
    WG_FACT ||--o{ WG_BASIS : "所依赖的前提"
    WG_WORLD {
        uuid world_id PK
        uuid work_id FK
        text world_key
    }
    WG_VERSION {
        uuid graph_version_id PK
        uuid world_id FK
        uuid work_id FK
        bigint v FK
        uuid base_version_id FK
        text phase
        bigint generation
        text manifest_digest
    }
    WG_HEAD {
        uuid world_id PK,FK
        uuid graph_version_id FK
        timestamptz published_at
    }
    WG_ITEM {
        uuid world_id PK,FK
        uuid item_id PK
        text kind
        text local_key
    }
    WG_FACT {
        uuid graph_version_id PK,FK
        uuid item_id PK,FK
        uuid world_id FK
        text origin_class
        text verification_status
        numeric confidence
        text content_digest
    }
    WG_BASIS {
        uuid graph_version_id PK,FK
        uuid result_id PK,FK
        uuid premise_id PK,FK
        text rule_version
    }
    WG_REVIEW {
        bigint decision_id PK
        uuid graph_version_id FK
        uuid item_id FK
        text content_digest
        text action
        text reviewer
        timestamptz decided_at
    }
```

### 图二：空间、状态、事件和边

```mermaid
erDiagram
    WG_FACT ||--o| WG_NODE : "节点载荷"
    WG_FACT ||--o| WG_RELATION : "边载荷"
    WG_NODE ||--o| WG_WORLD_ROOT : "探索世界根节点"
    WG_WORLD ||--o{ WG_WORLD_ROOT : "每个图版一个根"
    WG_NODE ||--o| WG_CHARACTER : "本版角色"
    WG_NODE ||--o| WG_REGION : "区域"
    WG_NODE ||--o| WG_LOCATION : "地点"
    WG_NODE ||--o| WG_STRUCTURE : "建筑或设施"
    WG_NODE ||--o| WG_OBJECT : "物件"
    WG_NODE ||--o| WG_CHARACTER_STATE : "某一人物状态"
    WG_CHARACTER ||--o{ WG_CHARACTER_STATE : "状态所属角色"
    WG_NODE ||--o| WG_EVENT : "事件"
    WG_NODE ||--o| WG_TIMELINE : "时间线"
    WG_NODE ||--o{ WG_RELATION : "起点 source"
    WG_NODE ||--o{ WG_RELATION : "终点 target"
    WG_PREDICATE ||--o{ WG_RELATION : "允许的方向和端点类型"
    WG_RELATION ||--o| WG_SPATIAL_RELATION : "空间边的限定值"
    WG_TIMELINE ||--o{ WG_VALID_TIME : "定义故事尺度"
    WG_FACT ||--o| WG_VALID_TIME : "一个有效区间或未定"
    WG_FACT ||--o{ WG_DISCLOSURE : "首次播出或后续发行"
    WG_VERSION ||--o{ WG_FRAME : "定义局部坐标系"
    WG_FRAME o|--o{ WG_SPATIAL_RELATION : "方位或度量参照"
    WG_FRAME ||--o{ WG_PLACEMENT : "使用同一单位和轴向"
    WG_NODE ||--o{ WG_PLACEMENT : "参考点"
    WG_SPATIAL_RELATION ||--o| WG_PLACEMENT : "布局陈述的几何"
```

| 拟建关系 | 关键列、主键与业务含义 |
| --- | --- |
| `wg_world / wg_version / wg_head` | `UNIQUE(work_id,world_key)`。图版设 `UNIQUE(world_id,r)`；`(world_id,work_id)` 引世界，`(work_id,v)` 引现有修订。`(world_id,base_version_id)` 必须指同世界封存版；无基线表示首稿。头指针按 `world_id` 唯一，复合 FK 指本世界的版。 |
| `wg_item / wg_fact` | 身份 `(w,item_id)` 不随图版改变，`UNIQUE(w,kind,local_key)` 仅用于导入定位；名称可重名。事实 PK `(r,item_id)`；用 `(w,r)`、`(w,item_id,kind)` 两个 FK 证明同世界、同类型。`wg_fact` 是节点与边共享的**版本行**，证据、审核、有效期只挂一次。每行在 `wg_node`、`wg_relation` 中恰有一种载荷，类型复合 FK 加封存时的完整性检查；种类不得原地改变。 |
| `wg_node` 及空间子表 | 节点 PK 均为 `(r,item_id)`。`wg_world_root(r,item_id,w)` 使用 `UNIQUE(r)` 与同世界复合 FK，把世界在该版的唯一根节点连回 `wg_world`；封存前必须有根。`wg_character` 是世界内角色，`Organization` 是剧情组织节点种类（无附加字段，不单独建表）。`Region(region_class)` 是可含多个地点的区域；`Location(place_class)` 是能承接事件的地点；`Structure(structure_class)` 是建筑/设施；`Object(object_class,mobility)` 是物件。一座建筑的位置可随故事变，故所属区域、持有人、安装位置不写死为身份列。分类值未知可空；这些子表的类型 FK 与父节点一致。 |
| `wg_character_state / wg_event / wg_timeline` | PK 同节点。状态有 `character_id,dimension,value_code`，同版 FK 限定主体是 Character；例如「小队归属」和「受伤状态」分别成行。位置用一条受证据限制的边。事件记录 `event_kind`，以 `participates_in / occurs_at / causes` 等关系连参与者、地点和后续事件；事件不是镜头或章节。时间线有 `axis_key,unit,branch`，同版键唯一，平行线不隐式对时。 |
| `wg_relation`（WorldRelation）及 `wg_predicate` | 每行 `(r,item_id,source_id,target_id,type,source_kind,target_kind)`；两端以 `(r,id,kind)` FK 到节点。`(type,source_kind,target_kind)` 引谓词表，定义方向、是否对称、是否容许自环、单值或多值。例：`member_of` 角色→组织、`occurs_at` 事件→地点；相邻是对称边，按端点 ID 排序只存一条。已知同章出场、场景归章直接投影旧图，不以推断边替代。 |
| `wg_spatial_relation`（SpatialRelation）、`wg_frame / wg_placement` | 空间边以同一边 PK 继承 `wg_relation`，用类型限定为 `inside / adjacent_to / north_of / connected_to / positioned_at` 等；可有 `frame_id,lower_bound,upper_bound,unit`。`wg_frame(r,frame_id)` 固定原点、单位、轴向、比例与参照种类。布局点 `wg_placement(r,relation_id,reference_node_id,frame_id,x,y,z)` 以 `(r,relation_id)` 为 PK；约束其参考点等于 `positioned_at` 的 target，frame 与边一致。这样「摆在此处」本身有来源分类，而不是给正典地点偷偷添加创作坐标。 |
| `wg_valid_time / wg_disclosure` | 第一张以 `(r,item_id)` 为 PK，带同版 timeline FK、`mode,span,precision`；区间不连续就拆为两条陈述。第二张以 `(r,item_id,release_key)` 为 PK，记录该版媒介/地区的一次 `release_window,precision`。多次发行不覆盖首播。 |

**边的最小读取合同：** `source, target, type, valid_time, evidence_ref[], confidence, verification_status, world_version`。前三项来自 `wg_relation`；有效期来自 `wg_valid_time`（无记录表示未知，而非永久）；`evidence_ref[]` 来自下图的逐条引用；置信度、审核状态来自 `wg_fact`，`world_version = r`。一条边可以有多个不同立场的证据。响应还须带 `origin_class`，否则读者无法区分剧情事实与探索布景。JSON 是这组行的导出格式，不是无外键的主存储。

### 图三：证据回查与版本内阅读定位

```mermaid
erDiagram
    WG_FACT ||--o{ WG_CITATION : "逐条举证"
    WG_EVIDENCE ||--o{ WG_CITATION : "可支持或反驳多条陈述"
    WORLD_RELEASES ||--o{ WG_EVIDENCE : "限定适用修订"
    WORLD_EVIDENCE o|--o{ WG_EVIDENCE : "版本内证据键"
    KNOWLEDGE_SOURCE_VERSIONS o|--o{ WG_EVIDENCE : "归档来源版本"
    KNOWLEDGE_SOURCE_RECORDS o|--o{ WG_EVIDENCE : "可选来源记录线索"
    RESEARCH_RUNS o|--o{ WG_EVIDENCE : "特定运行和文档定位"
    WG_FACT ||--o{ WG_ANCHOR : "出现在哪一版哪一段"
    WORK_CHARACTERS o|--o{ WG_ANCHOR : "角色键"
    WORK_SETTINGS o|--o{ WG_ANCHOR : "旧地点键"
    WORK_CHAPTERS o|--o{ WG_ANCHOR : "章节键"
    CHAPTER_BLOCKS o|--o{ WG_ANCHOR : "具体段落键"
    WORK_SCENES o|--o{ WG_ANCHOR : "场景键"
    SCOPE_ACCEPTANCES o|--o{ WG_ANCHOR : "冻结增量范围"
    WG_EVIDENCE {
        uuid evidence_id PK
        bigint v FK
        text source_kind
        text uri
        text locator
        text digest
        text access_class
    }
    WG_CITATION {
        uuid graph_version_id PK,FK
        uuid item_id PK,FK
        uuid evidence_id PK,FK
        text stance PK
    }
    WG_ANCHOR {
        uuid anchor_id PK
        uuid graph_version_id FK
        uuid item_id FK
        bigint v FK
        text anchor_kind
        bigint acceptance_id FK
        int episode_no
        int beat_no
    }
```

`wg_anchor` 不是任意表名 + 字符串 ID。按 `anchor_kind` 只准选一组目标列：`(v,character_slug)`、`(v,setting_name)`、`(v,chapter_slug)`、`(v,chapter_slug,block_key)`、`(v,scene_slug)` 各有真实 FK；另一条路径是 `(v,acceptance_id)` 加冻结 `reader_copy` 中的章节/段落定位。应为被引用组合先声明唯一约束，未选目标不能半填。增量不一定有基础 `work_chapters` 行，不能为过外键伪造一行。发布校验器验证增量摘要、集号、返回地址和段落确实存在；只有章级来源便只返回章节，不捏造锚点。`episode_no/beat_no` 是这个叙述位置的排序信息，不是角色或事件的身份。

`wg_evidence` 是**不可变引用**，不再抓取一份来源系统。每行钉住适用的 `(work_id,v)`，摘要必须说明算法和对象（文档、捕获片段或归档），定位可为分集页句子、页码、时间码或 JSON 路径。按来源种类互斥选择：既有 `(v,key) → world_evidence`；`source_version_id + record_key` 定位完整来源归档（可附当前记录 ID 帮助反查，不把当前 `raw` 当历史）；`(v,run_id)` 加文档 ID/句段与摘要定位 `research_runs`；或不可变的原创设计稿/采集归档 URI、提交者和内容摘要。`episode_source_captures` 按 topic 更新，不能仅用 topic 当证据。导入时核对来源归属、媒介、集数范围和摘要。`wg_citation` 同时约束事实和证据的 `v` 一致；不能用别版引用碰巧相同的数字或标题通关。`stance` 至少区分支持、反证、仅作上下文；权限允许时才暴露原文，公开可只展示来源和定位。

## 三、身份、事实等级与审核

1. **局部身份优先。** 同版旧角色以 `(v,slug)` 联系到 `Character`；不同图修订复用稳定 `item_id`，每版独立审核映射。地点旧名只在 `(v,name)` 内解释。要跨 Work、重制版或平行世界展示同一角色，先走[实体登记建议](../Knowledge-Entity-Registry-Architecture.md)的 provider 命名空间、候选、反证和人工决定；显示为「另版对应」，不移动既有身份、不继承经历。现实演员/制作公司不能以同名变成剧情角色/组织。找不到唯一发行版就停在待核对，不把 `edition` 文本当 FK。
2. **等级描述来源，不是分数。** `CANON` 是可回到本发行版原作或授权材料的陈述；`DERIVED` 是可从明确前提重算的结果；`INFERRED` 是有线索但不唯一的解释；`CREATIVE` 是为体验创作的内容，如行走路径和屋顶颜色。`wg_basis(r,result_id,premise_id,rule_version)` 保存同版依赖、去重并禁止依赖环。采用二手回顾、存在模型回执或分数高，均不自动成为 CANON。不能把「木叶有演习场」的证据用在「校门向南 80 米」上。
3. **审核与出处正交。** `wg_fact` 建议 `verification_status ∈ {pending, verified, disputed, rejected}`，`confidence` 允许未知，否则在 `[0,1]`。`verified CREATIVE` 表示布景已获准使用，不表示正典。证据有分歧则保留互斥说法及反证，不取平均假装真实。`wg_review` 追加操作者、时间、理由、所审内容摘要和前一决定；草稿内容、引用或依赖变化即失去原审核。公开事实要求适用来源可复核或派生链可重放；公开创作仅进明确标记的创作层，推测默认不进正典查询。
4. **能反查影响，不改写过去。** 对 `wg_citation(evidence_id,r,item_id)`、依赖的前提端建索引。来源变更沿现有[来源复核标记](../../apps/api/internal/repository/queries/knowledge/source_review.queries)找出涉及的证据和派生状态，形成**新草稿**。撤回或权限变化时先隐藏受影响的公开项/暂停该图头，保留旧封存版与决定供授权复核，绝不静默换掉旧证据。

## 四、三个时间轴与空间判断

| 轴 | 键和比较规则 | 例子与禁用推断 |
| --- | --- | --- |
| **Story Time／故事时间** | 只在同版同条 `Timeline` 内比较。已知顺序可用离散刻度的半开 `int8range [from,to)`；一幕占一个 tick。区分区间、明示无界、未知、仅知相对先后。只知 `before/after` 时存有据的有向无环边，不编精确日期。 | 铃铛考验和分享午饭可为不同阶段；前一幕角色状态不自动延续到下一幕。互斥维度（如同一主体在同一精度下的唯一主位置）对已核定事实按 `(r,timeline,subject,dimension)` 禁止有效范围重叠。不同来源的争议先留草稿。 |
| **Release Time／现实发行时间** | `wg_disclosure` 记本发行版在指定地区/媒介的首播、出版或重映窗口；精度可为年、日，明确未知。年份窗口不是精确到元旦。 | 播出晚不代表剧情发生晚；`works.start_date` 是作品级信息，不给单集或事件自动填日期。 |
| **Episode Order／集内外叙事顺序** | 以该发行版集号、章、明确的段/镜头顺序比较；同一事件能有多个 `wg_anchor`。必要时保留来源集号与本版集号的对应，未核对不平移。 | 回忆可在后集才揭示；读者看到第几集是剧透上限，不是世界内时间。既有 `work_storyline_chapters.position` 是线内编排，不是全局剧情时间。 |

`captured_at`、审批时间、`wg_head.published_at` 是**系统审计时间**，不占上述任一轴。昼夜、光照、天气若是观看选项，只改渲染；原作明确「此时下雨」才建有时间和来源的状态。

**空间也有精度。** 区域包含、地点邻接、道路可通、方位、实际距离、屏幕坐标分别有不同谓词；`A adjacent_to B` 不推出「有路」或「可以步行」。同一故事切片的包含层次不能成环，路径可以成环。方位须指定参考系；距离须有单位、精度及依据；未知坐标为无记录，不默认为 `(0,0,0)`。非地球世界使用有单位的局部笛卡尔系；展览布局的归一化坐标不得标为米或经纬度。多尺度地图先按 Region → Location → Structure 查包含，再取该图版和切片的有效布局。无布局也可以从文字地点回到事件和章节。

**一条检索如何验真：**「2002 TV 版、本幕演习场有谁？」先定位该 Work 的当前 `v` 和获准探索的 `w`，再取 `wg_head` 的 `r`。只展开同 `r` 内、有效期覆盖当前故事点的 `occurs_at / participates_in`（或明确位置状态），并应用集号上限、可见性和等级过滤；通过 `wg_citation` 回查来源，再用 `wg_anchor` 回到本版可见正文。只有章级出场、另一个版本的位置或一份创作布局时，回答应是「本幕没有已核实的位置记录」，而不是「无人」；不得从外版或未来集数补齐角色。

## 五、隔离、发布与回退

- **草稿不占读者头。** `wg_version.phase` 仅取 `draft / sealed / abandoned`。可并行开多份草稿；完整快照包含自己的 `wg_fact` 和端点，禁止查询时用“最新行”拼接草稿与父版。基线可复制或按不可变内容寻址复用，读取语义必须相同。版本化内容只有草稿可写，用 `generation` 比较更新，过期编辑退回。封存版及全部子行拒绝 UPDATE/DELETE；修改须另起一版。生命周期事件与每条知识的核实状态是不同字段。
- **发布为一个 PostgreSQL 事务。** 锁定 `wg_world / wg_head` 及当前阅读指针，核对预期旧头、草稿 generation 和源 `v`；执行复合 FK、端点种类、范围、证据、锚点、权限、图包含/依赖无环检查，再计算并保存清单摘要、封存、切头。首发也锁世界行，避免两个空头抢占。失败不切头；相同请求与清单应幂等，旧基线的并发发布必须重审。简单条件用 CHECK/UNIQUE/FK，跨行覆盖、时间排斥及只准指向封存版由排斥约束、延迟约束触发器或锁内验收实现；不假称普通 FK 能验证审核状态。
- **两道公开门。** 新查询必须同时命中活跃 `published_worlds` 的 `(work_id,v)` 与当前 `wg_head(w,r)`，并复核每个受限锚点仍在原公开范围；找不到同版图便退回旧阅读，不兜底取历史 `v`。既有 `scope_heads` 或编辑头不能由图发布器修改。制作库和正式读者库若分离，传输冻结清单、对象摘要和发行版身份，接收端校验本地锚点/回执后再切图头，不将制作库自增行号单独当跨库身份。[正式投递与去重](../../apps/api/internal/repository/queries/release/receive.queries)
- **回退也受约束。** 只能在同世界、同当前源修订、受限内容仍公开且授权有效时把头切回先前封存版；否则移除探索入口，保留图文和审计记录。回滚新功能不回滚目录、编辑稿或已验收媒体。

## 六、建议迁移顺序（不执行 SQL）

| 阶段 | 建议动作 | 放行条件与退路 |
| --- | --- | --- |
| 0．建基线 | 选一个已确认的发行版和少量已发布集；记录路由、段落与图像摘要、出场/场景数量、公开范围。分别取基础世界与一个验收增量作样本。 | 人工能从每条样本回到同版来源；无基础行的扩展不当成丢失。同名续作、不明地点和无依据坐标设为负例。此阶段无迁移。 |
| 1．加表、离线回填 | 获批准后在 [GORM 注册表](../../database/migrations/migrate.go)后**追加**迁移，不编辑已应用账本。在隔离库按 `(work_id,v,源表,原复合键)` 幂等分批映射，保留冲突清单。先导身份、固定证据和锚点，再导陈述；版内导完才校验 FK。 | 比对空库、带旧数据和重复导入；跨世界端点、跨版证据、错集号均应失败。无法证明者留待审，不补虚构值。应用继续走旧查询。 |
| 2．私有图版影子读 | 先回放一个封存草案，逐条核对「地点 → 事件 → 角色 → 原段」和三轴查询，压测前后向边与引用反查；比较旧角色页/场景页结果。 | 两份草稿互不可见，旧图版可重放；来源变动可定位受影响陈述。连续集有缺口、锚点失效、选图撤回、倒叙、缺坐标均有测试。失败时停在私有影子读。 |
| 3．按世界启用 | 仅对通过验收、已有读取能力的一个世界启用图头；附带清单摘要和回退指针，观察空结果、错版、回跳与查询延迟。 | UUID、slug、原段、入选图地址/摘要与基线一致；并发切头只有预期的一次生效，重放不重复发布。失败关闭探索，不影响原阅读服务。第二种作品的复用验证通过后再扩范围。 |

## 七、什么时候才需要 PostGIS 或 Neo4j

| 技术 | 现在的默认方案 | 进入试验的触发条件与退出条件 |
| --- | --- | --- |
| **PostGIS** | 拓扑用有类型的边，少量点位用 `wg_frame` + 数值坐标。时间区间可直接用 PostgreSQL range/GiST，不因有地图就启用 GIS。 | 出现需要**精确多边形包含/相交、按距离最近邻或跨投影**的真实读者查询，且有足够已校准、有单位和授权的几何数据；用代表世界的负载比较普通索引与空间索引的正确率、p95、维护成本后再决定。先做可重建的几何投影，地球坐标声明真实 SRID，虚构局部坐标不能冒用 EPSG:4326。无精确几何或无收益即保留拓扑与点位。 |
| **Neo4j** | PostgreSQL 为唯一事实、证据、审核及发布指针库。`(r,type,source_id)` 和 `(r,type,target_id)` 双向索引，按世界、版、深度、扇出和时间约束做有界递归；常用邻域可物化。 | 多作品、多跳路径或图算法成为反复出现的需求，且正确加索引、限制扇出后的 PostgreSQL 在约定的数据量/并发下仍不能达到延迟目标，再做只读对照试验。仅从已发布清单按 `(w,r,item_id)` 幂等构建图投影；比较答案、权限、证据回链、撤回延迟、重建耗时和总成本。同步滞后就拒绝该版/回 PostgreSQL，不从 Neo4j 回写、不双主。没有可测收益不引入第二套数据库。 |
