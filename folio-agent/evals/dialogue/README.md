# 猫猫对话离线开发评测

单独的[猫猫减法实验](maomao/README.md)固定对话前缀，只比较角色的下一句。两套实验的组名与判据各自独立。

角色扮演与伴读各 6 题，每题 4 轮。A 为现有链路基线，B 加对话策略，C 加平铺选材，D 加可撤销状态，E 将平铺排序换为一跳关系重排。R02、R03 各版本复用完整首轮，因此每版 47 次生成，五版 235 次，落盘 240 行。

仓库内置资料为模拟快照。离线测试无需数据库、凭证或模型。采样可接入人工审核的本地材料或隔离库回放，详见 [BINDING.md](BINDING.md)。这些运行均属离线开发对照。

## 离线运行

在 `player` 仓库根目录运行，需 Go 和 Python 3。

```sh
run_dir=$(mktemp -d)
mkdir "$run_dir/private" "$run_dir/review"
(cd folio-player/apps/api && go test -count=1 ./internal/dialogueeval)
(cd folio-player/apps/api && FOLIO_DIALOGUE_SIMULATE=1 \
  FOLIO_DIALOGUE_OUTPUT="$run_dir/private/simulated.jsonl" \
  go test -count=1 ./internal/dialogueeval -run '^TestDialogueCapture$')
python3 -B -m unittest discover -s folio-agent/evals/dialogue -p 'test_*.py'
python3 -B folio-agent/evals/dialogue/blind.py "$run_dir/private/simulated.jsonl" \
  "$run_dir/review/simulated.json" "$run_dir/private/simulated-key.json"
```

已获授权的模型适配器用独立绝对路径接入，同次锁定模型版本、解码和预算。适配器每次从 stdin 读取一行 JSON，包含 `system` 字符串及结构化 `input`。stdout 返回单个 JSON 对象，含 `id`、固定版本 `model`、`text`，可附非负整数 `ttft_ms`、`input_tokens`、`output_tokens` 及小写十六进制 `settings_sha256`。角色的 `text` 是 Go 角色链路要求的 JSON 字符串，伴读返回正文。仓库附带的适配器见 [ADAPTER.md](ADAPTER.md)。

```sh
(cd folio-player/apps/api && FOLIO_DIALOGUE_ADAPTER=/absolute/path/to/adapter \
  FOLIO_DIALOGUE_OUTPUT="$run_dir/private/sampled.jsonl" \
  go test -count=1 -timeout 90m ./internal/dialogueeval -run '^TestDialogueCapture$')
python3 -B folio-agent/evals/dialogue/blind.py "$run_dir/private/sampled.jsonl" \
  "$run_dir/review/sampled.json" "$run_dir/private/sampled-key.json"
```

## PostgreSQL 可见性检查

将 `KNOWLEDGE_TEST_DATABASE_URL` 设为隔离的 PostgreSQL 库连接串，账户须能创建测试 schema。从 `player` 根目录运行以下命令。

```sh
(cd folio-player/apps/api && go test -count=1 -v ./internal/dialogueeval \
  -run '^TestPlayerReadContextCompanionVisibility$')
```

检查通过站点 `ReadContext` 将合成发布快照交给伴读链路，并记录模型实际收到的输入。隔离库实测发现，同章后段没有揭示标记的正文可能进入聚焦场景的 A 基线输入。正式比较前须在真实发布资料上复核这一边界。

## 导出与保密

`cases.json` 只含开发题，`cuts.json` 是模拟可见资料，`rubric.json` 由保管人留存。导出验证题目与顺序、题集与资料哈希、模型与设置摘要一致性、调用数、共享首轮和失败记录。有失败或缺行时保留原始记录并停止导出。省略设置摘要时，操作者需另证解码与预算一致。

导出已绑定的运行时，同时传入 `--bundle /absolute/path/to/bundle.json` 与 `--bundle-sha256 "$pinned_sha256"`。`pinned_sha256` 使用采样时独立保存的整文件原始字节摘要。审核文件字段沿用 [BINDING.md](BINDING.md) 中的拼写，题目和评分依据仍读取仓库文件。

工具随机排列 84 组完整四轮对比并随机分配左右。每个版本对的 R02、R03 共用左右顺序，由保管人以同一对分支交给评委。评委看到匿名编号、入口、停点、可见材料和两侧对话，有动作的角色回复还会显示动作。保管人私存原始 JSONL、版本对照表和评分依据。输出路径须是新文件，文件初始权限均为 `0600`。发送前人工检查回复可能自行说出的版本、提示词或评分。同一题的不同版本对分给不同评委，避免通过重复回答反推版本。评委只收分配到的对比与适用量表。

私有对照表按版本与入口统计调用数、整轮耗时 P95、首字 P95 和输入输出 token，R03 复用首轮只计入 R02 一次。P95 取观测值排序后向上取整的第 95 百分位，`samples` 标注覆盖数。只有同时提供 `--input-usd-per-million`、`--output-usd-per-million`，且该组所有模型调用均有两项 token 用量时，才估算美元总费用和单轮均费。模拟仅记录模拟调用数，报表不作发布判定。

## 复核门槛

- 两位评委独立交偏好（左／右／平）、决胜轮次与原句、双方硬错误及适用维度分。偏好分歧由第三人裁定，三方各异算平局。分项争议取三人中位数，事实争议由审校核源。
- 开发集把 R02、R03 合为一票，两支偏好相反算平局，任一分支硬错误均阻断。候选对 A 至少胜 8/11。E 对 D 也须胜 8/11，并能把改善追溯到选材与答句。
- 正式留测须独立封存 24 组，候选对 A 至少胜 18/24 且每入口至少胜 8/12。E 对 D 同线。每入口适用维均分至少 4/5，硬错误为零。既有回归、真实观众试聊和成本耗时须分别复核。预设为各入口单轮均费及完成耗时 P95 均不超过 A 的 110%，模型调用数不增。模拟运行和开发集筛选不能作为发布证据。
