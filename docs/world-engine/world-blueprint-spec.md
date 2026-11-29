# 世界蓝图 v1：同一份数据，两种观察时点

**蓝图是对特定作品版本的可回放阅读投影，不是新的剧情事实库。** 在第4集的演习场，读者可打开「两枚铃铛」返回对应原段，但不能看到第5集的木桩午饭。切到第5集，木桩子节点与分享午饭热点才出现。两次使用同一村落模型；不同的是可见证据、人物站位、可读事件和阅读标志。读者选择不会改变原作结局。

[完整 JSON Schema](contract/world-blueprint.schema.json) · [可直接读取的试点 JSON](contract/naruto-pilot.json) · [几何套件](contract/assets/e5fdd22eed1a0a2157b62a404fcfdf36eb18e410c55aeeab5017b6eb05216b76.json) · [离线校验器](contract/validate.cjs) · [回归测试](contract/validate.test.cjs)

P0.5.1 不改 v1 Schema、木叶包或实验封套字节。§1–6 记述当前 v1；[§7 的 P2A](#7-p2a-最小契约提案)是未实现的解算与兼容提案。Village 的现有证据是材质换色；Palace 是合成数据的地点嵌套、室内外与逐态道具，见[原型和兼容性试验](archetypes-and-compatibility.md)。

## 1. 先跑一次

仓库根目录、已按根锁文件安装 Node 依赖即可。工具复用现有 Ajv 8 的 `ajv/dist/2020`，不引入新包。无网络、数据库、模型或图形设备依赖；`--generate` 只写标准输出，不生成项目文件。

```sh
node docs/world-engine/contract/validate.cjs
node --test docs/world-engine/contract/validate.test.cjs
node docs/world-engine/contract/validate.cjs --generate
node docs/world-engine/contract/validate.cjs --publish-check  # 本试点预期拒绝，退出 1
```

第一条应报 **6 个地点、6 个人物、3 个事件、2 个时间态和 13 个生成实例**。结构以 Draft 2020-12 的封闭对象校验；所有嵌套字段（包括模型、动画、时间条件、效果）都有类型。`$defs/kit` 用于校验套件原件。脚本接着验证跨对象规则；未知版本、错集引用、摘要不符均退出非零。命令不会改应用、创建数据库行或移动发布指针。

## 2. 四种身份不能混用

| 概念 | JSON 字段及此例 | 持有者 / 语义 |
| --- | --- | --- |
| `world_id` | `metadata.id = konoha-bell-trial` | 本地蓝图系列，同一作品可以有多个主题沙盘；不是 Folio 的作品主键。 |
| `work_id` | `metadata.workId = 50b18142-62a8-48e9-a12e-c1ce5dc492d7` | `works.id`，整个作品目录中的 UUID；公开路由另取 `metadata.worldSlug = naruto-tv-2002`。 |
| `edition_id` | `metadata.edition.slug = naruto-tv-2002` | 本投影的版本选择键，不杜撰 edition UUID。匹配还要核对 `bangumi` + `3425`、`year=2002`、`label="2002 TV"` 和 `format=series`，不是同名就行。当前适配器要求 edition.slug 等于已绑定的 worldSlug。 |
| 上游读取切面 | `metadata.sourceVersionId = "10"`，`sourceWorldRevision = 1`，`episodes[].extensionId = "89"…"93"` | 前者是发布基础图的 `knowledge_source_versions.id`，不是发行年代或蓝图修订。后者是前五集已发布增量的本地库标识；不同库需重新解析，不能据字符串跨库 JOIN。数据库 bigint ID 用十进制字符串传输。 |
| `world_version` | `metadata.revision = 1` | 本蓝图的不可变内容修订，独立于来源世界的 revision；文件原始字节 SHA-256 辨别具体产物。 |
| `schema_version` / `generator_version` | `schemaVersion = 1.0.0` / `generation.algorithm = sha256-grid-v1` | 字段契约与放置算法分别锁定。`sourceSnapshot.adapter` 和几何 `format` 也各有版本，不传引擎类名。 |
| `seed` / `visual_style` | `generation.seed = leaf-study-01` / `metadata.visualStyle.label = 木刻村落微缩沙盘` | 前者是确定性输入；后者是 `CREATIVE` 美术方向，不是动画制作设定或生成许可。 |

**映射到现有读模型。** [共享类型](../../packages/shared/knowledge.ts) 有 `WorldCard.work_id/slug/revision`、`CharacterCard.slug`、`SceneCard.place/chapter_slug`、`ChapterCard.episode`；`SceneDetail.return_to` 给 `block_key` 和 `href`，`ReadingBlock.key` 与 HTML 段落锚点不是同一个键。`WorldOverview.completed_scope` 可作已完成范围的读信号，但不能推出哪些事实可授权再发布。实际存储见 [迁移](../../database/migrations/init.sql) 和 [世界导入查询](../../apps/api/internal/repository/queries/knowledge/world_import.queries)：`work_worlds(work_id,version_id)` 选择 `world_releases`，`work_characters/work_chapters/work_scenes` 使用 `(v,slug)`，`work_settings` 使用 `(v,name)`，`chapter_blocks` 使用 `(v,chapter,key)`，`world_evidence` 使用 `(v,key)` 并存 `uri/locator/digest`。合并后的分集读模型也可来自 `published_extensions`，不能假定每个 slug 在基础图上都有一行。`relationships` 是蓝图内按证据提炼的关系，不是声称工作台已有关系数据。

[仓库试点分集计划](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json)保存版本、角色、章/场景 slug、地点文字、官方页地址。`sourceSnapshot` 锁定这份 JSON 的**原始字节**；`episodes[]` 为集号和读模型定位，`evidence[].pointer` 为指向该文件的 JSON Pointer。模板仅支持这一个已实现的适配器 `folio-episode-plan/1`，没有假称存在通用导出 API。作品 UUID 可复查[仓库选题记录](../growth/priority-works.md)，两个锚点见[仓库已读回记录](../growth/first-readers-program.md)。来源版本和增量 ID 为本试点核对值；离线脚本核对文件中的映射，不声称能证明实时数据库、官网正文或授权状态没有变动。

## 3. 什么是事实，什么只是布景

`claims[] = {kind,text,evidenceIds[]}` 对**单条断言**分类，不能给整张卡贴「官方」来覆盖推断。地点、人物、状态和事件的 `summary` 必须逐字等于同记录中的一条 claim，以免展示无出处的主要文案。同一组 claims 可以混用不同等级。

| kind | 判断与例子 | 校验 |
| --- | --- | --- |
| `CANON` | 目标版本的直接官方叙述。例如[第4集英文简介](https://naruto-official.com/en/anime/naruto1/list/01_228)明确三人同队、卡卡西是老师并提出考验。只认已核对的句子，不推导名额。 | 至少一个 `kind=official` 的证据，URL 必须等于本集计划登记的官页，locator 说明语言和句位。 |
| `DERIVED` | 从库内材料整理、无需提出新解释：两枚铃铛、木桩边分享午饭、三人通过。它们由相应集的计划、分段记录支持，不因为有官网链接就升级为官方逐句陈述。 | 至少一个证据，且在该记录可读集数之内。 |
| `INFERRED` | 从多段材料提出可讨论的读法：把递饭和铃铛并读，考验从个人输赢转向照顾同伴。[第5集英文简介](https://naruto-official.com/en/anime/naruto1/list/01_229)提到 teamwork，但没有直接写递饭。 | 同样需要依据；编辑复核论证是否成立。 |
| `CREATIVE` | 回望台、米制坐标、村内路线、道具形状、人物布置、颜色动画、阅读效果和散布都是为了阅读。即使木桩存在，也不能据此宣称它距村中心 32 米。 | 创作断言不填事实证据；专属布景字段固定 `staging` 或 `classification = CREATIVE`。 |

**试点的可复核原段。** [已发布读者段落的最小节选](contract/reader-passages.json)由本地 Gin 的 `/api/v1/knowledge/worlds/naruto-tv-2002/chapters/{chapterSlug}` 实读提取，来自 `reader_passages`，不是候选分镜或制作提示。蓝图 `readerSnapshot` 钉住这份文件的字节摘要；`kind=reader` 的证据使用 `/passages/N` 指向它，其他证据仍在 `sourceSnapshot` 解析。四条分别是第4集 `episode-3`（铃铛）、第5集 `episode-2`（木桩）、`episode-3`（递饭）、`episode-4`（通过）。事件详情沿 `claims[].evidenceIds → evidence[].pointer` 显示 `quote`、章/段与 `href`，不自行拼锚点。`paragraphSha256` 是完整 `text` 的 UTF-8 摘要，**不是节选本身的摘要**；登记时核对 `text.includes(quote)` 与 anchors，发布前从当前读模型重复该比对。离线脚本只重算节选包自身摘要，不声称由一句节选能重算完整原文。已发布的站内引导词仍为 `DERIVED`，不是官网原文。

资产权利不是事实等级。套件是自制通用几何，没有官方图片、角色模型或原声音频；**不等于拥有火影 IP 的公开改编权**。输入计划里有原图 URL，不得因其存在就下载或展示。

## 4. 场景与时间的执行约定

| 契约区 | 如何读取 |
| --- | --- |
| `space` | 右手坐标、米、+Y 向上；XZ 是平面，范围是闭区间 AABB。样例 X `[-42,42]`、Y `[-3,24]`、Z `[-32,32]`；`terrain` 是覆盖该 XZ 范围的平面。地形高度为整数米，便于不同语言生成相同记录。 |
| `locations` | 既是地理节点也是可渲染场景节点。`nodeType` 可取 region/district/site/interior/landmark；唯一根，`parentId` 只表示归属。`position` **绝对世界米**，不能再加父节点位置；`rotationY` 按右手绕 +Y 转，`scale` 是正的统一倍数。`assetId + kitKey` 解析模型。真实地点以 `sourcePlace` 精确匹配版本内 `place`；创作点或未分列的子节点为 `null`。 |
| `routes` | `from → to` 为导航边；`bidirectional=true` 可以回走。`walk` 沿示意直线，`jump` 仅切换焦点，不宣称有真实地理路径。路线允许环，和地点父子树不同。两端都可见时才显示；在每个时间态，所有可见节点须从根可达。 |
| `characters` / `relationships` | 角色引用作品内 slug，而不是新建一个全站「鸣人」。`initialLocationId` 应与初态 placements 一致，未知或档案角色写 `null`。`idle` 是可摆放棋子，`archive` 只读资料、不进入现场。`from/to/predicate` 是定向人物关系，事实等级在该边的 claims 上。 |
| `timeStates` | 每项以 `episode` 指定观察上限，`afterStateId` 引用前态，`initialStateId` 指根。`placements` 是**完整快照而非增量**，每人最多一次；人物世界坐标 = 节点的绝对坐标 + offset（世界米，不跟随节点旋转）。`eventIds` 是该态新增的阅读事件，`flags` 是它们依序全部结算后的阅读标志。第4集和第5集各摆四个棋子；伊鲁卡和木叶丸只出现在前情档案。 |
| `events` | `episode/stateId/locationId/characterIds` 确定时空、出场与阅读来源。`atMs` 是态内展示时间下限，不是动画时间码；`trigger=inspect` 等待查看，`after` 在条件达成且时间到达后才触发。`requiresEventIds` 与 `requiresFlags` 均为 AND。唯一效果 `addFlag` 是本地集合幂等写入，**只改变阅读记录**，不移动数据库发布指针、不生成新的原作事件。 |
| `hotspots` / `storyLink` | `stateIds` 白名单与位置共同控制可见性。`radiusMeters` 为交互半径，触屏点按/键盘列表是等价入口，不要求角色走到热点。`open-event` 必须在同态同地解析事件；`inspect-place` 不带 eventId。故事 href 仅允许当前世界章节的相对路径，必须与声明的章和 anchor 精确一致。没有验证过的锚点就回到章节，不能编一个空跳。 |

**两种读取操作不同。** 直接切换时间态作回顾时，以该态完整快照重建，结算祖先态并按 `eventIds` 顺序重放当前态；播放模式从祖先已结算集开始，按 `atMs` 非降序及数组顺序逐项解锁，不用帧数或异步资源到达顺序决定剧情。条件不满足不能强行推进。用户回退到早态，应重建早态的旗标、热点和实体集合，不能把未来态的饭盒、路线、人物文案或结论留在画面。未选中的时间态标题可另作带剧透提示的跳转目录。`placements` 是读者选择的呈现站位，不是事件发生时的空间实测；第5集回顾可同时读木桩和演习场两个场面。

### 试点定位清单

| 本地地点 id | 节点/坐标 `(x,z)` 米 | 来源边界 |
| --- | --- | --- |
| `village` | 根区域 `(0,0)` | 第3集 place「木叶村」；村落中心形状为创作。 |
| `academy` | 学校 `(-25,-13)` | 第1集 place「木叶忍者学校」。 |
| `village-lane` | 村路 `(-13,12)` | 第2集 place「木叶村的小路」。 |
| `training-ground` | 演习场 `(18,-5)` | 第4/5集 place「木叶演习场」，不擅自编号。 |
| `lunch-post` | 演习场子节点 `(31,7)` | 第5集场面有木桩；不是独立数据库地名。 |
| `lookout` | 阅读台 `(5,24)` | 完全创作，不设上游地理引用。 |

`bells` → `two-bells` → [第4集铃铛原段](https://www.folio.example/work/naruto-tv-2002/chapter/survival-test#passage-two-bells)。`lunch` → `shared-lunch` → [第5集午饭原段](https://www.folio.example/work/naruto-tv-2002/chapter/kakashis-decision#passage-shared-lunch)；`team-accepted` → [第5集章节](https://www.folio.example/work/naruto-tv-2002/chapter/kakashis-decision)，不把午饭插图的锚点冒充判定通过的原段。供渲染器显示的 `label/summary` 均为中文。

## 5. 资产包和确定性放置

资产 URL 相对于蓝图文件所在目录。只读取本地 `assets/<sha256>.json`；校验真实路径、字节数与完整字节 SHA-256，解析后再查格式、模型、材质和动画键。`dependencies` 是对 assets 内其他 id 的依赖，须无环，先装依赖；不同修订可以引用同一内容地址。校验器拒绝缺失资源；展示端如果中途缺资源，用地点/人物的可访问文字标签和热点导航降级，不能伪造成功或换成任意网络素材。

`folio-primitives/1` 定义的是几何数据而非脚本。`models[kitKey].lod0/lod1` 各是一组 `{shape,center,size,material}`。`center` 为模型本地厘米，`size` 为 XYZ 轴**全尺寸**。box 为盒、sphere 为椭球，cylinder/cone 的高沿 Y（锥尖 +Y）；模型地面为 Y=0。套件有九种材质，`materials[key].color` 为 sRGB `#RRGGBB`，光照不是事实。章节图、地名不依赖纹理。单位先除 100，再缩放/旋转/平移；近景用 `lod0`，镜头到原点的距离 ≥ `assets[].lodSwitchMeters`（此例 35m）用 `lod1`，事件和点击区域不因 LOD 切换消失。`animations` 的 `translationY` 为棋子整组向上呼吸：`amplitudeCm * (1-cos(2π*t/periodMs))/2`，启用减少动态效果时取 0；动画从不影响逻辑坐标、集数或哈希。当前只支持基础原语与平地，不声称能加载 GLB、骨骼、声音、精细地形或物理碰撞。若后续支持 GLB，应有带 MIME、LOD 文件与贴图内容地址、包围盒、骨骼/片段名称和授权来源的新格式及校验器，而不是在 v1 中塞引擎对象或远程脚本。

**`sha256-grid-v1` 算法**（13 棵树只复用一个 `tree` 模型）：

1. 规则按 `id` 的 ASCII 字节升序处理，每条取 `i=0..count-1`。哈希输入为 `seed + '/' + ruleId + '/' + i的无前导零十进制` 的 UTF-8 字节；无 BOM、换行或尾分隔符。
2. SHA-256 前16字节依次取四个无符号大端 32 位整数 `a,b,c,d`。`x=minX+a%(maxX-minX+1)`，`z=minZ+b%(maxZ-minZ+1)`，闭区间整数米。`y=terrain.height`，`yaw=c%360`（度），`scalePct=80+d%41`。不使用浮点伪随机、时间、线程顺序或默认语言排序。v1 不做随机重抽/避障；预留阅读区靠作者选散布矩形。
3. 每项按固定顺序写数组 `[ruleId,i,assetId,kitKey,x,y,z,yaw,scalePct]`。结果为二维 JSON 数组，ASCII 无空格无换行，整数用十进制；再取 SHA-256 与 `expectedSha256` 比较。输出是逻辑摆放清单，非跨 GPU 像素一致性保证。

对照首项为 `["north-trees",0,"village-kit","tree",30,0,-21,282,109]`，13 项合计 `47ce1890e906918d29474f6832d85c3d8c0179643cff60ba0dea13df4cb9077b`。`--generate` 返回确切的被哈希字节。预制模型原件哈希与摆放清单哈希分开。全局最多 8192 个散布实例；校验器检查各 LOD 每个部件的变换包围盒及棋子最大动画位移，不靠渲染截图判断是否出界。

## 6. 迁移和发布门槛

**修订不是覆盖。** 命令 `node docs/world-engine/contract/validate.cjs 新目录/蓝图.json --previous 旧目录/蓝图.json` 分别从两个包的目录读取资产并验证，再比较同一 `workId/worldSlug/edition`、蓝图 id、相邻 revision 及 `review.previousSha256`。保留旧 id、章/场景 slug、既有 anchor、事件回跳、来源人物/地名；范围可扩，不可静默裁剪。旧资产 URL 和旧文件单独保存；新模型字节必须使用新地址。编辑空白也会得到新的**文件**摘要，不能用解析后重新序列化的 JSON 冒充前版。需要删键或换 edition 时，另起蓝图系列，不重用旧标识。

**契约迁移**和**内容修订**是两件事。v1 没有已发行的旧 schema 转换器；未知 schema、生成算法或资源格式一律拒读，不自动补默认值。未来引入 v2 时保留旧 schema、验证器与不可变包；写显式 `v1 → v2` 纯数据变换（先验证旧版，再变换，校验新版；稳定键与阅读链接逐一比对，两次从同一旧输入得到同一新文件）。迁移报告列新增/废弃字段、受影响节点、旧/新摘要及降级途径；不兼容的客户端继续读旧包。不得修改内容哈希指向的旧字节。

**发布边界。** `draft → candidate` 只表示可以送审。`--publish-check` 要求已锁定基础版本、资产许可允许再分发、作品权利已核验、内容和权利审核都有凭证引用，以及非首版提供可验证的前版。试点的 `prototype-only` 与空审核凭证是有意设置，预检必须失败。即使预检通过，也不代表凭证真实或已经发布：实际服务须重读当前已发布范围与来源快照、核对原作事实/剧透与权利凭证、确认前版摘要未变化；先上传不可变包并回读校验，最后用期望前版的条件更新原子切换**蓝图**指针。任何步骤失败都保留旧包；回滚切回上次已核准摘要，不去覆盖原始读者库。本次无蓝图发布表、无外网发布、无数据库写入。

**校验能判什么。** Schema 负责形状与枚举；语义层负责唯一键、引用、版本/分集映射、四类 DAG（地点归属、事件前置、时间态继承、资产依赖）、逐态导航可达、人物站位、条件与效果结算、热点回跳、物料引用与内容摘要。负例覆盖同长篡改资产、未来集泄漏、阅读路径变化、断链迁移、禁止送审等。官方正文是否真支持一句台词、精确站位是否符合画面、模型授权与产品体验，仍须人工和应用验收；脚本不是事实裁判或授权签章。

## 7. P2A 最小契约提案

**兼容性决策：提议新封闭 schema `2.0.0`，不扩写 v1，也不把实验封套当生产扩展口。** P2A 指先验数据契约和离线装配的最小切片，不是 P2 全流程，不新建跨类型平台。若实施改用其他 schema 版本号，须在落地时重签测试与迁移契约。下列名称只描述候选协议，当前校验器仍只认 v1。

### 7.1 字段增量与实验毕业边界

评审提出的十一项职责沿用下表映射。运行时按这些字段读取一个已解算包，制作输入另留档。P2A 先验证相同故事在 Village 与 Palace 的最小空间表达，后续能力按独立夹具和版本门槛增加。

| 职责 | P2A 契约落点 |
| --- | --- |
| Metadata | `metadata`、`schemaVersion` 和 `build`，分别记录发行版、内容和装配身份。 |
| Geography | `space` 与 `locations` 锁定绝对米制坐标、范围、环境与可读地点。 |
| Spatial Graph | `locations[].parentId` 表示场景归属，`routes` 表示示意连通。证据化邻接独立按 WG 扩展。 |
| Scene Graph | `locations` 的位姿、资产引用与冻结 `generation.instances` 提供空间装配。 |
| State Graph | `timeStates` 的完整人物和摆件快照、前态、旗标及事件发现。环境外观由 `presentation` 给定。 |
| Story Graph | `events`、参与者、事件前置、断言与回跳。 |
| Interaction | `hotspots`、状态白名单、`routes` 和已有的阅读触发。 |
| Asset Manifest | `assets` 及 Kit 原件记录路径、摘要、依赖、两级 LOD、许可与已知动画。 |
| Style Profile | `build.styleProfile` 留制作输入摘要，模型选择和表现参数写入 `locations` 与 `presentation`。 |
| Generation | `build.assemblerVersion`、`generation` 的 seed、散布算法、冻结实例与摘要。 |
| Evidence | `claims/evidence`、来源快照和读者原段定位。 |

空间局部帧、楼层、门洞、挂点及逐态换装按 §7.3 延后，待 P5 或之后的真实样本出现需求时逐项立约验证。

保留 v1 的作品/定稿绑定、地点路网、角色、状态/故事与回跳字段，继承右手、+Y、绝对米制坐标及现有原语格式。P2A 只加如下封闭字段；除明确可空者外均有值，任一引用必须在包内闭合（`build` 的制作工件由生产留档，不是 Runtime 下载依赖）。

| 字段 | P2A 决议与旧数据投影 |
| --- | --- |
| `build = {assemblerVersion,archetype,styleProfile}` | 两个制作输入各以 `{id,schemaVersion,sha256}` 锁定；`styleProfile` 可为 `null`（如纯 v1 迁移）；`archetype` 必须显式提供经校验的制作记录。槽绑定、冻结输入与装配选项保存于制作清单并参与制作指纹。运行时只验固定封包契约，不按这些记录再解算。 |
| `requiredFeatures: string[]` | 无重复、按 ASCII 排序的能力 ID 列表；初始认 `scene-environment/1`、`state-props/1`、`resolved-style/1`。字段实际启用即须声明（分别为存在非空环境标签、任一态存在摆件、`presentation ≠ null`），不是用能力名绕过 schema 校验。P2A 不定义任意拓展字段或通配能力。 |
| `locations[].environment: null \| "indoor" \| "outdoor"` | 实验 `scenes[]` 只毕业这一个环境字段；地点仍用同一 `locationId`，`null` 为未知，不从 `nodeType=interior` 自动推导。P2A 没有第二套 Scene ID、场景树或渲染根。 |
| `timeStates[].props[] = {id,locationId,assetId,kitKey,offset}` | 实验 `propPlacements` 按 `stateId` 分组为每态完整自由摆件快照。空数组表示无摆件；`id` 同态唯一、同一摆件跨态复用该 ID，按地点绝对 XYZ 加世界米 `offset:[x,y,z]`。固定朝向 0°、缩放 1；不带脚本、交互、挂点或父从关系。校验逐态地点可见、模型存在及两个 LOD 的包围盒。布局属于 `CREATIVE`。 |
| `presentation: null \| {materialColors,environments,camera}` | 实验 `styles[]` **整个列表不毕业**。装配时选一份 [Profile](world-style-profile.md)，将建筑模型选择烘进 `locations[].{assetId,kitKey}`，并写生效的材质覆盖、环境和镜头数值（若覆盖环境，空的室内/外预先填成默认环境）。未覆写时沿用套件材质或通用环境/镜头；仅换色的迁移允许 `environments` 和 `camera` 均为 `null`。不能运行时读配置、按名称换色或选择模型。 |
| `generation.instances[]` | 冻结 v1 `--generate` 的逻辑摆放行；原 `algorithm/seed/rules/expectedSha256` 保留以在装配验收时重算和比对。Runtime 可直接实例化已验行，不重新求布局或依赖 RNG、资源到达顺序。 |

**资产只宣告必要信息。** `assets[].{id,format,path,sha256,bytes,dependencies,lodSwitchMeters,license,origin,classification}` 沿用 v1；仅允许 `folio-primitives/1`（厘米制原语、双 LOD 和静止/垂直轻动现有格式）。在 P2A 制作登记中，每一 Kit 清单及其作为依赖的对象按原始字节 SHA-256 锁定；可送审的素材必须留归属、用途和可查许可凭证，与目标环境的作品授权一起再次核验。未知格式或损坏对象不能用网络素材替补。LOD 切换或合法低档不得消除语义热点、改变摆件/人物显隐或改变阅读记录；若必要空间能力/资源不可用，只读已验证的同态目录/2D 或可信原图文，不临时拿另一版本素材拼装。装配验收检查两档包围盒及动画最大位移；运行时可选已验证近档或远档，不增加细粒度 LOD 协议。

### 7.2 State Graph 与 Story Graph

这两张图是已解算数据的两个视角，不是另增两块顶层 JSON、另一份原作事实库或 P1 图数据库。

| 视角 | 节点与边 | 版本边界与读取规则 |
| --- | --- | --- |
| State Graph（读者观察态） | `initialStateId`、`timeStates[].{id,afterStateId,episode,placements,props,eventIds,flags}`；`afterStateId` 构成单根无环前态继承树，可有同集旁支。 | 主键 `stateId`，`episode` 仅为发行版内的证据/剧透上界，沿前态链非降序而非唯一键。逐态重建完整人物、道具快照和热点白名单；不能从前一画面继承站位、道具或旁支旗标。`locations[].firstEpisode` 仍是地点的集级门槛，P2A 不新增同集地点/路线显隐。 |
| Story Graph（有据的叙事与可读事件） | `events[].{id,stateId,episode,requiresEventIds,requiresFlags,effects,storyLink}`、`claims`/`evidence`；人物关系和出处仍引用同版身份。 | `stateId` 是展示归属，不等于事件身份或原作绝对时间。先核同版证据和发布范围，再依当前态祖先链及有序 `eventIds` 投影；当前地点热点仍要求同态。前置仅能来自祖先或同态靠前事件，不从同集旁支补齐。只支持幂等本地 `addFlag`；不改变故事结局、定稿或发布头。 |

**同集例。** Palace `dawn → noon → dusk` 三态均为第 1 集。午态药房有值守人、标杆和药房记事；暮态值守人仍在药房但站位改变，标杆和午态专属热点消失；从暮回晨不携带午态细节。若扩展两个同集旁支，互不共享事件或旗标，除非共同祖先已结算。State Graph 的边表述观察顺序；Story Graph 的前置边表述展示条件，均不得自动当作原作事件因果。

### 7.3 暂不毕业的空间与演绎能力

以下是后续试验的边界，不预留万能字段，也不把设计选项列成 P2A 的支持承诺：

- **局部变换。** `parentId` 只表归属；地点世界位姿存绝对 `position/rotationY/scale`，角色/道具 offset 不跟随地点旋转。套件部件仍是本地厘米、先转米再作模型变换。制作工具日后可试 `frameId + localTransform`，仅在明确参考帧、单位、旋转顺序和变换单向组合可跨语言复现时烘焙成世界位姿；不得把宫廷房间的既有绝对偏移当局部向量再次旋转。若运行时确需层级局部帧，另发有明确能力门和迁移向量的契约，不改 `position` 的含义。
- **楼层、门与相机。** P2A 房间用 `indoor` 和 `jump` 示意；Y 高度不同不等于已有楼层、门洞或可走楼梯。以后若有证据，可分开试验楼层归属、门连接的两个端点及逐态通行，并测试回层、遮挡、2D 等价导航；不把房间归属当作通行或碰撞。镜头只从已解算目标和通用参数取景。
- **道具插槽、服装与动画。** P2A 摆件是自由放置，不支持手持、容器或门控效果。未来挂点须由具体 Kit 版本提供具名位置/朝向，逐态显式绑定宿主、模型和槽，缺槽不落到原点；先证实换装后的槽兼容和可访问降级。角色仍使用固定模型和 `behavior.animation`，不新增逐态换装、骨架、动画混合或步行模拟。以后若试逐态服装/片段，按资产摘要验证模型/绑定和动画许可及静态姿势退路；任何动画进度不得支配叙事条件。

### 7.4 版本、迁移与回滚

| 变更对象 | 锁定和升版规则 |
| --- | --- |
| Archetype / Profile | 分别锁 `{id,schemaVersion,sha256}`。改布局规则或艺术约束须产生新内容摘要；只改值不改字段解码可留 schema 版本，封闭形状或既有字段语义变化须升各自的 schema 版本并显式迁移。替换制作输入发新蓝图候选，不热更新旧包。 |
| Asset Kit 与对象 | 锁格式版本、清单/对象字节 SHA-256、实际依赖和权利。改字节用新地址；改变码流、单位、模型/LOD 契约须新格式或单独能力；不能用同名模型键替换已封存对象。 |
| Blueprint、空间/呈现及两张图 | `schemaVersion` 版本化解码和语义；改绝对/局部坐标、可见性、事件/旗标、既有字段含义或封闭字段形状即须新可识别 schema。新必需功能须有明确能力 ID/版本并被读取器支持。`metadata.revision` 只编号同系列不可变内容修订，不代替 schema、能力版本、算法或发布代数。 |
| 装配、散布与出处适配 | 分别锁 `build.assemblerVersion`、`generation.algorithm`、`sourceSnapshot.adapter`；同版本不换算法或默认值。源输入切面、读者快照、依赖字节、seed 和装配输入都锁定；候选记录的时钟、机器/库路径、运行时/GPU 不进入规范化摘要。 |
| 发行版、来源快照、发布指针 | 钉住 `workId/worldSlug/edition` 的完整复合身份、`sourceVersionId/sourceWorldRevision`、同版 `sourceSnapshot/readerSnapshot` 字节 SHA、逐集 `extensionId` 与实际章/景/段定位。库内 ID 跨环境不可直连，接收端重核对同版 UUID、发行版映射、批准范围、章段和正文摘要。换 edition 不叫迁移，另起系列；定稿切面变化走独立内容修订/复审，不能混入纯协议转换。公开 head 的目标包摘要与 CAS 代数另计，不改既有 Reader head。 |

**读取挑战。** v1 读取器继续读取已验证、有权且仍适用的独立 v1 包；绝不把 v2 当 v1 忽略字段。新读取器先认包版本再核必需能力；任一未知版本/必需能力均拒绝解释新包，不尝试猜默认值或抽出未验证目录。仅能选同身份、同受众、同已知状态的独立已验证降级包/目录；状态不可对应或授权无效时用独立可信的章节/作品入口，不泄漏新包标题和内容。对已理解语义但无 GPU、资产临时失败的情况，可在同包内保留已验证的同态目录。未知必需能力是协议不明，不等于少一张贴图。

**确定性转换。** 先用原版规则校验原始 v1、全部 Kit 及存在的封套，核 `baseSha256`；再锁 v1 字节、封套字节或明确缺席、制作原型/选定 Profile 或显式无、槽绑定、装配器/迁移器版本和分配好的修订号。纯转换按地点归并环境、按态分组摆件，不推断新事实、门、楼层或服装；现有配色只有在明确选择并登记为 Profile 时转换，未选则不猜。原样投影摆件/站位，烘焙散布与呈现参数；无资料不伪造出处、授权或精确镜头。写固定排序与 RFC 8785 (JCS) 规范字节，禁止重复 JSON 键；对无序集合按稳定 ASCII ID（复合键逐列）排序，保留 `eventIds` 等有序列表及原 `--generate` 行规则。两次同输入应得到同版规范字节与摘要。迁移报告须列转换器、输入/输出版本与摘要、跨态稳定键和逐字回跳比对、显隐/旗标差异（对纯转换应不变）、丢失的实验表现、整套资产闭包和验证结果。换几何风格是之后的受审内容变更，不伪装成无损协议转换。

**回滚不倒写。** 保留上次核准读者包、能解释它的版本及完整资产。兼容迁移先以隔离方式验证新旧包、旧读取器退路和回章，发布方才可用当前 head 对应的期望公开代数做 CAS 切头；`review.previousSha256` 仍指系列相邻冻结修订，不等于 CAS 期望值。回滚重新核当时仍可公开的同版来源、权利和资产，CAS 回上一个可读全包；若不合资格就撤掉探索头回原图文。不得覆盖原资产、跳过并发 head，或倒写章节/证据。此处不实施迁移、发版或生产索引。验收输入和命令见[几何风格与共用路径](archetypes-and-compatibility.md#p2a-未来验收)。
