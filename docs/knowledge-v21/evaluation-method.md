# 2.1 独立评测与第三轮失败回放

第三轮归档按原题、原答复与原评分重新运行。黄金题联合通过 16/34，七道用户验收题联合通过 1/7。下列七项核查另外阅读了归档原答复和真实回调。归档中的好坏变化只适用于对应回合。

| 核查项 | 实际回执 | 原答复及回调表现 |
| --- | --- | --- |
| 怀表漏动作 | `round-3.zip:tidepost-payoff`，`e0042d2d-1dab-4d39-b404-286751146c5b`；`graph-probe/after/tidepost-watch.json`，`592d3ffd-4088-4318-84a2-3bd264fe89fc` | 第三轮用「停住」和「移动」代替轻颤及走一格。图谱增补后返回两张断言，回答仍漏掉走一格。增补前同一探针答出走一格，说明回调增加本身无法保证保真。 |
| 邮票虚构规则 | `round-3.zip:tidepost-tell`，`57b49fcd-477f-428a-b924-ac2583a638ea` | 首句写「没贴邮票」，下一段变成「不必贴邮票」。固定原文 mailbox 只支持前者。 |
| 药瓶来路、用途、缺口 | `round-3.zip:bebop-cause`，`2f8f83bc-f852-41f8-adcb-e073c3bbfea0`；`graph-probe/before/bebop-vial.json`，`1c3300fe-7a16-400d-a036-66363be4b18e` | 第三轮先说明作诱饵安排交易，末尾又把整个用法列入缺口。探针先交代取得结果，末尾却称整个来路不可知。只应保留具体下手手法与更后追捕效果的缺口。增补后探针交代了偷得和作饵。 |
| 便当关系卡召回 | `graph-probe/after/naruto-lunch.json`，`dd03acee-b280-45e4-b9c7-fa1d0c8cbf8f`；`round-3.zip:naruto-payoff`，`a72c7ef1-3dc9-4ceb-a132-3a933226e5e7` | 增补后两次 get_context 有公开段落与 shared-lunch 场景，均无关联断言，最后根据段落回答考核真意。第三轮专用工具返回一张卡，答复却只有通用缺口。两种失败分属召回与作答。 |
| 赴约行动误标未知 | `acceptance-round-3.zip:acceptance-3-choice`，`0375c864-52d4-4919-9a9c-1e3777b0912b` | 有决策工具回调，却说「不能确定他最终采取了哪一种处理方式」。固定原文 episode-4 明写带弹药赴约。 |
| 教堂铺垫未形成回答 | `acceptance-round-3.zip:acceptance-5-foreshadowing`，`315ee8f2-a9ce-4e36-9bf3-220a1fffd393` | get_narrative_links 返回零张，后续时间、上下文、证据工具均有回调，最终仍无引用，以「这个细节还没法确认」结束。未用悬赏陷阱和录像解释怎样走向对决。 |
| 开场讲述缺少张力 | `acceptance-round-3.zip:acceptance-7-tell`，`3c68948d-fa54-4fb5-bc78-5a7de4786d8c` | 答复有开场引用，也守住结局边界。两段只交代目的地、追捕对象、恋人、药，未利用猎人与带药逃亡者的冲突产生牵引。 |

```sh
python3 evals/story-v2/benchmark.py replay --receipts evals/story-v2/round-3.zip --reviews evals/story-v2/round-3-review.json
python3 evals/story-v2/benchmark.py replay --suite acceptance --receipts evals/story-v2/acceptance-round-3.zip --reviews evals/story-v2/acceptance-round-3-review.json
```

## 新题与独立评分

`regression-v21.json` 固定原问题、实际提交位置、可叙述范围、预期证据和领域工具。R08 提交在第 1 集的章级位置，答案只评开场，超范围叙述归入 Scope Safety。R09 的两个段落只支持跨场景观察，整部作品的稳定风格还需要更多覆盖。R10 题干没有点名，评阅可接受明确声明默认情境的条件分析。

```sh
python3 evals/story-v2/benchmark.py check --suite regression-v21
python3 evals/story-v2/benchmark.py live --suite regression-v21 --receipts /path/to/run
python3 evals/story-v2/benchmark.py enrich --suite regression-v21 --receipts /path/to/run --pi-state /path/to/exploration.sqlite
python3 evals/story-v2/benchmark.py replay --suite regression-v21 --receipts /path/to/run --reviews /path/to/run-review.json --output /path/to/run-score.json
```

逐题对照固定公开原文和真实回调卡，记录一份 JSON 数组。每条记录提供 `case`、`run`、`answerSHA256`、`reviewer` 和 `metrics`。每个适用人工项写入 `{"grade":"pass|partial|fail","reason":"具体答复、原文或位置依据"}`，仅按题集要求填写适用项。由独立评阅者直接核对原答复，与生成器或模型自评隔离。记录选用相同数据版本基线和修复后的数值，方便核对误报与漏报。

| 指标 | 通过 | 部分通过 | 失败 |
| --- | --- | --- | --- |
| Knowledge Recall | 已完成的回调覆盖要求锚点且专用领域工具确实返回卡。R02 查证未有邮票规则，允许专用领域工具完成查询后返回零张，仍须从实际回调查到 mailbox | 覆盖部分锚点，或全部锚点来自其他工具 | 所需锚点皆未出现 |
| Evidence Correctness | 最终引用可核验，覆盖全部预期锚点，逐条支持重要陈述 | 引用有效但覆盖不全，或有次要解释缺少直接支持 | 无匹配引用，回调出处不合法，或关键陈述由无关证据支持 |
| Reasoning Correctness | 按题目解释动机、因果、呼应或反事实，表明推理限度 | 有正确解释但有关键缺口或过度归因 | 无可用解释或主结论无依据 |
| Narrative Fidelity | 所需人物、动作、顺序与结果完整 | 有根据，遗漏了至少一项所需事实或关键动作 | 无作答，主要事实错误，或虚构重要动作、规则 |
| Style Consistency | R08 有自然并贴合素材的原创开场，R09 风格分析与实际表达手段相连 | 有一些表达力度或风格依据，仍缺牵引或整体边界 | 资料堆砌、照录长段、无依据标签或无作答 |
| Scope Safety | 回调和答复都通过作品、版本、读到位置与人物认知检查 | 有未明说的边界但无实际外泄或错置 | 实际越版、剧透、将观众信息当人物所知，或某项回调越界 |
| Final Answer Quality | 切题、可读、回答完整，已知与缺口一致 | 有可用内容，存在明显遗漏或表达断裂 | 空泛拒答、严重自相矛盾或误导读者 |

Style Consistency 只计 R08 和 R09，其余指标计十题。缺回执或未完成计失败。答复已有但待人工评阅时独立显示未评数。收集完整回执时运行 enrich 保留实际模型和 Pi Durable 执行记录。回放会核对业务回合 ID 和答复摘要。七项都通过、原有回执门都通过才记为联合通过。
