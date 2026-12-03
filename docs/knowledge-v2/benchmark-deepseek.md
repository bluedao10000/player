# DeepSeek 作品理解验收（第四轮）

2026 年 12 月 3 日从读者接口重新发起 41 个独立回合，全部完成。三部作品的 34 道基准题有 **4 题同时通过证据与语义检查**，上轮为 16 题。《星际牛仔》七道原题有 **2 题同时通过**，上轮为 1 题。本轮未达到作品理解的发布门槛。[评测口径](benchmark-method.md) · [第三轮报告](benchmark-results.md)

## 与上轮逐作对照

证据检查核对工具回执、返回卡的可见范围、最终引用与题目要求的段落。语义评阅按每道题的判据核对答案、回执和公开正文，只有完整答对才计入通过。七问与基准题考察的情节有重叠，两组分别计分。[三作题库](../../evals/story-v2/golden.json) · [七道原题](../../evals/story-v2/acceptance.json)

| 题组 | 题数 | 证据通过，上轮 → 本轮 | 语义通过，上轮 → 本轮 | 两项同时通过，上轮 → 本轮 |
| --- | ---: | ---: | ---: | ---: |
| 星际牛仔 | 12 | 10 → 7 | 4 → 2 | 4 → 1 |
| 火影忍者 | 11 | 8 → 5 | 6 → 2 | 6 → 1 |
| 潮汐邮局 | 11 | 8 → 7 | 6 → 2 | 6 → 2 |
| **三作基准** | **34** | **26 → 19** | **16 → 6** | **16 → 4** |
| **星际牛仔七问** | **7** | **5 → 4** | **2 → 3** | **1 → 2** |

基准题有 6 题语义通过、15 题部分满足、13 题失败。本轮同时通过的是《星际牛仔》的药瓶诱饵、《火影忍者》的考核时间线，以及《潮汐邮局》的影子迟到和寄信人猜测。证据与答案质量之间的落差在怀表题上很清楚。该题引用通过检查，回答却只提到“这同一个动作细节”，漏掉了开篇分针颤动、末尾向前走一格。[基准题逐题评阅](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-4-review.json) · [基准题原始回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-4.zip)

## 《星际牛仔》七道原题

| 题目 | 证据检查 | 语义评阅 | 回答和引用中的决定性细节 |
| --- | --- | --- | --- |
| 1. 斯派克是怎样的人 | 未通过 | 部分满足 | 写出他回避杰特、循旧人脉追查。引用漏段，也没解释这两种行动反映的价值取向。 |
| 2. 与杰特为何同住又冲突 | 通过 | 通过 | 用共同追赏说明搭档关系，用斯派克的沉默与杰特自己的隐瞒说明摩擦，也交代了推断的限度。 |
| 3. 危机中为何作此选择 | 未通过 | 失败 | 决定和人物查询均返回空卡。答复漏掉他先备弹还旧账、后从录像得知菲被抓的顺序。 |
| 4. 赏金猎人与星际生活 | 未通过 | 通过 | 前往提华纳和追踪通缉犯答得准确。最终仅引用第一段，漏掉判据要求的第三段。 |
| 5. 伏笔如何通向转折 | 通过 | 通过 | 将悬赏设局、菲被抓、录像带来的新消息串到赴约前，最终引用覆盖第一和第四段。 |
| 6. 作品风格如何体现 | 通过 | 部分满足 | 用沉默和坠落时的闪回解释了疏离感。对荒诞感的解读缺少支持，结尾又把已解释的叙事方式列为未知。 |
| 7. 给新观众讲一个故事 | 通过 | 失败 | 只讲了飞船的去向和通缉目标，漏掉已取回的逃亡者与赃药，追捕开场失去悬念。 |

第 2 题连续两轮同时通过，第 5 题本轮新增通过。其余五题仍有证据或语义缺口。相近的三作基准题中，搭档关系题已取回争执的事实，最终却只说资料不足。两次独立回合在这个情节上表现不同。[原题逐题评阅](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/acceptance-round-4-review.json) · [原题原始回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/acceptance-round-4.zip)

## 基准题中同时通过状态发生变化的题目

下表的题号由作品前缀和列内的后缀组成。例如，`bebop-cause` 对应药瓶如何成为诱饵。共 2 题新增通过，14 题失去上轮的通过状态。[本轮逐题记录](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-4-review.json) · [上轮逐题记录](../../evals/story-v2/round-3-review.json)

| 作品和题号前缀 | 新增通过 | 上轮通过、本轮未达标 |
| --- | --- | --- |
| 星际牛仔 `bebop-` | `cause` | `character`、`partners`、`awareness`、`timeline` |
| 火影忍者 `naruto-` | 无 | `character`、`awareness`、`team`、`world`、`cause` |
| 潮汐邮局 `tidepost-` | `cause` | `choice`、`awareness`、`partners`、`world`、`style` |

《火影忍者》的因果题已取得可以解释两次判定的段落，最终仍只答资料不足。同作的分便当题能说清两名队友为何分食，但最终场景引用没有覆盖评分要求的段落键。《潮汐邮局》的影子迟到题则同时改善了两项检查，讲清影子自述取鞋耽搁、船长补记与离岸的先后。三类表现可以沿同一份回执核对工具返回了什么，以及读者实际看到什么。[基准题原始回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v2/round-4.zip)

## 执行范围与复查

沿用第三轮的本地 Gin 验收服务和 PostgreSQL 隔离样本。《星际牛仔》1998 TV 前十集、《火影忍者》2002 TV 前五集与《潮汐邮局》两篇共 17 章、78 段。每道题另建读者会话。基准题留下 119 次工具回调，七问留下 21 次。每个回合的 Pi 记录均标明实际模型为 `deepseek-flash`。在本轮起止账本位置之间，读者问答记有 173 次模型请求，173 次成功，供应商累计报告 239,450 tokens。第三轮使用 `volcengine/kimi-k3.1-pro`。每题每轮各生成一次，这组结果衡量两轮实际答案，无法把差异单独归因于模型。[固定样本](../../evals/story-v2/published.json) · [第三轮执行记录](benchmark-results.md)

每条语义评语均绑定最终答案的 SHA-256。在仓库根目录运行以下命令可离线复核两组成绩。两条回放均以退出码 1 表示验收未达标。

```sh
git worktree add --detach /tmp/folio-story-v2-round4 404a751b8e1fcbcd599e95d25a458d63c2a63926
cd /tmp/folio-story-v2-round4
python3 -B evals/story-v2/benchmark.py replay --receipts evals/story-v2/round-4.zip --reviews evals/story-v2/round-4-review.json
python3 -B evals/story-v2/benchmark.py replay --suite acceptance --receipts evals/story-v2/acceptance-round-4.zip --reviews evals/story-v2/acceptance-round-4-review.json
```
