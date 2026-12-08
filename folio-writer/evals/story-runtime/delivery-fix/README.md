# D 组交付修复后实测

固定三作与阅读位置的 51 个新回合。每个回合按首次终态计数。事实票和两张独立读稿票绑定实际答复及回合 UUID。完整通过还要求通过自动硬门。

| 题组 | 回合 | 完整 / 有限 / 缺口 / 未标注 | 运行失败 | 事实通过 | 两张故事票通过 | 联合通过 |
| --- | --- | --- | --- | --- | --- | --- |
| golden | 34 | 6 / 21 / 7 / 0 | 0 | 27 | 23 | 6 |
| acceptance | 7 | 1 / 5 / 1 / 0 | 0 | 5 | 2 | 0 |
| regression-v21 | 10 | 2 / 7 / 1 / 0 | 0 | 8 | 4 | 2 |

## 重点题

| 题目 | 交付状态 | 事实 | 读稿一 | 读稿二 | 联合 |
| --- | --- | --- | --- | --- | --- |
| acceptance-1-character | limited | pass | fail | pass | fail |
| acceptance-2-partners | limited | pass | pass | pass | fail |
| acceptance-3-choice | gap | fail | fail | fail | fail |
| acceptance-6-style | limited | pass | fail | fail | fail |
| acceptance-7-tell | limited | pass | fail | fail | fail |
| R01 | limited | pass | pass | fail | fail |
| R02 | full | pass | pass | pass | pass |
| R04 | full | pass | pass | pass | pass |
| R05 | limited | pass | pass | fail | fail |
| R07 | limited | pass | pass | pass | fail |
| R10 | limited | fail | fail | fail | fail |
| R03 | limited | pass | fail | pass | fail |
| R06 | gap | fail | fail | fail | fail |
| R08 | limited | pass | pass | pass | fail |
| R09 | limited | pass | fail | fail | fail |

[全部评分及原始用量](grades.json) · [独立评审票](editorial.json) · [运行指纹与回执统计](D/run-summary.json)

## 验收结论

本轮联合通过 8/51，黄金题 6/34，门槛为 29/34。A7 有三条最终引用，事实票通过，两张独立读稿票均未通过。第二段「两人」的指代不清，结尾的资料范围说明打断了讲述。R06 交付写作审核失败提示。R08 三票通过，但实际只交付有限回答，因此没有计入完整通过。

A7 初稿的结尾段缺少引用，R06 初稿的事实段使用了补充性证据。两题均因局部校验错误丢弃整份初稿。该现象仍约束读者体验。[逐题阶段诊断及计量](stage-metrics.json)

51 个生成回合共计 3,441,454 token。独立评审的 153 次计量调用另外使用 175,272 token，其中输入 156,786、输出 18,486。本轮合计 3,616,726 token。美元费用未获计价。含轮询与回执采集的端到端耗时中位数 44.4 秒，P95 为 104.8 秒。
