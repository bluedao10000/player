# 修复核验与发布阻断

2026-12-03。三部作品、原七问、十道新增题都从真实读者入口发起，独立评阅逐题绑定业务回合和读者答复。Astra 重新运行归档计分器，校验五组共 255 个唯一回合的题目、范围、实际模型、最终引用和答复 SHA-256。另有三次带图边的独立模型实验。[完整分数与发布决定](final-report.md) · [关键 Pi 回合的阶段字段与数量](../../evals/story-v21/diagnostics.json)

| 发现 | 原始复现及修复 | 相邻回归与确认轮结果 | 状态 |
| --- | --- | --- | --- |
| P1 便当图边没有进入上下文 | 旧探针中数据库有 1 条边，普通查询和终稿均为 0。快照选头、双端点可见性和带关键词的上下文检索纳入原有 12 张限额。 | 两个原查询在完整阅读位置分别第 3、第 6 张取回该边。前移到分饭锚点都不提前返回结论。真实 Pi 图实验为 1/1/1。 | 图检索修复已核验。R04 漏队友需要体力，叙事保真未过。[探针及真实答复](../../evals/story-v21/graph-live/naruto-lunch.json) |
| P1 正文有动作，保真审稿遗漏或抛弃整个成果 | 怀表原记录有正确引用却漏结尾；药瓶第一轮草稿明确说用作诱饵，终稿为零引用。第二轮教堂提纲单项给出七个动作，选句给出六条，超过约定后曾整组丢弃。 | 按原问小项、原卡/原句和终稿中真正保留的引文验收，过长列表保留限额内有效项，支持有限修订及部分答复。R01、R02、R06 通过。R03 知道“离开时已取得”及用途仍漏具体手法的取证边界。 | 降低错误弃答。复杂答案完整性阻断。[来源核验](../../apps/agent/src/story-fidelity.ts#L139) · [源句选择](../../apps/agent/src/story-intelligence.ts#L230) |
| P1 未引用的 B 可替已引用的 A 申报覆盖 | 一句只写起初轻颤且只引用 A，审稿多给 B 的末尾走一格。原检查错误地把结尾标为已答。 | 局部回归确认 B 仍然遗漏；非法索引、无据因果、虚构免除规则和靠问句暗示情节均不能替代证据。 | 机器核验已关闭此漏洞。语义误判见下文。[覆盖反例](../../apps/agent/test/story-fidelity.test.mjs) |
| P1 复考阶段使用早期的角色知识 | 第三轮把抢铃铛时“不知道考核结果”带到刚宣布不通过的便当场景。 | 当前决定过滤旧章节时点性知识；明确回顾及原两铃场景均受单独测试。最终 naruto-choice 通过，naruto-awareness 没越界但漏规则细节。 | 如上复现已修复，跨章完整知情演变仍只验证了有限样本。[时点过滤](../../apps/agent/src/story-reasoning.ts) |
| P1 混合引用跳过 Gin 人物核验 | 原实现遇到任意正文卡会跳过含断言的整个答案。用纯段落加另一条错配人物复现。 | PostgreSQL 实测混合条目中无据角色被拦截。同名贯穿、段落中真实出现的角色继续可读。确认轮 A4 仍有相邻段的“两人”指向错误。 | 具名校验已修好，篇章指代仍阻断。[Gin 校验](../../apps/api/internal/handler/reader/story_render.go#L17) |
| P1 截止范围或线性摘录破坏讲述 | “从木桩和便当开始”曾因“新读者”只获得本章开头。 | 指定起点可见分餐，明确问开场会限制生成素材。真实讲述仍有重复原段、倒回前情和先后倒置。 | 范围修复，原创讲述未过。[失败家族](failure-families.md) |
| P1 旧回合重复提交会多走一次来源核验 | 复制干净 main 的真实 Pi 数据，重放同一个伙伴题。修复前多 1 个提交，原来的无据答复被改写。 | 依据旧回合已有的 reviewer/步骤决定重放。主分支 51 个真实回合全部逐字段相同，新增提交 0。再次比较确认轮升级前后 51 个回合，全部相同，新增提交 0。 | 旧版已完成回合兼容性通过。[持久回合分支](../../apps/agent/src/exploration.ts#L745) · [可重复的集成回归](../../apps/agent/test/exploration.test.mjs) |

## 工程与客户端

- 在独立 PostgreSQL 数据库中执行下列根检查，Web、工作台、Agent、Go API、同步器、数据库资源边界和迁移兼容均通过。首次完整检查发现两条测试内联 SQL，改为既有的快照资源后重新通过。根检查还包含 Pi 中断后继续、并发复用、取消、供应商切换与原模型恢复。
- 强制禁用结果缓存运行读者与数据库定向测试。手机视口 390×844 上通过 Chromium 从 H5 提问、刷新、恢复章节和切换章节，耗时 5.54 秒。具名与混合人物引用两个用例均过。备份升级兼容用例 0.23 秒。浏览器回归使用可控测试回答；真实 DeepSeek 分数取自 Gin 的已提交读者答案。[浏览器入口](../../apps/api/internal/handler/reader/exploration_browser_test.go#L22) · [手机操作与断言](../../apps/web/test/exploration-browser.mjs)
- iOS Dev 模拟器构建成功。iPhone 17e、iOS 27.2 上，《潮汐邮局》的收藏、回跳正文第二段和重启恢复用例通过，40.399 秒。作品/酒吧场景探索入口及登录提示用例通过，25.936 秒。此用例初次因测试副本缺公开故事线导航失败，从已公开样本补回导航关系后复跑成功。邮件登录后的整段原生模型对话和真机发布不在本次已验路径内。[原生 UI 测试](../../apps/ios/Tests/ReadingTests.swift)
- 评分工具单测 11/11。冻结的黄金题、七问、历史 findings、原图题和 before/after 回执与起点提交内容相同。扫描实际 ZIP 未发现认证头、工具凭据或 API key 字段。PostgreSQL 继续保存最终业务答复，Pi SQLite 仅在本机进行升级重放。

在已设置独立数据库连接并安装 Chromium 的环境，从根目录运行。[数据库与浏览器准备方法](../运维手册.md#隔离回归)

~~~sh
GOFLAGS=-p=1 FOLIO_RUN_BROWSER_TESTS=1 FOLIO_RUN_MEDIA_INTEGRATION=1 npm run check
go -C apps/api test -count=1 -v ./internal/handler/reader ./internal/repository/database -run 'Test(ExplorationBrowserRestoresChapter|BackupMigrationCompatibility|SQLLivesInDatabaseResources|MixedStoryRendition|Rendition)'
node --test apps/agent/test/exploration.test.mjs apps/agent/test/story-fidelity.test.mjs apps/agent/test/story-evidence.test.mjs
python3 -B -m unittest discover -s evals/story-v2 -p 'test*.py'
python3 -B evals/story-v2/benchmark.py replay --suite acceptance --receipts evals/story-v21/verification/acceptance.zip --reviews evals/story-v21/verification/acceptance-review.json
~~~

最后一条预期退出 1，输出回执 7/7、联合 3/7。将 suite 和两个文件名替换为 golden 或 regression-v21 即可回放另两组；回放和工程测试都不需要发起新的模型调用。

最终根检查退出 0。工作区 Node 测试三组分别通过 33/33、116/116 和 1/1；Go vet、完整 Go 测试及 Web/工作台构建均通过。升级回放前后使用同一业务回合 ID，并对完整 JSON 做相等比较，包含无据答复及有效答案两类。评测服务端口 4561–4570 已在验收后关闭。
