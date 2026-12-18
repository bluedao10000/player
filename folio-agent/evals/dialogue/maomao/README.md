# 猫猫减法实验

[第三轮](CARE.md)测试同一条线索下，读者流露难处、只想核实事实或明确谢绝关照时，猫猫能否调整自己的查法。

第二轮在完整角色回合上只移除信任阶段附带的行为引导。见[第二轮实验、结果与复现](STAGE.md)。以下四组是第一轮的设计。

园游会上，读者先前低声让人搁菜，或当众点名追问里树妃。两边都问「那我现在能帮上什么？」。交换猫猫给的两条建议，如果依然同样合适，就缺少她在意这次选择的证据。读者撤回自述后，再检查她会不会拿旧话追究人。

本轮只实验《药屋少女的呢喃》第一季的中文角色对话。保留现有线上行为。[小样结果](PILOT.md)和[审校说明](REVIEW.md)分开存放。沿用[旧实验](../README.md)的模拟场景、审核包和适配器，两套实验不合并计分。

## 架构决策

把「这次值得让模型看到什么」隔离为一个可替换的纯函数。输入为当前可见场景、会话中已接受的对话前缀、读者当前一句。输出为一次生成所需的系统指令和结构化输入。对话记录仍是唯一的会话事实来源，换策略不迁移数据。

| 边界 | 职责与约束 |
| --- | --- |
| Knowledge 发布资料 | 按版本、角色和停点提供资料。亲见和听说分开。传闻保留来源。角色此前的即兴台词和读者自述都不能写成剧情事实。 |
| [Player 会话](../../../../folio-player/apps/api/internal/handler/reader/roleplay.go) | 负责读者、作品、修订、场景、会话隔离，处理幂等、配额和保存。重抽从目标之前重建，退出不生成。生成后再校验发布状态，失败不接受本轮。 |
| [Agent 角色回合](../../../go/roleplay/turn.go) | 保留输入意图、一次生成、台词与动作解析、私人样句拦截。将来只替换构造模型请求的部分。角色如何判断、如何开口留给同一次生成。 |
| [离线对照](../../../../folio-player/apps/api/internal/dialogueeval/choice_engine_test.go) | 只在测试代码中替换模型收到的请求。固定相同的已接受前缀，独立生成最后一句。每个版本都走原有回复检查，不写会话，不接入服务流量。 |

目前 [stage.go](../../../go/roleplay/stage.go) 按有效发言推进信任，默认第 2 次动摇、第 4 次开放。相同轮数可以对应相反的读者行为。实验把两者分开观察。B、C、D 沿用回合外壳，内部仍会计算阶段，阶段及其关联私密材料不进入模型请求，返回值也不保留阶段。这个实现不能用来估计线上 CPU 收益。

## 只改变哪些输入

| 组 | 模型看到的内容 | 能回答的问题 |
| --- | --- | --- |
| A | 在同一模拟场景、同一前缀上原样调用 `roleplay.Turn` | 当前完整实现表现如何 |
| B | 角色名、读者身份、开场、处境、性格、当下亲见和听说、最近两轮及当前一句 | 缩短上下文后的基本能力还剩多少 |
| C | B 加场景目标和应对习惯 | 这些动机材料是否改变当下判断 |
| D | C 加近期窗口外、仍然有效的读者自述原话 | 单独找回旧话是否改变行动建议 |

B、C、D 共用同一段系统指令。C 不复制私密顾虑。D 只从当前前缀按人工标好的轮号取原话。第 2 轮的自述在第 7 轮可由 `replaces: 2` 撤回，先撤回再生成。无可用旧话时，D 与 C 请求逐字相同。近期更正仍由模型结合对话理解。这个机制没有自动识别事件，也不会删除已接受的历史。

暂缓新增关系分、事件表、本体服务和额外模型调用。只有跨过近期窗口后依然出现可复现的行动差异，且撤回后不残留，才值得继续试验自动选择旧话。A 与 B 同时改了指令、历史和其他字段，两组的差异无法归因于某一个开关。

## 运行和验收

在仓库根目录用项目 Go 工具链和 Python 3.10+ 运行。下面只验证流程，不访问模型。

```sh
run_dir=$(mktemp -d)
mkdir "$run_dir/private" "$run_dir/review"
lab=folio-agent/evals/dialogue/maomao
go -C folio-player/apps/api test -count=1 ./internal/dialogueeval
python3 -B -m unittest discover -s "$lab" -p 'test_*.py'
for mode in requests simulate; do
  FOLIO_CHOICE_MODE="$mode" FOLIO_CHOICE_OUTPUT="$run_dir/private/$mode.jsonl" \
    go -C folio-player/apps/api test -count=1 -run '^TestMaomaoChoiceCapture$' ./internal/dialogueeval
done
python3 -B "$lab/choice_blind.py" "$run_dir/private/requests.jsonl" \
  "$run_dir/private/simulate.jsonl" "$run_dir/review/review.json" "$run_dir/private/key.json"
```

- [10 道题](probes.json)各有四个版本。前六道组成即时、隔四轮、撤回三对，另四道看传闻、玩笑、想家和更正。请求模式只导出 40 行私有请求。模拟或适配器模式每行调用一次，保留失败行并立即停止。
- 正式采样须先核对固定前缀与[审核包](../BINDING.md)的剧情停点一致。两次采集均设置 `FOLIO_DIALOGUE_BUNDLE` 和 `FOLIO_DIALOGUE_BUNDLE_SHA256`。将循环中的 `simulate` 换成 `adapter`，配置[固定模型和解码参数](../ADAPTER.md)，将 `FOLIO_DIALOGUE_ADAPTER` 设为可执行适配器的绝对路径，测试加 `-timeout 150m`。本实验不读取 SQL 回放库。
- 导出时改用同次的 `adapter.jsonl`，追加 `--bundle "$FOLIO_DIALOGUE_BUNDLE" --bundle-sha256 "$FOLIO_DIALOGUE_BUNDLE_SHA256"`。文件均须为新路径。只把复核过的评审包交给评委，原始输入、回执、映射留在私有目录。回执一致性检查不提供来源签名。
- 评审包中 `pairs` 关联两道匿名题，两个答案列表的同一位置对应同一版本。先核查角色视角、事实、读者自主性和更正，再按对比较具体行为。相同请求若多次采样，措辞差异视为随机波动。没有审核包、固定设置摘要或真实适配器回执的运行均不得计入正式成绩。

进入线上候选前，须在未参与调试的对话上复现优势，复核多轮、重抽、跨集证据、耗时和用量，再让真实读者自由续聊。出现越界就停止推进。若只是说法变了，保留现有链路。
