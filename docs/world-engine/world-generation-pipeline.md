# 世界生成流水线：从有出处的一幕到可回滚的蓝图

**有两条发布线。** 现有分集线发布经过核验的文字和图片；拟议世界线只读其定稿，另行发布蓝图、资产清单和验收回执。两条线可以共用作品身份、费用回执和回跳链接，不能共用发布指针。一个世界制作失败，读者仍应能读原章。[现状与本机实测](knowledge-gap-audit.md) · [世界发布架构](world-engine-architecture.md) · [蓝图结构](contract/world-blueprint.schema.json#L7-L43)。

## 一、已经工作的分集线

```mermaid
flowchart LR
  C[目录与可靠来源 ID] --> S[锁定发行版和集号]
  S --> P[授权范围与预算准入]
  P --> E[来源规则和分集快照]
  E --> R[研究 run 与带引用段落]
  R --> T[人物 剧情 设定 顺序检查]
  T --> M[肖像复用与场景候选验图]
  M --> A[五维验收与冻结章段]
  A --> V[连续可见范围]
  V -->|仅明确授权| D[投递 接收 公网读回]
  T -->|指定文本缺项且 policy 可提升| R
  M -->|有界重裁或重绘| M
```

图按配置式自动分集绘制；原创建世界、Bebop 历史双集和第 3 集保留专用路径。`ready` 是研究校对完成，`passed` 可能只是一个图槽通过，`local_ready` 仅是本地范围完成，三个状态都不是正式投递凭证。

| 阶段 | 写入者、依赖与产物 | 准入、失败和证据 |
|---|---|---|
| 目录 / 选择范围 | Go 从上游校验并暂存，归并至 PostgreSQL。选题固定 `work UUID + world slug + provider/ID + 年份/版本 + 集号`；可用已有私有清单登记，也可从已批准的制作请求补集。[合并](../../apps/api/internal/service/knowledge/sync.go#L115-L153) · [登记版本与人物](../../apps/api/internal/service/knowledge/episode_plan.go#L216-L278) | 有作品不等于已建世界。已有版本、集号或公开记录不应被新配置覆盖；请求 revision、缺口、暂停状态入事务再查。[配置保护](../../apps/api/internal/service/knowledge/episode_configuration.go#L23-L49) |
| 抓取 / 生成配置 | 优先同版本旧模板或已验证规则；选择器或 JSON 路径抽取标题与正文明细，先测目标、对照集、错身份和两来源重合度。[提取与反例](../../apps/agent/src/episode-source-rules.ts#L39-L116)。Pi 提纲与出场选择分步，Go 校验来源与集号、原句、时间和参考肖像；旧提纲按证据指纹复用。[段句绑定](../../apps/agent/src/episode-configuration-task.ts#L24-L79) · [注册](../../apps/api/internal/service/knowledge/episode_configuration.go#L50-L84) | 没模板不盲目花钱，写 blocked；配置调用要有 usage，失败另记 attempt。[调度](../../apps/sync/internal/service/scheduler/configuration.go#L26-L56)。页面变更应重新验证规则，不靠扩大信任站点放行。 |
| 研究 / 写作 | Go 用 run UUID 调 Pi `collect` / `write`。快照绑定集号、URL、locator、采集时间、文本 SHA 和原句；模型返回引用编号，Go 回填摘录和 URL，校验后提交 claims / events。[检索校验](../../apps/api/internal/service/knowledge/research.go#L58-L94) · [写作校验](../../apps/api/internal/service/knowledge/research.go#L99-L142) | 每集 4–6 段、涵盖动机/转折/因果；`paired` 要核对两个来源，`official_only` 只核对官方。代码的 citations=5/4 是段落种类与被引来源 ID 的**覆盖项数**，不是每段引五/四句。[策略](../../apps/api/internal/service/knowledge/source_evidence.go#L14-L33)。结构合规不等于蕴含每条世界断言。 |
| 肖像 / 场景媒体 | 参考图先核 SHA；Pi 生成原图和手机版，视觉模型提出通过、重裁或重绘，Go 记录 slot/round/attempt/step。需要时复用同版已审核肖像。[参考检查](../../apps/agent/src/media.ts#L190-L212) · [状态转移](../../apps/api/internal/service/knowledge/media.go#L65-L166) | 自动配置的场景槽在当前 policy 文本四维无缺项后才领新任务；这是有请求和已登记配置的 SQL 条件，不是所有旧图的通用顺序。[媒体准入](../../apps/api/internal/repository/queries/knowledge/media.queries#L37-L62)。三张终态候选中至少有一张可验选，不要求三张都通过；轮次、裁切、复核、候选号决定优先序。[入选规则](../../apps/api/internal/service/knowledge/acceptance.go#L334-L375) |
| 验收 / 本地可读 | Go 在 repeatable read 中按 topic 锁，检查人物/剧情/世界观/时间线/图片，产出逐项依据或 gap；通过时冻结 reader_copy、block key、`passage-*`、入选图与输入指纹。[检查与三图](../../apps/api/internal/service/knowledge/episode_plan.go#L378-L472) · [定稿](../../apps/api/internal/service/knowledge/acceptance.go#L406-L446) | 同指纹不复制检查记录，head 更新区分 latest 与 published；扩展还须前置集连续通过。[验收 SQL](../../apps/api/internal/repository/queries/knowledge/acceptance.queries#L4-L11) · [连续视图](../../database/migrations/init.sql#L597-L605)。不拿最新草稿拼接过去定稿。 |
| 正式投递 / 读回 | sender 从 visible scopes 领单，须 `publishToReader:true` 且有 admission **或**关联制作请求；接收器先核验并安装图片和定稿。[领取 SQL](../../apps/api/internal/repository/queries/release/send.queries#L7-L17) · [接收端事务](../../apps/sync/cmd/reader-release/main.go#L153-L224) | 返回 target ID 后还需验证 H5 入口、Gin 场景链接与段落、iOS 内容与图片；失败记 attempt，正式接收与公网读回不可合并成一次成功。[读回](../../apps/sync/cmd/reader-release/send.go#L98-L159) · [iOS 校验](../../apps/sync/cmd/reader-release/send.go#L160-L196)。 |

### 现有预算、超时与重试：不要套用到所有任务

| 约束层 | 实际行为 |
|---|---|
| 作品策略 vs 单次调用 | `maxEpisodes / tokenBudget / reserveTokens` 管范围准入，累计承诺按每次准入的 `max(预留,已测)`。示例是一集 60,000 token，不是全局默认。[样例](../../apps/sync/episode-plan.example.json#L78-L85) · [策略队列](../../database/migrations/init.sql#L1836-L1861)。受管请求另用 `token_limit − consumed − reserved`，事务行锁按 call UUID 预留；已有预留不重复发模型请求。缺回执保留预留并暂停，已结算冲突拒绝覆盖。[预留](../../database/migrations/init.sql#L1505-L1525) · [结算](../../database/migrations/init.sql#L1415-L1434)。068 增加委托肖像预算绑定，未挂接主体可返回 `unmanaged`，[定义](../../database/migrations/068_portrait_budget.sql#L5-L24)；本机 067 未验证 068。 |
| 采集与配置 | 外部采集租约 10 分钟；已匹配配置的快照超过 12 小时可补采，最近结束的尝试 15 分钟内不重复领。研究启用外部采集时要求 24 小时内快照或恢复 write 阶段。[采集 SQL](../../apps/api/internal/repository/queries/knowledge/schedule.queries#L25-L39) · [研究准入](../../apps/api/internal/repository/queries/knowledge/research.queries#L7-L20)。每次配置调用预留 16,000；HTTP 超时 3 分钟、5 分钟未结束的 attempt 进待对账；有错误且用量缺失/为零或本修订本集累计两次错误进入 blocked。[配置 SQL](../../apps/api/internal/repository/queries/knowledge/configuration.queries#L42-L49) · [租约](../../apps/api/internal/repository/queries/knowledge/configuration.queries#L69-L82) · [调度判断](../../apps/sync/internal/service/scheduler/configuration.go#L89-L132)。 |
| 研究与文本退回 | 进程重启恢复同一 topic/version/policy 的活动 run；失败通常等 5 分钟，每 policy 最多 3 次。自动验收退回能提升 policy，但仅 `policy<3`；这和单次调用的重试是两套限制。[研究队列](../../apps/api/internal/repository/queries/knowledge/research.queries#L14-L25) · [改 policy](../../apps/api/internal/repository/queries/knowledge/plans.queries#L64-L69)。 |
| 媒体与投递 | 媒体临时供应商错误当前步骤最多 3 次，退避 30/60 秒，审核拦截转 held；重裁后复查，首轮可重绘一次，再失败留 held；人工修正保留旧回执。[错误分支](../../apps/api/internal/service/knowledge/media.go#L73-L138) · [退避](../../apps/api/internal/repository/queries/knowledge/media.queries#L42-L46)。投递以 topic + acceptance 去重，最近结束后 5 分钟内不重领；已接收但公网失败也要保留诊断。[调度](../../apps/api/internal/repository/queries/release/send.queries#L7-L17) · [记录](../../apps/sync/cmd/reader-release/send.go#L43-L60)。 |

## 二、拟议世界线：八个产物，任何一步都不能直接改读者正文

P2A 以已批准图和人工编制的 Archetype、Style Profile、Asset Kit 和布局规则离线装配，独立验收装配和跨语言读回。下图是 P2B 将提议、预算、人工复核及独立切头串起来后的全流程。假模型先验调用与恢复，真实模型另按固定样本量化效果与成本。[实施阶段](implementation-plan.md) · [生产验收](acceptance-matrix.md#p2b-模型质量与资产经济性)

下面是建设方案，不是现有 scheduler 已能跑的任务。样板用木叶演习场两幕；读者能在第 4、5 集间换幕，看见**当时**有证据的角色，并返回那一段即算打通。面积、经纬度、人物移动不能从章节序号推算。

```mermaid
flowchart TD
  S[1 锁定作品和定稿快照] --> K[2 抽取有出处的实体和断言]
  K --> H[3 去重 冲突审核 时间切片]
  H --> B[4 生成引擎中立蓝图候选]
  B --> L[5 规划布局和资产权利清单]
  L --> A[6 按版本和 seed 确定性装配]
  A --> Q[7 语义 空间 视觉 性能与读回验收]
  Q -->|已授权| P[8 冻结版本 独立发布指针]
  H -->|矛盾或缺定位| Stop[挂起或降级 不影响旧章]
  Q -->|仅失败的输入和下游| B
  P --> R[只读运行时 或文字地点目录]
```

| 阶段 / 所有者（拟议） | 必须依赖 → 输出 | 放行条件；失败怎么办 |
|---|---|---|
| 1 选取范围 / Go | 明确的作品、发行版、故事上限、授权范围 → 输入清单：已有版本、章节 slug、冻结文本与 block/anchor、来源及对象摘要 | 逐个读回并固定版本；锁集不锁全目录。缺权利或版本不明不进入付费阶段，未发布的分集不能悄悄补位。 |
| 2 事实抽取 / Pi 提议，Go 复核 | 已锁快照 → 地点、角色、组织、道具、事件、出场、前因后果候选；每条记录含来源 ID、locator、原句/摘要、适用集幕 | 只取本次输入。事实不能引用另一版、另一幕或模型生成图片；名字可作候选，不自动判同。公开 API 只给章节级定位时就保留章节级，不能伪造段落。 |
| 3 消歧与时态 / Go + 审核人 | 候选 + 局部稳定 ID → 具方向的关系、地点层级、同幕人物位置、事件前后状态、冲突列表 | 共现不等于师徒或因果；同地点跨幕保留不同 event。互斥事实并列待审；不能证明角色在场时不摆入场景。迟到的来源使相关断言待复核，不自动改已发布世界。 |
| 4 蓝图 / Pi 提议，Go 校验 | 已审核图 + 编辑目标 → schemaVersion、metadata、sourceSnapshot、locations/routes/characters/events/timeStates/hotspots、generation/review 等结构化数据；[实际设计字段](contract/world-blueprint.schema.json#L7-L43) | 不允许脚本、任意网络资源或模型自行改 schema。ID 唯一、引用闭合、初始状态存在；每个剧情热点都要有同版章节或来源的返回目标。 |
| 5 资产与布局 / 美术制作 | 蓝图、已有授权栅格、可复用组件 → 地形、建筑、道具、角色表示与镜头方案；清单列来源、许可、格式、尺寸/单位、预算、摘要与依赖 | 先原创几何与占位符，再考虑生成材质或外部模型。图中建筑设计不能标 CANON；无衍生权的肖像只作已授权形式展示，不交给模型建模。资产字节不满足约束只替换该项。 |
| 6 可重放装配 / 确定性工具 | 冻结蓝图 + 对象摘要 + seed + 装配器版本 → 可交付场景、稳定节点 ID、热点与文字目录 | 相同输入重算规范化清单的摘要必须一致；不要求跨 GPU 像素相同。装配不联网、不再调用模型、不生成新事实。坐标仅在其示意布局坐标系内有效。 |
| 7 验收 / 工具与审核人 | 输入摘要、装配产物 → 项目化报告：来源与权利、地点可达、时间切换、实体可见性、因果、移动端预算、无 GPU 降级、每条回跳与图片 SHA | 正例：切到午饭只列本幕参与者并回第 5 集第三段；反例：换回前一幕不残留上一幕角色，断开 WebGL 仍能打开同段。检查不是「截图像原作」；有冲突就停发布。 |
| 8 发布 / 独立受权的 Go 接收端 | 通过报告、旧 head、明确授权、完整对象闭包 → 新世界版本、发布回执、实际回跳读回 | 先装不可变对象，验摘要与引用闭包，再比较旧 head、原子切换；重复同包幂等。对象不全不切 head；回滚只切回前一组可读对象。旧书签、图文、入选图不重写；世界撤回后留文字入口。 |

### 一条断言如何携带证据

沿用[契约的四类标记](contract/world-blueprint.schema.json#L48-L55)，分类作用在**断言**而不是整张地图：

- `CANON`：例如同版官方分集简介明确记述的情节，断言范围只取该简介实际支持的内容。Folio 把午饭场景标为「木叶演习场」是现有整理记录，对这份记录的断言标为 `DERIVED`。[试点来源与冲突](naruto-pilot-spec.md)。
- `DERIVED`：如「两枚铃铛和分享午饭在当前定稿都使用同一地名」，保存两份输入和比较规则；结论不外推到精确方位。[第 4 集输入](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json#L295-L305)。
- `INFERRED`：如「这里可能是一条通行路线」，记录假设与可反驳条件；不得当唯一可走路径、强制角色位置或发布前提。
- `CREATIVE`：道路弯曲、树木排列、相机、天气等原创设计；记录设计者/生成器和许可，不伪造官方引用。作品与素材的版权许可、断言的证据强度是两个独立字段。

### 资源预算、依赖失效与停止规则（世界线建议，不是现行配额）

**试点预算示例**：一次候选只覆盖一部作品、一个村落与两幕；计划总额 40,000 token，按抽取 12,000、消歧/审议 8,000、蓝图 12,000、返工 8,000 隔离预留。默认不调用图片/3D 供应商；若必须生成，先独立登记每种调用的数量、货币和费用上限，未授权时为零。确定性装配和结构检查不占模型 token。这里的数值是便于停机的初始上限，**不是测得的平均成本**；先用真实回执校准，不能把历史分集的 [46,778 / 60,000 token](../知识库构建流程.md#L66-L74)直接当成世界成本。

- **幂等与重试**：`作品 + 冻结范围 + 源摘要 + 契约版本 + 生成器版本 + 阶段` 作为输入键，保存候选原文与解析结果。网络暂断最多再试两次（退避 30/60 秒）；结构错误最多一次有诊断的局部重写；来源身份、事实冲突、许可和缺回执直接暂停，不重试付费调用。所有尝试共用总额度；对账前预留仍在，不以重开 run 规避限制。
- **依赖与增量**：来源原句变化 → 仅将依赖它的断言、切片、蓝图及验收标为过期；资产 SHA 变化 → 仅重做该资源、装配与视觉验收；镜头或配色变化不重采原文。冲突未解仍指向旧版本。人物身份合并、来源撤回、资产许可变动要能列出具体受影响世界和已发版本后再决策。
- **非模型预算**：在试点验收记录固定手机型号/浏览器、网络条件、首屏下载字节、三角形/纹理显存、首个可点热点时延与低帧率区间。由设备实测设阈值；超出即降 LOD、换原创简模或回文字目录，禁止把 H5 或无 GPU 不可用当成通过。先验证两幕差异可阅读，再追加规模。
- **运行记录**：每次记录 world/version、stage、attempt、input/output SHA、父依赖、上游 run/call ID、耗时、费用及未知回执、拒绝原因、审核人和发布读回。作品覆盖率分母取有授权的选题；事实覆盖率分母取需证的断言，原创布局另计；公布成功必须有目标回执和读回。现有[工作台证据读取](../../apps/api/internal/repository/queries/workbench/reads.queries#L161-L179)和[Pi 用量确认](../../apps/api/internal/service/modelusage/agent.go#L23-L62)可对接，但现在没有这条世界线的线上指标。

**最小依赖顺序**：先能固定快照与章节锚点，再做证据和局部 ID；再做切片、蓝图校验与纯几何装配；最后验证手机与文字降级、授权、读回和回滚。完成一个渲染原型不能替代任何一项事实验收，也不需要为验证原型先迁移业务库。
