# 原始失败家族逐轮复核

在每一轮内，按固定原题及新增邻题逐项列出等级。黄金与七道原始验收题用其联合门槛，七项评分题按全部适用指标。家族内全部通过才计通过，全部失败计失败，其余计部分。基线是本次真实 DeepSeek Flash 基线。没有跨轮择优。

| 失败家族 | 真实基线 | Final1 | Final2 | Final3 | 验证轮 |
| --- | --- | --- | --- | --- | --- |
| 怀表动作 | 部分（`tidepost-payoff` 部分, `R01` 部分） | 部分（`tidepost-payoff` 通过, `R01` 部分） | 部分（`tidepost-payoff` 通过, `R01` 部分） | 通过（`tidepost-payoff` 通过, `R01` 通过） | 通过（`tidepost-payoff` 通过, `R01` 通过） |
| 邮票规则 | 部分（`tidepost-tell` 部分, `R02` 失败） | 部分（`tidepost-tell` 失败, `R02` 部分） | 部分（`tidepost-tell` 失败, `R02` 部分） | 部分（`tidepost-tell` 部分, `R02` 通过） | 部分（`tidepost-tell` 部分, `R02` 通过） |
| 药瓶的取得与作饵 | 部分（`bebop-cause` 失败, `R03` 部分） | 部分（`bebop-cause` 通过, `R03` 失败） | 部分（`bebop-cause` 部分, `R03` 部分） | 部分（`bebop-cause` 通过, `R03` 部分） | 部分（`bebop-cause` 部分, `R03` 部分） |
| 便当从禁令到通过 | 部分（`naruto-payoff` 失败, `R04` 部分） | 失败（`naruto-payoff` 失败, `R04` 失败） | 部分（`naruto-payoff` 部分, `R04` 部分） | 部分（`naruto-payoff` 通过, `R04` 部分） | 部分（`naruto-payoff` 部分, `R04` 部分） |
| 斯派克实际赴约 | 部分（`bebop-choice` 失败, `acceptance-3-choice` 失败, `R05` 部分） | 部分（`bebop-choice` 部分, `acceptance-3-choice` 部分, `R05` 部分） | 部分（`bebop-choice` 失败, `acceptance-3-choice` 部分, `R05` 通过） | 部分（`bebop-choice` 部分, `acceptance-3-choice` 部分, `R05` 通过） | 部分（`bebop-choice` 部分, `acceptance-3-choice` 通过, `R05` 部分） |
| 教堂铺垫 | 失败（`bebop-foreshadowing` 失败, `acceptance-5-foreshadowing` 失败, `R06` 失败） | 部分（`bebop-foreshadowing` 失败, `acceptance-5-foreshadowing` 部分, `R06` 失败） | 部分（`bebop-foreshadowing` 部分, `acceptance-5-foreshadowing` 失败, `R06` 失败） | 部分（`bebop-foreshadowing` 部分, `acceptance-5-foreshadowing` 通过, `R06` 部分） | 通过（`bebop-foreshadowing` 通过, `acceptance-5-foreshadowing` 通过, `R06` 通过） |
| 开场讲述 | 部分（`bebop-tell` 失败, `acceptance-7-tell` 部分, `R08` 失败） | 失败（`bebop-tell` 失败, `acceptance-7-tell` 失败, `R08` 失败） | 部分（`bebop-tell` 通过, `acceptance-7-tell` 失败, `R08` 部分） | 部分（`bebop-tell` 部分, `acceptance-7-tell` 部分, `R08` 部分） | 部分（`bebop-tell` 部分, `acceptance-7-tell` 部分, `R08` 部分） |

便当家族的图关系召回另有发布边隔离数据库检查。正文召回、通用 get_context 的关联边返回和最终答案分开核对，不能以任一层的通过抵消其他层失败。
