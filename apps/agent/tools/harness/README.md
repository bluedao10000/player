# 广州 Folio Harness 运维

日常看 [Ops 指标面板](https://ops.codeiy.com/harness)。先看角色对话和剧情问答各自的当前版本、流量占比和最近评测，再看基线与候选的分差、留出集、延迟和失败原因。评测分数来自固定用例。在线监测使用最近 15 分钟的灰度请求结果，不能据此推断真实用户的共情评分。

## 发起一次评测

在广州主机按需启动对应任务。每次执行都会调用真实模型，两个任务可分别运行。无需 Mac 审批或手工上传 JSON。

```sh
sudo systemctl start folio-harness-eval@role-dialogue.service
sudo systemctl start folio-harness-eval@story-qa.service
sudo journalctl -u 'folio-harness-eval@*.service' -n 30 --no-pager
```

任务按需手动启动一次，不会自动定时执行。单次执行沿用原有时间上限，`propose_compose` 上限 30 秒，`staging_eval` 外层 480 秒且内部超时 450 秒，总时长低于主机 540 秒上限。任务先从训练集生成首轮种子候选，`.candidate` 仅作首轮临时文件并在结束后删除，最终候选保存在单个 artifact 的 `candidateConfig` 中。

角色对话默认使用 v2 套件（`propose-compose-role-dialogue-v2-manifest.json` 与 `role-dialogue-v2.json`，8 条训练加 4 条独立留出，含真多轮与有效前情），角色盲评另发一次模型请求，评估声线、情绪、共情、人设一致性与鲜活度（`liveliness`）五维。需要对比时可通过 `--role-suite v1` 或 `FOLIO_HARNESS_ROLE_SUITE_VERSION=v1` 切回 v1。

剧情问答默认使用 [v2 套件](../../evals/harness/README.md#剧情问答-v2)。部署时将 `propose-compose-story-qa-v2-manifest.json`、`story-qa-v2.json` 和新编译的评测程序一起放入发布目录，使用 `run-once.py story-qa --check` 预检。10 条训练和 10 条独立留出都检查事实依据与段落引用。每次生成回答后至多追加一次盲评，同一次运行中完全相同的盲评输入复用结果。首轮通过并跑完留出最多请求 80 次，第三轮通过并跑完留出最多请求 120 次。两种情况均受原有 450 秒总预算限制，超时会阻止放量。

轮数通过 `FOLIO_HARNESS_EVOLUTION_ROUNDS` 控制，可选 0 到 3。设为 0 时走旧单轮流程，不写入演进字段，角色 v1 即使全局设了 1 到 3 也会强制用 0。设为 1 时只跑首轮，不做后续改写。设为 3 时含首轮在内最多跑 3 轮，角色 v2 与剧情问答默认用 3。

首轮先计算并冻结训练集基线，后续只在训练集上迭代。一轮训练未达标时，程序只根据未达标维度的反馈重新组合候选提示词策略块与安全参数，不做模型训练或权重微调。角色对话在训练和最终评测都要求共情严格提升，且灵动、人设一致性、声线、情绪各自不退。剧情问答只看证据和引用安全。

只有训练集先达标，程序才会跑一次留出集。留出集要求每条留出用例综合分不退，且留出组各维度均值不退。基线已封顶无法继续拉开分差时以 `plateau` 停止。遇到接口异常、超时或中断等技术错误时以 `technical` 立刻停止。新候选与已有候选重复时以 `duplicate` 停止。候选未过安全校验或最终留出不达标时以 `validation` 停止。轮数用完仍未达标时以 `budget` 停止。

非 `passed` 的停止结果都会把 `qualityGate.status` 置为 `FAIL` 并写明原因。失败记录不生成提示词 `.suffix`，但仍同步到 Ops，不会自动重跑，也不动已有模型配置、灰度与回滚。只有完成末轮留出、通过质量和 staging 双门、`evolutionPassed` 为真且 `stopReason` 为 `passed` 才会生成 `.suffix`，由 Go `VerifyArtifact` 与 `render` 最终把关，旧非演进记录保持兼容。若产物与本次轮数对应的演进字段不一致，脚本直接报错退出并阻止同步。

任务执行成功表示完成评测并同步。是否放量以 Ops 记录为准。新记录必须通过质量和 staging 两道门，候选优于基线、留出集无退步，且当前处于基线，才会按会话自动开启 5%。已有灰度不会被新记录替换。重复导入同一 run 不会再次放量。扩大比例和主动回滚通过 Ops 操作。

## 核实上线和回退

```sh
sudo systemctl status folio-harness-sync.timer --no-pager
sudo journalctl -u folio-harness-sync.service -n 20 --no-pager
sudo jq '{expiresAt,releases:[.releases[]|{taskFamily,runId,model,canaryPercent}]}' /var/lib/folio-harness/runtime/release.json
```

对照 Ops 版本、快照和日志里的 runId。每次日志中的计数都是滑动窗口，不能跨轮相加。控制器约每 30 秒读取 Reader 的灰度事件，错误率（包含超时）或超时率超过阈值时自动回退并写入审计，默认阈值均为 5%。当前没有最低样本数，首个请求失败也会触发。若需紧急停止所有灰度，可以停掉定时器和同步任务，暂停新评测，快照在最后一次成功写入后 120 秒过期。恢复定时器前先核对或回滚 Ops 指针，避免重新启用原候选。

## 部署依赖

- `/etc/player-gz/exploration-api.env` 管理当前模型及密钥。评测单元通过 systemd 的 `LoadCredential` 读取，`/etc/folio-harness/runner.env` 只存供应商名、密钥变量名、接口地址和协议，并可选配置 `FOLIO_HARNESS_STAGING_ENABLE_THINKING=true|false|auto`、`FOLIO_HARNESS_STAGING_TIMEOUT_SECONDS`（正整数）、`FOLIO_HARNESS_ROLE_SUITE_VERSION=v2|v1` 和 `FOLIO_HARNESS_EVOLUTION_ROUNDS=0..3`（角色 v2 与剧情问答默认 `3`，角色 v1 强制 `0`）。当绑定为 `qianwen-token-plan` + `chat_completions` 时，`run-once.py` 按「显式 staging 变量 > `provider.env` 中的 `CONTENT_AI_ENABLE_THINKING` / `CONTENT_AI_STREAM_TIMEOUT_SECONDS`（5..120）> `qwen3.8-flash` 线上同款默认（`false` + `75`）」优先级注入，不影响其他厂商或模型，且绝不转发 `provider.env` 中的其他秘密。切换供应商时需保持绑定一致。凭证只传给评测子进程。
- 评测发布目录包含 `propose_compose`、`staging_eval`、`render`、`evaluate.sh`、`run-once.py` 以及两类 manifest 与 fixture（角色对话默认需部署 `propose-compose-role-dialogue-v2-manifest.json` 与 `role-dialogue-v2.json`，如需 `--role-suite v1` 同步保留 v1 文件；`--check` 会按对应版本做预检）。`control/harness.env` 指定 Ops 控制镜像、数据库环境文件路径、网络、API 容器和数据目录。控制器来自 folio-ops 的 `scripts/harness-control.ts` 与 `scripts/harness-sync.sh`。
- `/var/lib/folio-harness/runs` 仅允许主机受信任务写入。只有通过校验的本地记录以及对应的提示词文件才可生效。Ops 导入记录本身不产生提示词文件。
- 更新广州 API 时，在 `/etc/player-gz/runtime.yaml` 保留环境变量 `FOLIO_HARNESS_RELEASE_FILE=/run/folio-harness/release.json` 和只读目录挂载 `/var/lib/folio-harness/runtime:/run/folio-harness:ro`。必须挂载目录才能跟随原子替换。若文件缺失、过期、配置无效或模型不一致，Reader 使用基线。
