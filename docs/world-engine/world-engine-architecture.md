# 架构决策｜让世界成为发布物，而不是另一套作品库

**结论：现有 Knowledge 足以提供世界的出处，不足以直接生成可信的地图。** 作品和版本、已冻结章节、人物出场、场景回跳、入选图与生产回执是输入；地点身份、空间断言、时态、可执行事件语义、3D 资产权利和世界发布指针是增量。现有 API 中的 `World` 是一部作品的**阅读投影**，不是一个有坐标的实例；不能把两个 `world_id` 概念混用。[公开查询入口](../../apps/api/internal/handler/knowledge/world_api.go#L23) · [WorldCard 与 SceneCard](../../packages/shared/knowledge.ts#L59) · [逐项审计](knowledge-gap-audit.md)。

本目录内契约、样例与读者原型可运行。以下数据库、服务、发布端点均是**拟议设计**，未接入生产。选用 PostgreSQL + Go 原有写入边界、Pi 做提议、静态 Blueprint 做交付、Web 先用 Three.js；不新建图服务、不把模型会话放进 H5、不为世界引入另一个调度平台。

## Overall Architecture：谁有权写什么

```mermaid
flowchart LR
  R[现有来源快照及版本] --> K[PostgreSQL 目录与知识定稿]
  K --> H[Gin 已有读模型] --> T[图文和 iOS 原生]
  K --> S[Go 选定同版冻结输入]
  S --> P[Pi 研究和设计候选]
  P --> V[Go 证据及结构校验]
  V --> G[拟议世界断言与候选版本]
  G --> B[冻结蓝图和资产清单]
  B --> Q[语义 装配 视觉 权利验收]
  Q --> A[独立世界发布指针]
  A --> D[读者版静态资源]
  D --> W[H5 或未来原生适配器]
  W -->|章节与段落链接| T
```

同步器持有发布事务；Pi 的 SQLite 是恢复点，不是事实库。素材生成器只可写候选区；视觉 QA 不可更改 CANON 标注或自行发布。公开端只读独立世界指针所引用的完整资源闭包。已有[跨环境单集投递](../../apps/sync/ops/reader-release/README.md)可复用校验与签收思路，但不能假定接收器今天会安装多区域世界或 GLB。

## World Blueprint Data Flow：可重放的边界

```mermaid
flowchart TD
  E[work + edition + 冻结章节与证据摘录] --> C[限定词表与有出处的世界断言]
  C --> J[模型提议 JSON 不含程序]
  J --> F[结构与引用校验 去重 冲突审议]
  F --> L[资产规划 许可和内容寻址]
  L --> M[冻结 Blueprint 输入及生成器版本]
  M --> X[确定性节点与路径装配]
  X --> A[归一场景摘要与验收报告]
  A --> I[发布索引引用不可变内容]
  I --> N[渲染器或纯文本目录]
```

**两个不同的复现承诺**：重新调用模型不能保证同一个回答；持久化原始候选、解析后的蓝图、工具输入输出、模型标识与回执才能重放那一次生产。相同的冻结蓝图、资产字节、seed 和装配器版本则应产生相同的规范化节点/状态清单。不同 GPU 不承诺逐像素相同，以空间容差、可见热点和画面审阅检验外观。快照应固定输入的版本与摘要，不能把“最新导读”当可重现输入。

## World Runtime Architecture：阅读不依赖 GPU

```mermaid
flowchart LR
  URL[作品链接与故事位置] --> Shell[可阅读的 HTML 壳]
  Shell --> Load[协商协议版本和能力]
  Load --> Data[只读 Blueprint 与资产清单]
  Data --> State[故事切片 选择 热点]
  State --> List[地点和事件文字目录]
  State --> Adapter[渲染适配器]
  Adapter --> View[场景 相机 拾取 投影]
  View -->|语义 ID| State
  State --> Panel[章节与来源面板]
  Load -->|无 GPU 或版本不支持| List
```

将“发生了什么”与“我正在看哪里”分开。角色、事件的有效条件仅依赖故事状态；天气、缩放、选中项是瞬时 UI，不写回事实库。读者切时间时从冻结初态算出新状态，不能让上一次探索残留成原作事实。切地点以实例 ID 定位、DOM 层投影热点；读屏与键盘使用等价目录。角色链接引用已有档案，3D 外观只是世界版本选中的表示，不定义新角色。

## 组件契约与错误处理（拟议）

| 交界 | 最小内容 | 拒绝或降级 |
|---|---|---|
| 目录 → 世界知识 | work UUID、当前发行版 slug 与知识版本（未来独立 edition 键需显式映射）、冻结章节/场景、出处定位、权利范围 | ID/发行版冲突进入审议，禁止按显示名自动归并 |
| Agent → Go | 受限 JSON、claims、证据 ID、输入指纹、预算回执 | 不解释 JS、shader、表达式或外部工具指令；未知字段拒绝 |
| 内容库 → 装配器 | 清单、同源受控对象、hash、格式、许可、资源配额 | 阻止路径逃逸、跨域 URI、超规格网格和纹理；肖像获准展示不等于允许建模 |
| 制作 → 读库 | 完整清单及文件、旧 head、幂等键、验收和发布授权 | 对象先到暂存；逐个校验，比较并交换 head。失败保留旧版；回滚是重新指向旧版，不改旧字节 |
| 读库 → H5 | 建议 `worlds/{work}/explorations` 返回可见版本；按版本和摘要读包 | 冷缓存先展示图文；不认识 schema major 显示文字目录或回图文，不能拿新版资产配旧版蓝图 |

只有当正式接入时才给现有 loader 增加可选探索链接；不替换 [三种现有详情路由](../../apps/web/src/routes/work.$work.$kind.$slug.tsx#L6)。静态站与先前 SSR 的部署历史不同，发布验收应实测无 JS 的静态 HTML/预渲染、canonical、sitemap 与手机深链；不是把 Canvas 塞进搜索索引。现有 [WKWebView 导航白名单](../../apps/ios/Folio/WebReader.swift#L41) 会取消大多数新路径：iOS 上线前须显式批准同源入口或新建专用容器；浏览器支持 WebGL 并不等于 App 已接入。

## 为什么现在这样分工

| 取舍 | 推荐及依据 | 替代与切换成本 |
|---|---|---|
| 存储 | PG 做范围查询、关系约束与原子发布；本地米制坐标先不用 GIS | PostGIS 做距离/相交索引时增列回填；独立图数据库先做可重建投影，不能搬走权威指针 |
| 装配与调度 | Go 校验、布局求解、寻路、限额、检查点；按已有 sync/agent 边界复用 | 独立服务需要再造任务身份和权限；仅 CPU 热点可独立替换为离线 Rust 或批量 WASM |
| 浏览器 | Three.js 是美术验证的最小新增依赖；React 负责语义和内容；高频镜头不经 React state | R3F/Drei 可以改场景组织而不改数据；Babylon/Bevy 需重新实现坐标、材质、拾取、相机和资源回收，重跑同一契约/性能矩阵 |
| 资产 | 优先通用屋、树、桥、房间、道具模块，实例化并由种子排列；少量地标才申请新资产 | 全量 AI 3D 代价高且难审权；入选 2D 仅可作证据/经授权参考，不能当作已授权 mesh |

详见 [技术评估](runtime-technology-evaluation.md)、[知识图谱 ER](world-knowledge-graph.md)、[生产流程](world-generation-pipeline.md)、[协议](world-blueprint-spec.md)、[分期与退出标准](world-engine-roadmap.md)。
