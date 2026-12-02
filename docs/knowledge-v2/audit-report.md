# Phase 0 · Knowledge Gap Matrix

基线 `8d81cdf49b36494e1781a8f7c99150e8e1e3d721`，2026-12-02 从 origin 获取 main。原工作区干净，分支 `feat/anime-world-intelligence-v2`。以下记录开发前状态。迁移账本到 074。公开 GET 与清单的统计口径不同。

| 领域 | 模型和写入入口 | 已导入、审核和发布的可观测证据 | Pi 可查询与已验证行为 | 优先缺口 |
| --- | --- | --- | --- | --- |
| 作品与版本 | `works`、`world_releases`、`work_worlds`；`service/knowledge/{sync,world_import}.go` | 公开 worlds 列表 25 项。AOD 与 bangumi-data 的同步、版本、候选判同、治理操作独立留痕 | 版本卡和错版拒绝有回归 | 保留 UUID、发布指针和版本隔离 |
| 人物、画像、成长 | `work_characters`、`extension_people`、章与场景出场 | 三个作品公开人物卡分别 8、6、3；角色名、身份和出场可见 | resolve_entity 可定位；角色弧、心理并无相同审核凭证 | 画像、阶段、认知和行动分开取证 |
| 关系变化 | `scene_appearances` 与共同来源 | 公开场景和人物证明出场；无独立关系变化发布表 | get_relations 只证同场/同段 | 有方向的关系维度、触发事件 |
| 世界与规则 | `work_settings`、`work_scenes.place`、分集设定词 | 公开地点与带来源正文；未见规则条件、限制与例外发布记录 | 上下文检索词命中；不能反推机制 | 规则及适用条件分条审核 |
| 事件与因果 | `research_runs.claims`、`scope_acceptances.reader_copy`、`chapter_blocks` | 公开章节数 10、5、2（原创为导航篇数）；审核按范围冻结。motive/turn/cause 为写作位置 | get_context 可查正文；相邻行动只能证明叙述次序 | 定位行动、后果；显式关联原因 |
| 时间线 | 章、场景和段落 position；`queries/exploration/knowledge.queries` | 有叙事顺序；故事时间、揭晓时间、角色获知时间缺独立记录 | get_timeline 有顺序测试 | 拆分五种时间 |
| 剧情弧与伏笔 | `work_storylines`、`work_storyline_chapters` | 有篇章编排和线索描写；无伏笔回收的已审核边 | 潮汐邮局黄金题只支持线索，寄件人未知 | 两端证据、较晚揭晓位置 |
| 作品风格 | 美术 brief、媒体参考、world-engine 原型 | 无已发布作品级 StyleProfile 计数；图像生成要求不证明原作风格 | 无专门领域工具 | 单场观察、跨场风格和角色语气分别建模 |
| 媒体 | `media_candidates`、验图、选图摘要、发布视图 | 三个作品公开导航场景分别 10、5、2；不同统计于通过验图的素材数 | 可回跳公开场景；没有图像语义查证工具 | 保留资产内容地址，视觉结论须提供直接证据 |
| 证据与私有记忆 | `world_evidence`、`research_runs.documents`、私有 exploration_turns/calls | 来源 URI、定位、摘要和回合回执可查；没有结构化断言审核状态 | Go 核验引用来自本回合，SQLite 恢复；外部检索仅绑定作品版本 | 将推断类型与公开证据绑定，故事问题阻断越界补查 |

## 口径与复查

对 `https://www.folio.example/api/v1/knowledge/worlds` 及其三个作品详情执行只读 GET。作品 slug 为 `cowboy-bebop-tv`、`naruto-tv-2002`、`tidepost`。详情中的 revision 属于读接口，不能替代数据库 version_id。潮汐邮局的版本标签为“原创短篇集 · 白帆港”。本机配置库 5434 无响应，Docker socket 不存在，运行中制作库的导入数量、审核数量和实际模型能力均不能由上述计数推定。历史 12 月 1 日本地 39,096 个有效目录条目的盘点另见 [既有报告](../作品探索知识覆盖.md)。

原有读链为 Gin 固定回合 → Pi Durable → Gin 只读 `LookupAt` → 回合日志 → Gin 核验引用。旧黄金库有 10 个潮汐用例，历史 DeepEval 使用静态卡片，实际执行 Pi SQLite 测试 22/22（模拟模型）。优先复用数据服务取证、来源摘要、已验收段落与版本，不把训练或演示数据默认为正式发布。

阶段 0 抽样最终核对了 17/17 个公开章节。《星际牛仔》10 章有 52 条带取证的段落、110 个含 URL/定位/引文的引用行、11 个 accepted_art 条目。《火影忍者》5 章为 20 条段落、47 个引用行、5 个 accepted_art。《潮汐邮局》公开导航两篇 6 段，同一原创清单作证。线上 GET 证实这些字段可读，语义支持程度通过另行逐题核对。新分支的 28 条编辑断言仅在隔离镜像内发布。
