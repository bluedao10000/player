# Folio World Engine · 研究与原型

从[架构结论](world-engine-architecture.md)开始，打开[十幅离线架构图](architecture-atlas.html)，或直接[运行木叶村手帖](prototype/README.md)。这是独立研究目录，不会给正式站开入口，也不代表已获《火影忍者》3D 衍生展示许可。

## P0.5.1 · 读者体验与分阶段验收

从 [Codex 实施计划](implementation-plan.md) 从 P1.1 隔离库与约束评审开始开发，后续阶段逐项签收。当前可运行的是 [独立原型](prototype/README.md) 与 [跨模板夹具](archetypes-and-compatibility.md)；下表的存储、生产和接入是实施提案。

| 交付物 | 内容 |
|---|---|
| [读者体验](p0.5-experience-spec.md) · [美术指导](world-art-direction.md) | 六个桌面及手机界面、事件取景、模块资产和视觉放行条件 |
| [原型模板与兼容性](archetypes-and-compatibility.md) | 村落两种配色、宫廷室内外、逐态道具、解释器对拍和 v1 边界 |
| [P1 DDL 草案](p1-ddl.sql) · [HTTP 与存储](p1-storage-api.md) | 图谱最小切片、定稿绑定、版本与权限，及后续 Blueprint 读取、切头契约 |
| [风格与资产](world-style-profile.md) | Archetype、Style Profile、Asset Kit 和 resolved Blueprint 的边界及几何对照门槛 |
| [验收追溯矩阵](acceptance-matrix.md) | 从事实、协议和组件追到测试，附最近六页截图与 P2B 质量和成本指标 |
| [工程规格](p0.5-engineering-spec.md) · [实施计划](implementation-plan.md) | Go/Pi 责任、幂等与预算、运行时模块、测试套件及阶段回滚 |

## P0 · 架构基线

| 我想判断什么 | 阅读 |
|---|---|
| 为什么读者需要进入空间，而不是增加一张图？ | [产品方案与六个界面](world-engine-product-strategy.md) |
| 谁负责知识、装配、验收与发布？ | [整体架构、蓝图数据流、运行时三张图](world-engine-architecture.md) |
| 哪些能力已经真实存在？ | [Knowledge Gap Audit](knowledge-gap-audit.md) |
| 空间、时间、角色如何关联既有知识？ | [World Knowledge Graph 与 ER](world-knowledge-graph.md) |
| 同一份数据能否被两个解释器使用？ | [Blueprint 协议](world-blueprint-spec.md)、[JSON Schema](contract/world-blueprint.schema.json)、[完整样例](contract/naruto-pilot.json) |
| 如何避免模型在失败重试中改写事实或超支？ | [AI 生产与验收流水线](world-generation-pipeline.md) |
| 为何选 Three 而不是全栈 Rust 或游戏引擎？ | [Runtime 技术评估](runtime-technology-evaluation.md) |
| 木叶有哪些已核实内容，哪些是微缩布景？ | [Naruto Pilot Specification 与作品图](naruto-pilot-spec.md) |
| 如何扩展到第二部作品？ | [路线图与退出条件](world-engine-roadmap.md) |

**读法**：源码能证明“系统有这条路径”，运行查询才能证明“这套库此刻有这条数据”，官方作品资料才能支持具体的原作事实。原型中看得见的一座建筑、一条路或一个人偶，不自动证明其位置、形象或授权。
