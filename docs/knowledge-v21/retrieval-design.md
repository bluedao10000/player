# 作品上下文、事件关系与角色认知的检索

## 历史失败和根因

Sol-1 在基线 `28091d9` 用 `python3 -B evals/story-fixture/graph-probe/probe.py replay` 重新核验六个原始读者回合。入图后《火影忍者》数据库可见 1 条边，两次 `get_context` 返回 0 张带边卡，最终引用 0 张。药瓶和怀表各是数据库 1 条、取回 1 张、引用 1 张。火影两次答复原样由两段原文拼成。这说明读者可以得到关键事件和结果，但模型未获得审核过的事件关系。原始回执、题目和判据保留。[历史图谱对照](../knowledge-v2/graph-probe.md) · [原始火影回执](../../evals/story-fixture/graph-probe/after/naruto-lunch.json)

基线的 `get_context` 走读模型 SQL，候选来源只有版本、角色、场景、段落和同场关系。领域回调另走断言读取，`get_relationship` 读取审核过的关系断言，`get_story_events` 读取事件和时间线，`get_event_causes` 按显式因果谓词筛选，`get_narrative_links` 读取叙事和时间线断言。它们都能使用跨章节的已公开证据，并核对关联端点。Pi 原来两次调用的是通用回调，这条路径无法取得边。Pi 现有证据收集识别带来源的断言卡，是否在最后一句中保留其意思仍需查看真实读者回答。[通用读模型](../../apps/api/internal/repository/queries/exploration/knowledge.queries) · [领域回调](../../apps/api/internal/service/exploration/story.go) · [Pi 证据收集](../../apps/agent/src/exploration.ts)

## 检索策略

- 通用回调维持 12 张卡的总上限。非空查询合并审核发布的关系、事件、叙事或时间线有向边。边的源端或已核验目标端须有当前章的揭晓或段落依据。先选回合快照里的断言头，再筛有边的头，改版后无边的头覆盖历史有边版本。通用空查询仍用于段落回退。[通用回调](../../apps/api/internal/service/exploration/knowledge.go) · [断言读取 SQL](../../apps/api/internal/repository/queries/story/assertions.queries)
- 通用与领域检索统一按空白及中英文标点拆分输入，保留 slug 和谓词里的连接符。查询匹配主体、对象、稳定键、作者谓词和正文。版本内的角色名和原名补充主体及对象的匹配。一个已核验的目标也能贡献分数，同等强度时优先直接命中。相同分数的领域卡优先有当章依据的断言，故事时间线保留故事时间为首要顺序。[通用排序](../../apps/api/internal/service/exploration/knowledge.go) · [领域排序](../../apps/api/internal/service/exploration/story.go)
- 事件顺序与因果仍由审核断言及其谓词确定。边的源与目标都须通过版本、回合发布快照、阅读位置、揭晓和证据摘要校验。目标固定到具体修订，当前回合失效的旧目标会让边不可见。边自身的证据序号外键关联源断言的证据，源端逐条核验也覆盖这条证据。[可见性检查](../../apps/api/internal/service/exploration/story.go) · [边和证据约束](../../database/migrations/075_story_assertions.sql)
- 有角色认知限制的问题仍走领域工具，通用回调不会返回观众资料。对于“菲和斯派克分别知道什么？”以及明确使用 `each` 的英文问法，服务从原问题里解析并核对每个明确主体。每段仍要绑定版本内唯一角色，权限不会从查询词、回调自报 slug 或知识对象取得。读者观察下的“不知情”保留 `reader_assessment`，角色口吻仍需知情依据。两位主体的卡片交错纳入同一个上限。[角色解析和认知边界](../../apps/api/internal/service/exploration/story.go) · [读者评估识别](../../apps/api/internal/service/exploration/story_time.go)

- 明确问开场的讲述仍会按开场范围处理。面向新读者只是缩小范围的默认线索。用户指定“从……开始”时按其已保存的阅读范围取证，已有阅读锚点继续限制后续段落。[开场范围识别](../../apps/api/internal/service/exploration/intent.go)

## Naruto 小范围增量实验

用新建的隔离 PostgreSQL 导入固定的公开样本，先复放既有 28 条公开断言的审核决定，再登记图谱候选并复放已归档的独立审批。火影实验只加入第 5 集的两个已审节点。候选阶段按原工具登记 `probe-team-admitted`，审核发布阶段发布该结果和引用它的 `probe-share-food-as-team`。结果节点表示卡卡西看到合作而判通过，因果边依据分餐段落与结果段落。两者在结果段落才可见。这里的发布只发生在隔离库，修订号为 30 和 33。仓库里的候选和审批记录继续指向原样本，未把推测的人物成长或心理档案写进知识库。[图谱样本与独立审核](../../evals/story-fixture/graph-probe/GRAPH.md) · [本轮工具回执](../../evals/story-v21/retrieval-tool-receipt.json)

| 检查 | 原样回放结果 |
| --- | --- |
| `卡卡西 分便当 合格 通过 规则` | 全章 6 张卡，审核边排第 3。分饭锚点 3 张卡，审核边和结果原文均不可见 |
| `卡卡西 不许给鸣人送饭 铃铛 演习` | 全章 6 张卡，审核边排第 6。分饭锚点 3 张卡，审核边和结果原文均不可见 |
| 鸣人的目标和早期知情 | 人物查询找到关于成为火影的公开目标。在抢铃铛段只取回当时已知规则 |
| 佐助、小樱与鸣人的选择和关系 | 分饭段能取回佐助的选择卡及由各自行动到照顾队友的关系卡。上一段两张均不可见 |
| 星际牛仔角色认知相邻回归 | 新旧两道双角色题均返回菲和斯派克各自的证据，R07 共 3 张。结果揭晓前、协调对象含代词、借另一角色 slug 请求均返回 0 张 |

人物覆盖仍是两个连续考核章节的有据片段。选择已知、动机和行动约束按各自段落解释。样本缺少长期价值观变化和完整成长弧的证据。火影回执来自 PostgreSQL 和 Go 的正式工具查询入口，历史问题和回调查询原样读入。新版模型叙述、实际引用与黄金集语义结果需要结合真实业务回合验收。

## 复跑

历史回放、原领域边界探针、新工具探针均通过。PostgreSQL 串行检查结果为 `exploration 1.216s`、`story 0.766s`、`reader 7.970s`，均为 `ok`。集成测试也覆盖未发布候选、回合快照、早期阅读锚点、跨章节目标和目标修订替换。

按照既有[隔离库复跑方式](../knowledge-v2/benchmark-method.md)和[图谱审核步骤](../../evals/story-fixture/graph-probe/GRAPH.md)完成 fixture 发布。Go 集成包串行运行，避免多个包的导入测试竞争 PostgreSQL 的源级咨询锁。

~~~sh
python3 -B evals/story-fixture/graph-probe/probe.py replay
python3 -B evals/story-fixture/graph-probe/graph_fixture.py observe --output /tmp/awi21-graph-domain.json
python3 -B evals/story-fixture/graph-probe/graph_fixture.py observe-context --output /tmp/awi21-retrieval.json
go -C apps/api test -p 1 -count=1 ./internal/service/exploration ./internal/service/story ./internal/handler/reader
~~~
