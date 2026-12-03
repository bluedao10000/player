# Folio World Engine · P0.5.1 验收追溯矩阵

评审基线 `d3f943018d2001fc4c461f5cd25ed9797ea39825`。本轮已重新运行离线试点和浏览器，未执行隔离库 DDL、真实发布、真机或模型评测。下表的「放行」是相应阶段未来的交付条件。[实施顺序](implementation-plan.md) · [工程测试](p0.5-engineering-spec.md#七套测试与放行证据)

## 从事实到读者行为

| 需求 / 阶段 | 存储与 API | Blueprint | 组件或输出 | 放行证据与当前状态 |
| --- | --- | --- | --- | --- |
| 同一发行版、真实章段与身份稳定 · P1 | `wg_versions` 的来源复合 FK、`source_manifest`、`source_sha256`；`P1-SOURCE` 与 `P1-SEAL` | `metadata.workId/worldSlug/edition`、`sourceSnapshot`、`readerSnapshot` | 运营预检；`data.server.ts` 接收已核对身份 | `P1-PRE-REGISTER`、`DB-ROOT-*`、`SRC-PROJECTION`、`SRC-BIND`。旧锚被删、同长改正文、同名异版均拒绝；合并基础与已发布增量。当前有历史读回与冻结夹具，隔离库待验。[P1 合同](p1-storage-api.md) |
| 证据闭包、封存与冲突审计 · P1 | 五表 `wg_*`、同版端点和引用 FK、`graph_sha256`、封存人/时间、图外 `conflict_id`；`P1-SLICE` | `claims/evidence`；被搁置的名额断言缺席 | 内部运营读回；读者出处按断言显示 | `DB-ENTITY/FACT-*/EVIDENCE/CITATION/CLOSURE/SEAL/IMMUTABLE`、`REVIEW-CONFLICT`、`P1-IDEMPOTENCY/HTTP`。正例能还原同址两幕和给/收饭者；名册、候选、争议名额与超集数据均隔离。库约束和 API 待验。[P1 约束](p1-storage-api.md#5-获准实施后的验收) |
| 关系扩展 · P1 后续 | P1 固定 `occurs_at/participates_in`。新谓词另评审方向、基数、时态、证据和兼容 | `parentId` 表归属，`routes` 表导航，布景标 `CREATIVE` | 2D 与 3D 共享可达路径 | `DOMAIN-*`、同名分版、同章多地及地点合并反例。包含环、时序环、相邻冒充相通、共现冒充因果须分别验证。词表扩展待实现。[规则](p1-storage-api.md#领域案例与关系扩展) |
| 确定性装配与几何风格 · P2A | 消费选定封存图；无新增 HTTP 或写库 | `build`、`presentation`、resolved 模型引用、`generation.instances`、资产 SHA 闭包 | Go 离线编译、独立语义解释器、固定镜头对照 | 同输入、打乱无语义字段顺序均复算相同摘要。两种村落 Profile 的主要建筑两级 LOD 投影轮廓差异各 ≥10%，纯换色对照为 0%。以同镜头隔离几何效果，另比较环境和取景实际变化；故事语义逐项一致。宫廷验证嵌套和跨空间通行。当前已过 v1 向量和材质/宫廷夹具，v2 编译与几何对照待验。[模板验收](archetypes-and-compatibility.md#p2a-未来验收) |
| 空间、时态与兼容 · P2A/P3 | 证据集号仅限可披露范围；试点 1–5 集 | `timeStates[].afterStateId/placements/props/eventIds`、`events[].storyLink`、`requiredFeatures`、`hotspots[].stateIds` | `state.ts`、`reader.tsx`、`fallback.tsx`、`view.tsx` | v1 按旧字节读取；v2/未知必需能力走独立可信退路。宫廷可逐态增删摆件，导航与父树分离。直达同集旁支无未来事件，切回早态无残留。v1 与旁支反例已过，v2 转换和兼容待验。[协议演进](world-blueprint-spec.md#7-p2a-最小契约提案) |
| 恢复、预算与人工验收 · P2B | `runKey/stepKey/attemptKey/callId`、Go 运行/回执、Pi Durable；按 `callId` 预留、结算 | 候选引用固定图、Profile、Kit 与资源；报告绑定最终摘要 | `worldproduction`、`world-production.ts`、运营审核记录 | 假模型和故障点覆盖并发、租约、取消、未知扣费、重复回执；真实质量按下节评测。生产代码和模型待验。[生产测试](p0.5-engineering-spec.md#七套测试与放行证据) |
| 独立发布、授权复验与撤回 · P2B/P4 | `world_blueprint_releases/heads/head_ops`；`P2B-HEAD/BLUEPRINT/ASSET/PASSAGES/ADMIN-*` | schema、资产原字节、内容与权利审核绑定、回章闭包 | 运维切换与读回、`data.server.ts`、受控 `assets.ts` | `P2B-CAS/SCHEMA/RAW`、同代竞争、重放、ABA、过期许可、旧 SHA 带 ETag、丢对象、无回退版。当前有 HTTP 夹具和 v1 预检拒绝证据，真实切头待验。[发布合同](p1-storage-api.md#p2b-拟议-httpp1-不注册) |
| 直达 HTML、SEO、无 JS 与正文章节 · P3.1 | 隔离网关 → Reader API → 已批准 head；无 head 回原站入口 | 可见阅读投影与真实 `storyLink.href` | `/work/:work/explore`、Reader HTML、`reader.tsx`、`fallback.tsx` | 独立签收 GET/HEAD 状态、HTML、canonical、robots、sitemap、旧页对拍与无 JS 直达。原型只有本地静态无 JS 入口，隔离部署待验。[P3.1 门槛](p0.5-engineering-spec.md#p31-html-与-seo-放行) |
| 三维、手机预算与 iOS 容器 · P3.2/P4 | API 与 2D 共用，无新增数据写入 | 同地点/人物/事件/原段 ID；确认状态后才读取关联资产 | `scene/camera/assets/interaction`、`view.tsx`、`fallback.tsx`、Folio WKWebView | Chromium/WebKit 原型通过。正式桌面 Chromium/Safari、iOS Safari/WKWebView、移动 H5 低档及真机内存/帧时待验。拒绝与丢失 GPU 后同态读回，退出回收。[设备与测法](p0.5-engineering-spec.md#设备与测法) |
| 第二作品与复用 · P5 | 独立发行版、图和 head；费用按执行回执关联 | 同一协议新增作品输入；合法旧包可重放 | 同套 Go、Pi 与 H5 入口 | P5 在实际第二作品重验来源隔离、室内外、道具换态、资产清单与制作成本。合成宫廷夹具已有，第二真实作品待验。[实施计划](implementation-plan.md#p5--第二作品验证) |

## 六个读者界面

2026-11-29 用独立原型实际渲染。两张图各含六页，按下表的完整哈希路由直达。Chromium 桌面为 1280×800，WebKit 手机尺寸为 390×844，均使用减弱动态效果。捕获时等待页面标题和 3D 投影出现，事件页核对主回章 href。截图只与当前原型对应，组件名指当前入口或拟建正式端。[桌面六页](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/world-engine/evidence/d3f9430-desktop.jpg) · [手机六页](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/world-engine/evidence/d3f9430-phone.jpg)

| 界面 / 路径 | 当前组件与可见状态 | 桌面和移动放行 |
| --- | --- | --- |
| 发现 `/#/discover` | `Discover` 展示木叶入口与图文作品 | 未发布、筛选为空与封面失败均保留可信阅读路径。桌面横幅、手机单列；纯图文未进入 Three。 |
| 入口 `/#/landing` | `Landing` 有发行版、入村、图文、两幕入口 | 主动作置首屏，晚态标剧透。深链恰打开作者给定 `stateId`，例外走安全回退。 |
| 互动 `/#/world/bells` | `Explore`，画幅、导航目录、天气和镜头；`fallback.tsx` 拟承接二维 | 目录与画面入口对等。键盘、触摸、丢 GPU、重试、切换旁支和原章链接回归通过。手机独立画幅和书页，常态目标 280 CSS px，紧凑兜底 220。 |
| 地点 `/#/world/bells/location/training-ground` | `Detail(location)` 有摘要、人物与事件，当前先列区域和人物 | 目标先显示环境与相关事件，再列人物、路径与来源。无证据或无出场有空态，早态不露晚态原段。 |
| 角色 `/#/world/bells/character/naruto` | `Detail(character)` 有本幕位置、阶段及档案链接，图中用棋子 | 目标页首为角色图或通用占位、姓名、阶段、本幕位置。档案角色仍可访问，保持原镜头且不进入场景。 |
| 事件 `/#/world/lunch/event/shared-lunch` | `Detail(event)` 有摘要、参与者、原段与回章；手机主动作在当前书页底缘 | 桌面目标为轻量叙事卡，手机独立书页的首组仍可读摘要、参与者与主回章动作。铃铛回 `#passage-two-bells`、午饭回 `#passage-shared-lunch`、通过回章节。浏览器返回恢复前一选择，关闭书页恢复焦点并保留取景；当前关闭会回全景。 |

[回归脚本](prototype/check.mjs) 本轮三种视口均过。午饭书页打开后，画幅约为 892×581、390×335、360×279 CSS px，书页分别约高 553、285、237 CSS px，画幅及书页无重叠。WebGL 拒绝、丢失与重试、改名状态、同集旁支及无 JS 图文入口均过。46 项离线/章段测试通过。Vite 报入口 JS 262.94 kB（gzip 83.22 kB），延迟村落模块 548.21 kB（gzip 145.43 kB）。体积取构建器输出的十进制 kB，实际网关传输、真机帧时和内存有各自的试发门。世界探索手帖仅保留产品位置。[体验规格](p0.5-experience-spec.md) · [性能预算](p0.5-engineering-spec.md#设备与测法)

## P2B 模型质量与资产经济性

### 固定样本与人工判定

预先冻结来源、允许输入、人工参考答案、权利可用的 Kit、费用上限和构建版本。初轮包括木叶两幕与带同集旁支的宫廷合成夹具，后续加独立真实第二作品并单列成绩。每类至少三次独立首次提交，使用相同范围、输入和配置，无跨次人工提示。人工编制的 P2A 结果作语义基线。两位审阅者各自标注，分歧裁定留依据；冻结的参考答案不进入模型输入。记录每例分子/分母、失败项和候选摘要，小样本用于试点放行。模型调用以明确授权为前提。

| 能力 | 取数与试点门槛（提案） |
| --- | --- |
| 识别地点 | 按发行版、稳定语义和出处位置匹配人工集合，一对一配对，别名由审阅人决定。分别算精确率 `正确地点 / 提议地点` 和召回率 `正确地点 / 参考地点`，均 ≥90%，两幕必需地点全部命中。虚构、重复和异版计错。 |
| 提议关系 | 按谓词、方向、角色、适用幕和出处评分，精确率 ≥90%。铃铛、分饭地点和给/收饭的关键关系必须覆盖。无支持、错集或跨版断言均无法进入定稿，记录来源或语义失败的具体项。 |
| 区别事实、推断和布景 | 逐条比四级标签及引用。禁止将争议名额、推断或创作作为已核事实；跨版、假引用、超范围任一项即失败。按类列混淆表与实际标签准确率。 |
| 选 Archetype 并规划空间 | 预先认可满足读者任务的可选 Archetype 与导航清单。首候选选中认可类型，所有必需地点可达，地点父环、穿越错误分区及同集旁支出场错误均为零。按固定路径核查入口、尺度、邻接/可达和至少一个同态读者回跳。 |
| 规划可复用资产 | 对照已批准 Kit 与必要模型清单；逐项记角色/用途、模型键、摘要、尺寸、LOD 及许可。必需槽位全部有合格模型或显式文字/低档退路。能从符合要求的既有模型取得的槽位至少 80% 选择复用。不存在许可或越界的对象不得进入最终包。 |
| 人工修正 | 记录从首提议到可装配候选的结构化变更，按实体、事实、布局节点、资产决策去重。`有意义的修正数 / 首提议与终稿上述条目 ID 并集` ≤20%，且每世界人工复核和修正 ≤60 分钟。新增、删除和换义都计；记录关键错误、复核时间与修正时间。依赖人工整案重写判失败。 |

任一硬错误先修流程或提示，再以原固定样本复测，并报告原结果。每例同时记准备、首次提议、修订、编译、受审或拒绝和发布资格，未通过及零费用运行也保留。结构检查通过后仍需内容、权利和人工签收。[生产与暂停规则](p0.5-engineering-spec.md#p2b-制作与发布状态)

### 六项经济指标

统计以固定的世界制作批次为单位，木叶与第二作品分别报首包、返工和最终累计。以在开工时冻结的已批准资产库快照区分新建和复用；以可独立复用的 `assetId/kitKey` 逻辑模型及其冻结版本为计数单位，两级 LOD 是同一模型的一部分。相同模型的多处实例只计一次，复用同一内容地址时核实际字节和本次权利。只归并经审定等价的对象。报两项比率时同时列出计数与对象清单。

| 指标 | 计算口径与数据来源 |
| --- | --- |
| Asset Reuse Rate | `终稿引用且开工前已批准的模型数 / 终稿引用的模型总数`。取 resolved Blueprint、Kit 映射及冻结资产库；另可报实例分布作诊断。 |
| New Asset Ratio | `终稿引用且本批新建或实质改制的模型数 / 终稿引用的模型总数`。与复用率使用相同终稿分母，全部模型均分类；未入选模型另记投入。 |
| Cost per World | `批次全部世界直接制作成本 / 通过最终验收的世界数`，同一世界首包只计一次。列每世界实际账，并把未过与取消世界的投入纳入批次分子。依模型/媒体回执、可归属的计算与人工工时 × 约定费率归集，使用同币种和费率版本，人工与供应商成本分列。旧读者内容的历史制作费用另列，复用对象仅计本轮处理成本。 |
| Cost per Location | `同一批次直接制作成本 / 通过验收且可访问的唯一地点数`，键为 `(发行版, Blueprint 系列, locationId)`。终稿状态与导航回放定分母；多次访问、多时间态及多种 LOD 不重复计。 |
| Asset Rework Rate | `曾因结构、视觉、权利或预算被退回并重做的唯一模型任务数 / 本批进入审核的唯一模型任务数`。包含后来弃用的模型；按逻辑任务去重，另报尝试次数，取候选摘要、审核原因和任务回执。 |
| Blueprint Acceptance Rate | `首次正式提交即通过全部 Blueprint 校验与内容、权利审核的运行数 / 已有首次正式提交的运行数`。返工再通过不回写首过率；未送审与取消数另报。取候选 digest、校验报告、审核和运行回执。 |

每项附统计窗口、冻结资产库摘要、样本数、成本明细、未知回执和纳入规则。分母为零时报告未定义。费用缺回执时报告已确认成本与待结算范围，待结算清楚再签收成本结论。P2B 首轮记录观察值，P5 用同口径验证新增作品成本与返工；运营在采买前设批准上限，模型受控预算耗尽时停止发单。[回执与预算](p0.5-engineering-spec.md#重试取消配额)
