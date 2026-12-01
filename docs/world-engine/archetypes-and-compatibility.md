# 世界原型、风格与协议兼容性

**P0.5.1 是设计修订，不是发布。** v1 Schema、木叶包和实验封套字节保持不变。当前离线证据只有 Village（材质换色）和合成 Palace（嵌套地点、同集换场、逐态道具）；没有证据表明现有夹具已能更换建筑几何、验证第二部真实作品，或覆盖全部空间类型。[现行 Blueprint v1 与 P2A 草案](world-blueprint-spec.md)

## 制作与读取的责任

| 层 | 持有什么，不持有什么 |
| --- | --- |
| World Archetype（空间原型） | 定义地点角色、空间组成、归属/连通规则与所需能力，例如「建筑入口可跳转至房间」。不指定朝代、色板、屋檐造型、角色身份或正典事实。 |
| [World Style Profile（风格配置）](world-style-profile.md) | 定义艺术方向、材质、环境和镜头约束，并规定地点角色采用何种建筑造型及占地上限。可同原型换风格，也可跨原型复用适用配置；不改地点归属、导航、剧透门或回跳。 |
| Asset Kit（资产套件） | 提供模型、材质、LOD 和动画数据；实际对象使用内容地址，清单钉住格式、原始字节摘要、依赖与许可凭证。使用方按目标用途复核权利；夹具的 `prototype-only` 不能公开分发。风格引用模型并不授予许可。 |
| Resolved Blueprint（已解算蓝图） | 装配器验来源、原型、风格和套件后，冻结引擎无关的地点、路网、绝对位姿、观察态、出处、回跳及实际呈现参数；只有产生的包和经验证的资产闭包交给运行时。 |
| Runtime（解释器） | 只按已解算蓝图、当前 `stateId` 与已支持能力投影目录、镜头和画面。不得按 `workSlug`、原型名或风格名选择私有装配路径；作品标识用于版本身份、路由链接和权限核对。 |

### 原型最小输入（P2A 提案）

`{schemaVersion:"1.0.0",id,requiresCapabilities[],slots[],links[]}`：`slots[] = {id,parentSlotId,nodeType,required}`，声明归属与必选角色；`links[] = {fromSlotId,toSlotId,mode,bidirectional}`，声明两槽都绑定时需要的导航边。P2A 每槽至多绑定一个已有 `locationId`，必选槽恰好一个，不限制额外地点；每个绑定地点只占一槽。只使用 `walk`（示意连线）和 `jump`（切焦点）；制作能力先取 `nested-locations/1`、`walk-focus/1`、`jump-focus/1`、`indoor-label/1` 的所需子集。未知必需能力、槽类型或不满足归属/路线，装配失败，不把缺口留给渲染器。风格以槽 ID 匹配，不用作品 slug 选模型。上述输入与校验规则均未落地。

## 现有 v1 能力

| 问题 | 实际支持 | 边界与依据 |
| --- | --- | --- |
| 一种地点模板能换外观吗？ | `metadata.visualStyle` 存一条 `CREATIVE` 标签。地点可通过 `assetId + kitKey` 选用不同的静态模型。 | 标签本身不换色。v1 无模板分派或配色变体字段。木叶 Three 原型读取套件颜色，另有固定的村落布景和天气逻辑。[schema](contract/world-blueprint.schema.json#L120) · [Three 试点](prototype/village.js) |
| 区域、庭院、建筑和房间能嵌套吗？ | `parentId` 支持多级归属，`interior` 可标记房间。`routes` 另行定义 `walk`、`jump` 和双向通行。验证器逐态检查可见地点从根可达。 | `parentId` 不创建路线或局部坐标系。`position` 是绝对世界米。室外无统一标记，室内节点也只表示地点类型。门洞、遮挡、楼层切换和碰撞需要额外的空间或显示能力。[基线执行约定](world-blueprint-spec.md#4-场景与时间的执行约定) · [验证器](contract/validate.cjs#L159) |
| 同一地点和同一集能换人物站位吗？ | 时间键是 `timeStates[].id`。前态集数可与当前态相等。`placements` 每态是一份完整的角色站位快照，每人至多一次。 | 坐标是地点绝对 XYZ 加世界米 `offset`，不受地点旋转或缩放影响。地点的 `firstEpisode` 门槛按集生效。逐态 `eventIds` 和 `hotspots[].stateIds` 可区分同集的阅读入口。人物外观仍取角色上的静态 `assetId + kitKey`，逐态服装未覆盖。[验证器](contract/validate.cjs#L195) · [schema](contract/world-blueprint.schema.json#L406) |
| 道具和资产能复用吗？ | 可把木桩做成可导航地标，或用确定性散布生成装饰。相同资产字节可跨地点、角色或蓝图复用，模型用套件内 `kitKey` 选取。 | 地标随 `firstEpisode` 显示，同集的下一态不会单独隐藏它。散布没有状态选择。v1 的放置项只引用角色。v1 校验原语套件路径、原始字节 SHA-256、模型、材质和两级 LOD。受支持的地形为平面。[木桩与散布基线](world-blueprint-spec.md#5-资产包和确定性放置) · [验证器](contract/validate.cjs#L124) |
| 换作品和绑定来源有何关系？ | 保持 `workId`、版本、分集映射、断言分类和回跳约束。验证器读取固定的 `folio-episode-plan/1` 形状并校验本地快照。 | Palace 走同一适配器校验一份合成输入。该证据只覆盖本地文件结构、引用闭包与可重放的站位。真实第二部作品的取证、权利、发布和浏览器验收仍待验证。[基线身份与来源](world-blueprint-spec.md#2-四种身份不能混用) · [合成分集计划](contract/archetypes/palace-episode-plan.json) |

## 实验封套

封套独立于 v1 文件。检查器先按原版规则校验蓝图及其来源、资产，再核对封套的 `baseSha256` 与蓝图原始字节。封套缺席时，直接读取原 v1 包。现有 schema 是封闭对象，只有实验检查器读取这些增量字段。[封套数据](contract/archetypes/fixtures.json) · [离线检查](contract/archetypes/check.cjs)

| 实验字段 | 读取约定 |
| --- | --- |
| `envelopeVersion`、`baseSha256` | `folio-archetype-study/1` 与原始蓝图文件的 SHA-256。检查器拒绝未知封套版本和摘要不符。 |
| `archetype`、`classification` | 原型标签与固定值 `CREATIVE`。既有的地点、角色、分集和作品 ID 仍由 v1 蓝图给出。 |
| `styles[].{id,label,materialColors}` | 选一个样式，以 `assetId → 材质键 → sRGB #RRGGBB` 覆盖套件色值。无覆盖的材质沿用原值。共享同一材质键的原语会一起换色，包括角色棋子。资产和地形、位置、时间、回跳数据来自原蓝图。 |
| `scenes[].{locationId,environment}` | 可给已有地点标记 `indoor` 或 `outdoor`。每个地点至多一项，缺省表示未标注。场景直接用 `locationId`，归属树和路网仍使用 v1。 |
| `propPlacements[].{stateId,id,locationId,assetId,kitKey,offset}` | 按 `stateId` 读完整道具快照，缺行即该态没有此道具，既有道具可在另一态用同一 `id` 换位置。同态 `id` 唯一。位置是地点绝对 XYZ 加世界米 `offset`，固定朝向 0°、缩放 1。检查器验证状态、地点可见性、模型引用和两级 LOD 包围盒。 |

封套当前只提供配色、环境标记和独立摆件。手持挂点、道具交互、容器和房间内部的镜头行为仍待另行验证。要保留阅读入口，仍用已有热点和 `storyLink`。

### 降级与迁移

- 旧版读取器直接使用原 v1 蓝图和套件。样式回到原套件颜色，室内外只保留 v1 已有的 `interior` 节点类型，逐态装饰道具省略。地点、路线、人物、热点与回跳都从 v1 读取。需在任一状态提供的阅读入口要放在 v1 热点中。
- 实验检查器遇到未知封套版本、摘要不符或引用断裂时整份拒绝。若采用封套的读取器要降级，先独立校验 v1 再显示基础视图，由同一状态继续阅读。基础文件或必要资产读取失败时，可以用已知有效的文字目录或原图文入口。
- 实验封套不是运行时的正式协议。其字段的毕业取舍、迁移以及旧客户端退路见 [P2A 最小契约](world-blueprint-spec.md#7-p2a-最小契约提案)。

## Village、Palace、Space 映射（P2A 提案）

同一装配器消费 `slotId → locationId` 绑定；同一地点树和路网结构可用不同风格。下表是样本绑定，不是协议原型枚举，不能据此宣称支持所有世界。

| 原型 | 地点角色 → 现有/候选 ID | 空间规则、最小能力与证据 |
| --- | --- | --- |
| Village | `root → village`、`street → village-lane`、`landmark → training-ground`；`academy`、`lookout` 以及演习场下的 `lunch-post` 保留独立地点 ID。 | 根下可有街巷和地标，以 `walk` 连通；具体走向沿用输入路网，地点按集门控。`bells` 与 `lunch` 各重建自己的站位和热点。已验证木叶 v1、两份颜色覆盖；几何风格需另验。 |
| Palace | `root → palace`、`entry → gate`、`court → courtyard`、`building → medicine-hall`、`room → pharmacy`。宫门与前院归根；建筑归前院，房间归建筑。 | 路网独立为 `palace ↔ gate ↔ courtyard ↔ medicine-hall`（`walk`），再 `medicine-hall ↔ pharmacy`（`jump`）；室内标签不创建门洞。`dawn/noon/dusk` 同为第 1 集，`signpost` 在暮态消失。只验证合成数据和 Node 解释结果。 |
| Space | 候选 `root → station`、`hub → hub-deck`、`module → observation-module`；后两者归同一站点根。 | 单个右手米制坐标域，用 `jump` 从站点切到中枢、从中枢切到观测舱，可用 `indoor` 标舱内。候选仅适合固定舱段示意；v1/P2A 继承的平面若被显示，只能作创作展台底面，不是物理地面。无 fixture，不承诺轨道、真空、零重力、舱门或多尺度。 |

City、School、Nature 仍是选题，不占 P2A schema 枚举，也不承诺流式城市、多层校园或物理地形。

## 可重复证据

从仓库根目录运行，复用根依赖中的 Ajv 8。命令只读取仓库文件，无网络、数据库或 GPU 依赖。

```sh
node docs/world-engine/contract/validate.cjs
node --test docs/world-engine/contract/validate.test.cjs docs/world-engine/contract/archetypes/check.cjs
```

原版试点应报 6 地点、6 人物、3 事件、2 时间态、13 散布实例。合跑应有 45 项通过，其中基线 40 项、实验 5 项。宫廷蓝图放在实验目录，检查器调用原版 `validate` 时显式使用 `contract/` 作为资产根，以复用同一份套件原件。[宫廷 v1 输入](contract/archetypes/palace-v1.json) · [检查入口](contract/archetypes/check.cjs)

| 样例 | 可观察结果 |
| --- | --- |
| 木叶，第 4 / 5 集 | 「暖木刻」和「青瓷色」在同一个村落模型上产生不同的屋顶与地表色。卡卡西始终在 `training-ground`，位置由 `[18,0,-7]` 变为 `[18,0,-5]`。第 4 集隐藏木桩地点及午饭热点，回切可复现早态。第 5 集午饭回址仍是 `/work/naruto-tv-2002/chapter/kakashis-decision#passage-shared-lunch`。 |
| 水镜宫，第 1 集的晨 / 午 / 暮 | 归属链为水镜宫 → 前院 → 药阁 → 药房。独立的双向导航边从水镜宫经宫门、前院、药阁入口到药房。两条解释路径逐态核对完整层级、路线和室内外标记。值守人从前院 `[11,0,2]` 移到药房 `[17,1,10]`，随后在药房移到 `[14,1,11]`。房间旋转 90°，站位偏移仍按世界轴相加。删除通往药阁或药房的边都会被原版验证器拒绝。 |
| 宫廷道具与套件复用 | 同一个 `signpost` 在晨、午分别出现于前院、药房，暮态移除，回晨恢复。它复用木叶的 `post`，药房复用木叶学校的 `academy`，两份蓝图引用同一资产摘要。把标杆表示成接通路线的 v1 `landmark` 时，同一集的三态都能看到它。 |
| 失败样例 | v1 拒绝新增道具、室内外和逐态模型字段。实验检查拒绝未知封套版本、错摘要、坏引用、重复同态道具、越界及把第 5 集地点上的道具放入第 4 集。 |

**两条解释路径**分别从原始输入读取数据。地点目录按可见地点分组，给出平面 XZ、出场、道具、热点与文章入口。空间清单按状态装配，解出绝对 XYZ、模型、原语的米制尺寸和生效材质色。检查只在断言时把空间清单折回目录结构，对拍地点、归属、路线、室内外、角色和道具 ID、热点与事件 ID、断言及证据引用、旗标和逐字相同的回跳。具体坐标、配色覆盖和切回早态另有断言。两条解释都在 Node 中运行，实际绘制、拾取、播放、设备性能和引擎迁移收益仍待验证。[离线检查](contract/archetypes/check.cjs) · [运行时验证目标](runtime-technology-evaluation.md#放行预算与试验矩阵)

**出处与发布。** 木叶的事实等级、证据与回跳沿用既有蓝图。宫廷的分集计划、作品 UUID、slug、章节与锚点全是合成值；`example.invalid` 只是满足 v1 字段形状，本地不访问它。宫廷的 `DERIVED` 只引用合成计划里的地点名，布局、站位、道具、室内外和配色均为 `CREATIVE`，送审预检按预期拒绝。两份夹具表明现有 v1 已能表达嵌套与同集时间态，独立封套足以试验少量显示增量。真实第二部作品和真实渲染适配器的运行结果，才能验证生产与迁移范围。[路线图](world-engine-roadmap.md#从木叶手帖到第二个世界以验收门槛推进)

## P2A 未来验收

落地时新增下列离线回归入口；**现在不存在，不计入现有 45 项**。它应直接调用同一通用装配器和语义/空间解释入口，不以手写对照 JSON 代替装配，不访问公网或 GPU：

```sh
node --test docs/world-engine/contract/archetypes/p2a.test.cjs
```

- **正例 `geometry-style`：** 同一份 Village 来源、原型、槽绑定、seed、地点位姿和故事数据，分别解算「坡顶出檐」「平顶叠层」两份 Profile，并登记两套模型的内容地址及样本许可。两者使用同一色板、环境和相机约束。选中同一地点 `academy`（试验可给该现有地点加可选 `school` 槽），按模型原点对齐，以同一侧向正交轮廓分别比 `lod0` 和 `lod1`：按两者合并包围盒的上半部取 X–Y 画框，沿 Z 轴投射，256 × 256 网格各取像素中心是否射中几何；忽略颜色/材质/标签，不单独缩放任一模型。每档轮廓异或像素数 / 并集像素数须 ≥ 10%，空并集失败。现有 `woodcut/celadon` 配色（或其等价迁移输入）作为反例须得 0%，不能通过几何门。换摘要、模型键、相机或套件名称本身不算换几何。
- **风格成片对照：** 在几何单因素验收之外，用同一份已批准图及两套完整 Profile 编译两包。分别检查选中的建筑资产、有效环境值及 `overview/place/story` 的取景参数；用相同视口和目标渲染两张画面，核对主要建筑轮廓、前后景构图和氛围变化。画面证据在共用渲染入口可用时采集，P2A 先保留可复算的资产、环境与镜头输出。
- **语义不变量：** 分别跑 `bells → lunch → bells` 和 Palace 的 `dawn → noon → dusk → dawn`；目录与空间独立投影按态对拍地点/路网、出场、热点、旗标、证据及逐字回跳；两种 Village 风格在这些字段完全相同。原始位置与热点坐标不变，第 4 集无午饭热点；宫廷第 1 集按 `stateId` 解算，`signpost` 在晨午换位、暮态消失、回晨恢复。两次独立装配同一输入得到同一规范摘要。
- **无 `workSlug` 特判：** 同一入口混跑上述三个候选包（两份 Village 风格、一份 Palace），再把两个来源 fixture 的 work UUID、worldSlug 同步重签成未见过的合成身份，连同 edition slug、本地来源映射和预期章段前缀一并改，保留各自场景输入。重跑后去掉声明的身份与链接前缀差异，逐态投影必须一致。另审通用装配器及适配器：作品标识只准用于身份、授权、链接或索引，不参与场景、风格、时态分派；按原型名/风格名跳进私有渲染器同样失败。只通过改名测试而代码仍有此类分支，不算通过。
- **拒绝与降级：** 另造未知必需能力、错误 Kit 摘要、未来地点的摆件和同集旁支事件污染；都不得当作正确结果。按[兼容性决策](world-blueprint-spec.md#7-p2a-最小契约提案)复跑旧 v1 与经验证的目录退路。真实浏览器绘制、点击、性能和授权上线另行验收，不由此离线回归签收。
