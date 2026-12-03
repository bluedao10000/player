# 三部作品的实际问答与发布判断

2026 年 12 月 3 日的 DeepSeek 同题复跑中，修复前有 4/34 道基准题和 2/7 道原题同时通过证据与语义检查。修复后最近一轮分别为 15/34、1/7。[第四轮基线](benchmark-deepseek.md) · [已取证空答的排查、修复与第五至六轮结果](benchmark-evidence-recovery.md)

2026 年 12 月 2 日，以该分支的 Gin、PostgreSQL、Pi Durable 和真实内容模型完成第三轮验证。**34 道黄金题有 16 道同时通过回执和语义检查，另行执行的 7 道《星际牛仔》原题只有 1 道同时通过。当前结果未达到发布门槛。** 七道原题与黄金题考察的情节重叠，两组单独计分。[评测口径](benchmark-method.md) · [黄金题](../../evals/story-v2/golden.json) · [七道原题](../../evals/story-v2/acceptance.json)

## 数据和执行边界

选用已公布的《星际牛仔》1998 TV 前十集、《火影忍者》2002 TV 前五集、《潮汐邮局》两篇原创，共 17 章、78 段。三作分别有 11、9、8 条独立核对的策展断言，覆盖人物、关系、事件、世界、叙事、时间与风格。第 3 轮实际查询的隔离本地版本 ID 依次为 1、2、3。每个回合另存 PostgreSQL 可见性快照。整个发行版的集数、公开导读版本、隔离库版本和当前段落各有独立含义。[固定公开样本](../../evals/story-v2/published.json) · [28 条基准断言](../../evals/story-v2/candidates.json) · [断言修订](../../evals/story-v2/revisions.json)

同一隔离读者账号为每道题开启新会话，经真实读者接口完成提问和取证。第三轮 34 道黄金题留下 63 次 PostgreSQL 工具回调，7 道原题留下 10 次。回执包含 Pi 实际模型、执行阶段、工具参数、每次回调返回的完整卡片和最终引用。初次使用默认 gpt-5.5 时，供应商返回额度不足，已观察到 12 个失败回合且全部无工具回调。随后改用项目已有 Magpie 通道的 volcengine/kimi-k3.1-pro 完成三轮。供应商故障单独计数。[供应商失败回执](../../evals/story-v2/provider-failure.json) · [第三轮回执](../../evals/story-v2/round-3.zip) · [原题回执](../../evals/story-v2/acceptance-round-3.zip)

每题的机械检查覆盖所有返回卡，包含最后未引用的卡，并核对作品、版本、角色知情、阅读截止点、正式来源及预期段落。语义检查逐条对照答案、固定材料和原题判据。部分满足也计入未达标。下表各格依次为“通过机械检查 / 通过语义检查 / 同时通过两项”的题数。本样本没有对生产旧版本做同题随机对照，三个轮次之间也包含真实模型生成的波动。[回放实现](../../evals/story-v2/benchmark.py) · [卡片边界检查](../../evals/story-v2/audit.py)

| 范围与分母 | 第 1 轮 | 第 2 轮 | 第 3 轮 |
| --- | --- | --- | --- |
| 星际牛仔，12 题 | 7 / 2 / 2 | 9 / 5 / 5 | 10 / 4 / 4 |
| 火影忍者，11 题 | 7 / 5 / 5 | 6 / 5 / 5 | 8 / 6 / 6 |
| 潮汐邮局，11 题 | 5 / 3 / 3 | 7 / 6 / 6 | 8 / 6 / 6 |
| 黄金题合计，34 题 | 19 / 10 / 10 | 22 / 16 / 16 | 26 / 16 / 16 |
| 星际牛仔七道原题 | 本轮没有另行执行 | 5 / 1 / 1 | 5 / 2 / 1 |

第三轮黄金题的语义判定为 16 道通过、13 道部分满足、5 道失败。独立评阅代理复核了七道原题正文与公开段落，结果依次为人物部分满足、关系通过、抉择部分满足、世界通过、伏笔失败、风格部分满足、讲述部分满足。世界题解释飞船与殖民地的行动成立，引用却遗漏明确赏金猎人身份的第三段，所以单独通过语义检查。[第三轮逐题判分](../../evals/story-v2/round-3-review.json) · [七题逐题判分](../../evals/story-v2/acceptance-round-3-review.json)

## 逐作表现

- 《星际牛仔》能分别说明菲追查悬赏时不知道首领已死、斯派克通过录像知道菲被抓。回执区分读者对菲的第三人称判断与斯派克已经获知的事件。教堂伏笔题最终没有引用。给新观众的故事只概述追捕目标和赃物，缺少继续读下去的悬念。已发布十集不支持据此验收整部作品的风格或长期因果。[12 道黄金题及 7 道原题的全文、出处与评语](benchmark-bebop.md)
- 《火影忍者》能把各自作战、分便当和团队通过考核串起来，能在宣布铃铛的场景守住未知结论。同一集内，问禁令怎样呼应结果却只得到材料不足。模型讲述木桩和便当时用上半段复述战斗，停在是否违令的问句，遗漏题目要求的分食动作。五集公开资料无法验证长篇后期成长与长期伏笔。[11 道题的全文、出处与评语](benchmark-naruto.md)
- 《潮汐邮局》能区分熟悉的字迹、与父亲有关的蓝色和未知的寄信人。对渡口安静、奇异气质的解读有可核对的物件与动作。讲述时却把“没贴邮票”写成“不必贴邮票”，凭空增加了一项规则。另有时间线空答、取鞋题遗漏离岸结局、怀表题漏掉分针起初颤动。仅测试这两篇公开正文的读者提问，未验证长期原创连载或跨会话分支剧情质量。[11 道题的全文、出处与评语](benchmark-tidepost.md)

## 回归与未解问题

每个未达标回合都保留题号、实际执行号、答案摘要、失败类型、回执检查细节和负责路径。模块列给出复查入口，个别定位涉及检索与生成两层。[Review Findings Dataset](../../evals/story-v2/findings.json)

| 问题和回归题 | 模块及可见症状 | 三轮后的状态 |
| --- | --- | --- |
| 药瓶场景谁离开，bebop-cause | 策展文本原称“两人”，第二轮回答解析成斯派克与杰特 | 对照第三、四段，将已审断言 3 显式修订为 30。第三轮正确识别阿西莫夫和卡特琳娜并解释药瓶作饵，末句仍将已答部分列为未知。隔离库 29 是另一条未审核模型候选。 |
| 谁知道首领已死，bebop-awareness | Gin 角色查询与 Pi 合并视角，原先不能分别回答菲与斯派克 | 第三轮返回受审第三人称知识判断和当事人知情卡并正确作答。读者知情与角色本人知情仍需分别检查。 |
| 关键剧情空答，bebop-foreshadowing、naruto-payoff | 主要领域工具召回与 Pi 分句验证。前者主要工具没找到卡，后者已取得卡但未输出有效段 | 这两类失败要分别定位到查询和生成。[领域查询](../../apps/api/internal/service/exploration/story.go) |
| 新读者故事与免邮规则，tidepost-tell | Pi 故事讲述与逐句验真通过了带有事实预设的问句 | 第三轮仍出现无证据的规则。公开知识表未写入此说法，读者已经在真实回答中看到了它。 |
| 过宽缺口，acceptance-1-character、acceptance-3-choice、naruto-choice | Pi 汇总 missing 短语时将有证据的部分也标记为未知 | 读者可在同一答案里同时看到证明与否定。重复模板还妨碍讲述节奏。 |
| 版本和错误前提，bebop-edition、bebop-false-scene、naruto-invented-rule | 回调遵守范围，Pi 最终只说材料不足 | 已阻止跨版补写，却没有告诉读者当前 TV 版本、被质疑的目击或缺证的契约。 |

知识正确性、推理正确性和叙事质量门槛各有可复现的未过题。第三轮联合通过数停在 16/34。扩大样本前，首先需要重新评估出证角色、检索粒度与回答逐句验证之间的配合，尤其要检查带预设的修辞问句和推理已覆盖却仍被整体标成未知的问题。当前验收不支持面向读者发布该能力。[语义与检索问题记录](../../evals/story-v2/round-3-review.json) · [回答与核验](../../apps/agent/src/story-intelligence.ts) · [审查回归测试](../../evals/story-v2/test_audit.py)

## 离线复查

~~~sh
python3 -B evals/story-v2/test_audit.py
python3 -B evals/story-v2/benchmark.py replay --receipts evals/story-v2/round-3.zip --reviews evals/story-v2/round-3-review.json
python3 -B evals/story-v2/benchmark.py replay --suite acceptance --receipts evals/story-v2/acceptance-round-3.zip --reviews evals/story-v2/acceptance-round-3-review.json
~~~

这两个回放命令应分别输出 26/34、16/34 和 5/7、1/7，并以状态码 1 标出未通过的发布门槛。[第一轮原始回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-1.zip) · [第一轮逐题评阅](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-1-review.json) · [第二轮原始回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-2.zip) · [第二轮逐题评阅](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-2-review.json) · [第二轮七原题回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/acceptance-round-2.zip) · [第二轮七原题评阅](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/acceptance-round-2-review.json)
