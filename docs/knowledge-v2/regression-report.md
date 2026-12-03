# 回归核验记录

2026-12-02，在功能分支的读写服务、H5 与 Pi 上完成工程检查。在固定的三作公开资料上另做了真实模型验收。以下工程检查通过，黄金题回放保留失败退出状态。两者的统计分母独立。[三轮产品结果](benchmark-results.md)

## 可复跑的检查

从仓库根目录运行。把 `KNOWLEDGE_TEST_DATABASE_URL` 设为允许建临时 schema 的专用 PostgreSQL 数据库。浏览器检查使用 Playwright Chromium，iOS 构建需要 Xcode。

| 检查 | 命令 | 本次结果 |
| --- | --- | --- |
| 全仓兼容、类型、编译与测试 | `npm run check` | 退出 0。H5 33 项、Agent 76 项、共享知识契约 1 项通过，工作台静态检查及构建、Go vet 和包测试通过。Go 测试时已提供隔离库连接。 |
| Go API 全包 | `go -C apps/api test -p 1 -count=1 ./...` | 禁用测试缓存后退出 0。包含既有阅读、知识、工作台、计费和新增的作品断言查询。 |
| 迁移、数据生产、回放 | `go -C apps/api test -count=1 ./internal/service/story ./internal/repository/database` | 完整运行中的相应包通过。涵盖重复开库、同键冲突、重复提议、独立审核、退回及历史发布版本，验证失效来源和失效的图端点。 |
| 读者范围与卡片验证 | `go -C apps/api test -count=1 ./internal/service/exploration ./internal/handler/reader` | 错版、同章揭晓、指定角色、未知视角、过去集数、旧回合及跨章端点检查通过。另有 Gin 回归防止把代词绑定给证据中没有出现的人名。 |
| 手机阅读和回合恢复 | `FOLIO_RUN_BROWSER_TESTS=1 go -C apps/api test -count=1 ./internal/handler/reader -run TestExplorationBrowserRestoresChapter` | 390px Chromium 实际走访客返回地址、登录态发问、刷新后恢复及换章。10.14 秒通过。此测试使用受控模型回复。 |
| 既有作品 SSR 与回跳 | `KNOWLEDGE_API_URL=https://www.folio.example node apps/web/test/work-opening-browser.mjs` | 《蓦然回首》的 SSR、无脚本阅读内容、390px 导航及显式进入结局场景全部通过。 |
| iOS 工程 | 在 `apps/ios` 执行 `xcodebuild -project AnimeApp.xcodeproj -scheme AnimeApp-Dev -sdk iphonesimulator -configuration Debug CODE_SIGNING_ALLOWED=NO build` | 模拟器构建成功。本轮 iOS 的验证范围为无签名编译，真机阅读未实测。 |
| 公开语料和反例审查 | `python3 -B evals/story-v2/benchmark.py check` 与 `python3 -B evals/story-v2/test_audit.py` | 3 个版本、17 章和 78 段通过校验，6 个离线反例通过。线上再次抓取及从归档离线重建的语料均与固定数据逐字相同。 |
| 黄金集及验收原题 | 按[回放指令](benchmark-results.md)分别检查黄金集和七题原文 | 34 题和 7 题均采到全部回执。重放正确返回退出码 1，联合门槛分别通过 16 和 1 题。 |

独立复跑使用另一座全新库，从冻结的公开响应重新迁移、导入并复核。28 个已审稳定键分布为 11、9、8。修订后存在 29 个已发布历史版。正式 Go 读服务在修订前快照返回药瓶条目旧版，当前读取返回新版，每次均只有一个有效版本。六个数据库阶段共耗时 4.464 秒，未含源下载、Go 编译和模型调用。此数值仅记录本机样板复跑。[生产复跑步骤](benchmark-method.md) · [生产事务](../../apps/api/internal/service/story/pipeline.go)

并发提取测试同时提交四次同键、同内容候选，四个调用均取得同一修订 ID。将完整生产事务测试连跑五次，全部通过。另以基线 `8d81cdf` 编译旧 Gin，启用 PostgreSQL 强制只读连接和 schema 验证模式读取已执行 075 的验收库。旧路由读取三作 17 章，逐项比对作品 UUID、章节 slug、78 个段落键与文本，全部相同。此次验证覆盖应用回退与公开阅读；整库灾难恢复需要备份演练。

## 评审中暴露的回归

| 风险 | 触发与可观察结果 | 回归依据与处置 |
| --- | --- | --- |
| 身份与版本 | 第二轮把药瓶段的“两人”认成了斯派克与杰特 | 复核段落，以阿西莫夫与卡特琳娜的姓名修订断言。第三轮答对人，保留旧快照。身份边界回归另覆盖错版访问。[修订](../../evals/story-v2/revisions.json) · [Gin 回归](../../apps/api/internal/handler/reader/story_render_test.go) |
| 视角与剧透 | 将旁观者得知的信息当成角色亲历，或给未看过的人复述全章 | Gin 在查证时采用提交问题、观众与人物边界。后端测试检查更早时点、角色与未知视角、晚揭晓端点。最终七题的开场守住阅读范围。[隔离库测试](../../apps/api/internal/service/exploration/story_test.go) |
| 共用收集与生成状态 | 旧回合恢复时重查工具，或用私有理论替代原作证据 | Pi 测试覆盖工具检查点后的恢复和跨轮反事实隔离。真实原创题能识别读者猜测。[Agent 测试](../../apps/agent/test/exploration.test.mjs) · [原创问答](benchmark-tidepost.md) |
| 引用与未采用的返回卡 | 只检查最终引用会漏掉工具返回的更晚章节或角色未知事实 | 离线审查逐次检查回调的每张卡，并核对来源、正文和版本；六项恶化回执测试全部能检出。[反例](../../evals/story-v2/test_audit.py) |
| 叙事中的事实预设与过度拒答 | 未贴邮票被说成免贴邮票，已知赴约被列为未知，伏笔有材料却未输出可复核线索 | 第三轮仍可复现。保留实际回答、引文、问题与模块分类，列为发布阻断。下次改动必须在同题和另留的章节问题上复查。[逐轮未达标题](../../evals/story-v2/findings.json) |

独立评阅者查看完整实现和真实回执后，同意提交分支评估，保留读者端发布阻断。最终 41 份回执的检查未发现跨作品、提前揭晓或把读者猜测发布进正式知识。带预设的问句已能引入错误规则，事实忠实度、推理正确性与讲述质量仍各有未过案例。工程质量门槛包含黄金题，因此其产品签署也保持待验。[评审风险分级](../../evals/story-runtime/README.md#发布判定)
