# Folio World Engine · 研究与原型

从[架构结论](world-engine-architecture.md)开始，打开[十幅离线架构图](architecture-atlas.html)，或直接[运行木叶村手帖](prototype/README.md)。这是独立研究目录，不会给正式站开入口，也不代表已获《火影忍者》3D 衍生展示许可。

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
