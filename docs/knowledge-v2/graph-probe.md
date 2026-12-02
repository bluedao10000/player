# 新增有向关联能否到达读者回答

三部作品各提一个自然问题，分别在加入关联前后实际发问一次。入图后，**3 个回合都能在各自的数据库快照中看到本作新增的关联，其中 2 个回合实际取回并引用了带关联的断言卡**。《星际牛仔》的解释变得直接，《火影忍者》回答逐字相同，《潮汐邮局》反而漏掉了末尾“一格”。这三组样本支持“关联可以经工具进入真实回答”，仍不足以认定讲述质量得到普遍改善。[预先固定的问题与判据](../../evals/story-fixture/graph-probe/questions.json) · [三轮正式验收](benchmark-results.md)

## 这组对照怎样进行

2026 年 12 月 2 日，评测者得知三个待测试的事件主题，独立拟题，在取得第一个回答前固定了问题、阅读章节及判据。题目未给工具名、证据 ID 或关联类型。两个阶段间使用同一个本地 Gin 进程、同一个 Pi Durable 进程、独立 SQLite 和同一 Magpie 模型 volcengine/kimi-k3.1-pro。每个阶段各开三个独立的读者会话，没有将前次回答放入后次上下文。一次性测试账号由本机 SMTP 接收验证码，经正式读者 API 登录。六次读者 GET 返回的回答和最终来源卡 ID 都与对应数据库回合一致。[真实运行与离线核验代码](../../evals/story-fixture/graph-probe/probe.py)

- 对照库为本机 story_replay 的 story_benchmark schema。开始时有 28 个已发布的当前断言、0 条关联。随后由独立评阅者逐段审核。三个终点断言和三条带关联的源断言发布后变为 34 个当前断言、3 条关联。每个真实回执另按该回合自己的 PostgreSQL 快照读取当时可见的边、两端的完整断言和段落证据。[新增样本](../../evals/story-fixture/graph-probe/candidates.json) · [审核记录](../../evals/story-fixture/graph-probe/approvals.json)
- 题库文件 SHA-256 为 c5f14570f83a36eadb7bb49cc4b8800a003becd176fb147db59ef2c0c77bb3ca。两阶段使用同一 Gin 二进制，其 SHA-256 为 47b049756ba5bb51ee0c0b12e1a9de57994b730cb4fbbb89d58cc3c5bde330c3。每题每阶段只取一个结果，读者端走原有路由，生成有随机性。新增内容同时带来策展文字和有向边，单凭本对照不能把文字改进归因给边结构。
- 表中的“取回”要求原始工具回调实际返回含 links 的卡，并能按本作、本版本和当时快照解析对应的 kind、targetId、evidenceId。“引用”要求该卡还出现在读者最终收到的来源列表中。两端的原文与出处摘要在各个 JSON 的 publishedGraphAtTurnSnapshot 中，读者原样收到的文字和卡片在 readerResponse 中。版本 ID 与断言 ID 仅在本隔离库内有意义。[领域工具早晚边界回执](../../evals/story-fixture/graph-probe/domain-receipts.json)

| 提问对象 | 已审有向边与引用依据 | 入图前的工具 | 入图后的工具 | 新边取回 / 引用 |
| --- | --- | --- | --- | --- |
| 斯派克的一瓶药 | 33 → 30，effect，第三段取药连接第四段设饵 | get_event_causes | get_event_causes | 是 / 是 |
| 第七班分便当 | 34 → 31，effect，第三段分食连接第四段通过 | get_context、resolve_entity | get_context 两次 | 否 / 否 |
| 阿澪的怀表 | 35 → 32，payoff，waiting 的颤动呼应 departure 的一格 | get_narrative_links | get_narrative_links | 是 / 是 |

## 三组读者回答

**《星际牛仔》**　“斯派克手里那瓶药是怎么来的，后来又成了什么用场？”

入图前已经答对当时离开的是阿西莫夫和卡特琳娜，以及斯派克后来用药瓶作饵安排交易。末尾又泛称不能确定来路，精确的缺口其实是具体拿取时刻和动作过程。入图后回答为“阿西莫夫和卡特琳娜离开时，斯派克已经顺走了一瓶药，这就是那瓶药的来路。后来，斯派克拿这瓶药作饵，安排了另一笔交易，药瓶由此成了设局的筹码。”它保留了动作与用途，取消了重复的缺口提示。入图后同时引用旧卡和带边的新卡，因此不能断定上述事实只有通过新边才能得到。[入图前回答及回执](../../evals/story-fixture/graph-probe/before/bebop-vial.json) · [入图后回答、边与端点原文](../../evals/story-fixture/graph-probe/after/bebop-vial.json)

**《火影忍者》**　“明明不许给鸣人送饭，为什么分便当这件事反倒让卡卡西判他们通过？”

两次回答都是同一段 214 个 Unicode 字符的正文，包括中间换行。逐字比对可以验证，两次都直接连接了本集第三段和第四段。读者能找到违令分饭、照顾队友和卡卡西看到合作后准许通过的因果解释，但表述依旧是摘录。第二次回合对应的数据库快照有 34 → 31。该问法实际调用两次通用上下文工具，均未返回这张带边的卡。[入图前回答及回执](../../evals/story-fixture/graph-probe/before/naruto-lunch.json) · [入图后回答、边与端点原文](../../evals/story-fixture/graph-probe/after/naruto-lunch.json)

**《潮汐邮局》**　“渡船这一夜前后两次写到阿澪的怀表，结尾那一下跟开头是怎样呼应的？”

入图前写出了“开头的分针只是颤动，结尾才真正走出一格”，并标明这是叙事解读。入图后仍以解读口吻解释了两处呼应，却只说同一细节在离开时再次出现。新卡明确写有“向前走了一格”，该细节没有进入最终文字。两次均未报出分针颤动的精确时刻。这个反例区分了“读者收到了正确引文”和“解释保留了关键动作”。[入图前回答及回执](../../evals/story-fixture/graph-probe/before/tidepost-watch.json) · [入图后回答、边与端点原文](../../evals/story-fixture/graph-probe/after/tidepost-watch.json)

## 独立复核

另一名评阅代理逐项比对六个读者答案、回调与段落，同样确认药瓶题补足“顺走”、火影两次正文及最终引用逐字相同、怀表题虽引用新边却漏掉“走一格”。这三组结论只比较本次预先固定的提问。

在仓库根目录运行下面的离线命令。它校验六个独立业务回合、真实模型回执、问题与范围、最终回答和引用、各阶段的可见断言与边数，以及边的两个端点和逐段来源摘要。结果依次为入图前均无边，入图后返回并引用边的题数为 2/3。

~~~sh
python3 -B evals/story-fixture/graph-probe/probe.py replay
~~~

需要重新进行真实对照时，先按三作复跑口径在新的隔离 story_replay 建立基础样本，并启动对应的本地 Gin（55485）和独立 Pi（55484）。登录测试读者后，给进程提供 DATABASE_URL、STORY_READER_ID 和 STORY_READER_TOKEN。在 28 个当前断言时运行 before，再按审核决定装入图样本，最后运行 after，两阶段使用同一未改动的服务进程、模型和新归档目录。当前正式评测的 34＋7 道题和分数继续按原报告解释。[基础样本构建与登录口径](benchmark-method.md) · [图样本审核与发布口径](../../evals/story-fixture/graph-probe/GRAPH.md)

~~~sh
python3 -B evals/story-fixture/graph-probe/probe.py before --pi-state /path/to/exploration.sqlite --output /tmp/new-graph-runs
# 在隔离库中复放独立审核决定，确认 34 个当前断言和 3 条边
python3 -B evals/story-fixture/graph-probe/probe.py after --pi-state /path/to/exploration.sqlite --output /tmp/new-graph-runs
python3 -B evals/story-fixture/graph-probe/probe.py replay --output /tmp/new-graph-runs
~~~
