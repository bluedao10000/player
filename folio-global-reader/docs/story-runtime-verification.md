# Folio Anime Agent 重构验证记录

本次验证在本地重构分支和隔离的 PostgreSQL 17 上执行。工程回归、读者拿到的正文质量、审核模型给出的票以及真人评阅分别保留记录。[架构与代码入口](anime-agent-architecture.md)

## 发布判定

最终冻结业务提交 788357f 完整执行 51 题、获得 153 张外部模型票。两题联合通过，19 题交付有限回答，30 题交付缺口提示。历史 D 有 8 题联合通过。原作角色关系推理和多轮原创续写仍是发布阻碍，默认运行时继续使用 A。

| 固定套题 | 历史 D | 首轮候选 | 最终提交 |
| --- | ---: | ---: | ---: |
| Golden | 6/34 | 2/34 | 1/34 |
| Acceptance | 0/7 | 0/7 | 0/7 |
| Regression | 2/10 | 1/10 | 1/10 |
| **合计** | **8/51** | **3/51** | **2/51** |

最终提交的调用和复核共记录 13,877,331 token，网关未提供实际费用。读者端中位耗时 130.1 秒，P95 为 269.9 秒。首轮两份抽样的人工整体反馈为 Pass；最终批截至归档没有收到绑定该批正文的逐题双轨人评。[最终评测及失败明细](../evals/story-runtime/foundation/final-20261204/README.md) · [历史 D](../evals/story-runtime/delivery-fix/README.md) · [首轮候选](../evals/story-runtime/foundation/reader-20261204/README.md)

## 可以复现的工程检查

| 检查 | 验证范围 |
| --- | --- |
| `npm run check`，同时设置 `GOFLAGS=-p=1` 和 `KNOWLEDGE_TEST_DATABASE_URL` | 复用仓库 CI 的 SQL 绑定、文案、导入、Web 与工作台构建、TypeScript、Node 测试、Go vet 及测试。测试专用数据库中各用例建立独立 schema。[CI 配置](../../.github/workflows/folio-global-reader.yml) |
| `go -C apps/api test -race ./internal/handler/reader -run '^TestReaderStoryBranchLifecycle$' -count=1` | 实际 Gin 与 PG 事务覆盖所属读者、并发重接、分支比较、分叉、回滚、前驱投影、逐字记忆、拒稿诊断以及开关关闭后的历史回放。此项使用测试模型服务。[用例](../apps/api/internal/handler/reader/story_branches_test.go) |
| `node apps/web/test/story-branches-browser.mjs` | Chrome 的 390px 视口，通过 H5 读者代理访问 Gin。用例需要隔离 API、测试读者 token、作品及已查到出处的探索会话。具体环境变量列在[浏览器测试](../apps/web/test/story-branches-browser.mjs)。 |
| `python3 -B -m unittest discover -s evals/story-v2 -p 'test_*.py'` 与 `python3 -B -m unittest discover -s evals/story-runtime -p 'test_*.py'` | 历史评分工具、回执身份、固定题映射和人评数据校验。[评测工具](../evals/story-runtime) |
| `node evals/story-runtime/review_magpie.mjs --self-test` 与 `node evals/story-runtime/replay-checkpoints.mjs verify evals/story-runtime/confirmed/D/checkpoints.json.gz` | 审核票去重、模型和文本身份绑定、历史 D 所有可用的终审检查点回放。回放不产生模型调用。[检查点归档](../evals/story-runtime/confirmed/D/checkpoints.json.gz) |

2026-12-04 的完整 CI 命令以 0 退出。Agent 309 项、Web 33 项、共享包 2 项 Node 测试全部通过，17 个含测试的 Go 包通过。真实 PostgreSQL 的读者分支生命周期另行通过 race 检测。移动 Chrome 验证了创建两个分支、保存并比较私有约定、恢复指定检查点。历史评分 11 项、固定题评分及人评 4 项、创作用量归档 2 项 Python 单测通过；Magpie 读稿器自检通过。首次全仓 PG 检查遗漏 CI 的 Go 串行设置，两个共享采集锁的用例失败，按仓库 CI 串行设置在独立库中重跑通过。

## 真实作品与复测

- **历史对照**使用 34 道 Golden、7 道 Acceptance 和 10 道 Regression。历史 D 分别通过 6、0、2 道，总计 8/51。新批次从相同作品资料和阅读位置重新发起请求，按首个终态评分。报告内记录当时源码补丁、生成及外部审核模型、每题用量、耗时和失败原因。[历史回执](../evals/story-runtime/delivery-fix/README.md) · [新批次](../evals/story-runtime/foundation/reader-20261204/README.md)
- **跨集修复**源于《星际牛仔》搭档关系题。两集中各自的段落序号不能直接比较，冻结批次因此丢弃了已取证的动作。修复后的 v2 状态将未知的叙述顺序保存为 null，保留动作的原文和来源，只有顺序可比时才允许据此校验因果。同时修正了分析题收尾误走悬念问句修稿的问题。修复后单独重跑两道题，保存其首个实际终态。[修复后回执](../evals/story-runtime/foundation/cross-chapter) · [动作与因果回归](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/test/story-runtime-evidence.test.mjs) · [收尾回归](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/test/story-runtime-pipeline.test.mjs) · [整篇分析修订后的第二次复测](../evals/story-runtime/foundation/analysis-revision/README.md)
- **原创分支**分别选取《星际牛仔》提华纳交易和《火影忍者》两枚铃铛的阅读位置。每部作品都从实际查证回合出发，走创建、首幕、两条不同续写、比较、回滚和父分支复核。每轮归档包括未通过的候选和两轨诊断。其多轮能力单列评估。[原创验收程序](../evals/story-runtime/foundation/creative.py) · [逐轮实测](../evals/story-runtime/foundation/creative-results)
- **人评**使用原问、rubric、读者收到的正文和依据。回票与正文哈希绑定。三组自动读稿也保留各自回执，均由同一 ChatGPT 路由在独立会话中执行。账号计费与金额需要网关或账户方出具账单，Pi 回执可用于核对 token。[盲审工单](../evals/story-runtime/foundation/reader-20261204/human-first.json)

## 发布条件与技术债

Golden 联合通过门槛是 29/34。有限回答、缺口和失败均留在分母。默认选型须同时考虑固定题、原创续写与独立人评结果。[门槛出处](../evals/story-runtime/delivery-fix/README.md)

Worldbook 目前在已授权回执中执行词项、向量相似度和图扩展。大规模语料的检索召回、存储成本和延迟需要扩大测试。角色信息缺失时保留未知；跨集动作的叙述顺序需要作品来源提供可比较的位置。读者分支的持久化归 PostgreSQL 所有，Pi 阶段状态仍在本地 SQLite。多实例接管要能访问同一份持久卷；主机和磁盘同时失效的恢复尚待灾备演练。真实作品的长篇能力应通过连续多章同一人物的行动、关系和知识边界另外测量，当前分叉用例聚焦两轮续写。

两作五轮创作完成后，又从历史 fixture 单独恢复了一份 PostgreSQL 作为对照。对作品发布、已发布章节、剧情断言、引用和断言连边逐行规范化并计算 SHA-256，首轮固定题库和创作库五项全部与原始资料一致。此次 fixture 包含 3 个发布版本、4 个已发布章节、30 条断言、86 条引用和 0 条显式断言连边。关系推理在这套资料上主要依赖已有段落与有出处的解读，丰富关系图谱下的召回能力仍待实测。[原作资料一致性回执](../evals/story-runtime/foundation/creative-results/canonical-integrity.json)
