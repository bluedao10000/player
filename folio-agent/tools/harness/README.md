# 广州 Folio Harness 运维

日常看 [Ops 指标面板](https://ops.codeiy.com/harness)。先看角色对话和剧情问答各自的当前版本、流量占比和最近评测，再看基线与候选的分差、留出集、延迟和失败原因。评测分数来自固定用例。在线监测使用最近 15 分钟的灰度请求结果，不能据此推断真实用户的共情评分。

## 发起一次评测

在广州主机按需启动对应任务。每次执行都会调用真实模型，两个任务可分别运行。无需 Mac 审批或手工上传 JSON。

```sh
sudo systemctl start folio-harness-eval@role-dialogue.service
sudo systemctl start folio-harness-eval@story-qa.service
sudo journalctl -u 'folio-harness-eval@*.service' -n 30 --no-pager
```

任务先从训练集生成和选择候选，再让同一真实模型分别运行基线和候选，包含固定留出集。角色盲评另发一次模型请求，分别看声线、情绪、共情和人设一致性。剧情问答当前只计证据与引用安全。每类只有一条训练用例和一条留出用例，适合小流量验证。

任务执行成功表示完成评测并同步。是否放量以 Ops 记录为准。新记录必须通过质量和 staging 两道门，候选优于基线、留出集无退步，且当前处于基线，才会按会话自动开启 5%。已有灰度不会被新记录替换。重复导入同一 run 不会再次放量。扩大比例和主动回滚通过 Ops 操作。

## 核实上线和回退

```sh
sudo systemctl status folio-harness-sync.timer --no-pager
sudo journalctl -u folio-harness-sync.service -n 20 --no-pager
sudo jq '{expiresAt,releases:[.releases[]|{taskFamily,runId,model,canaryPercent}]}' /var/lib/folio-harness/runtime/release.json
```

对照 Ops 版本、快照和日志里的 runId。每次日志中的计数都是滑动窗口，不能跨轮相加。控制器约每 30 秒读取 Reader 的灰度事件，错误率（包含超时）或超时率超过阈值时自动回退并写入审计，默认阈值均为 5%。当前没有最低样本数，首个请求失败也会触发。若需紧急停止所有灰度，可以停掉定时器和同步任务，暂停新评测，快照在最后一次成功写入后 120 秒过期。恢复定时器前先核对或回滚 Ops 指针，避免重新启用原候选。

## 部署依赖

- `/etc/player-gz/exploration-api.env` 管理当前模型及密钥。评测单元通过 systemd 的 `LoadCredential` 读取，`/etc/folio-harness/runner.env` 只存供应商名、密钥变量名、接口地址和协议。切换供应商时需保持绑定一致。凭证只传给评测子进程。
- 评测发布目录包含 `propose_compose`、`staging_eval`、`render`、`evaluate.sh`、`run-once.py` 和两类 manifest 与 fixture。`control/harness.env` 指定 Ops 控制镜像、数据库环境文件路径、网络、API 容器和数据目录。控制器来自 folio-ops 的 `scripts/harness-control.ts` 与 `scripts/harness-sync.sh`。
- `/var/lib/folio-harness/runs` 仅允许主机受信任务写入。只有通过校验的本地记录以及对应的提示词文件才可生效。Ops 导入记录本身不产生提示词文件。
- 更新广州 API 时，在 `/etc/player-gz/runtime.yaml` 保留环境变量 `FOLIO_HARNESS_RELEASE_FILE=/run/folio-harness/release.json` 和只读目录挂载 `/var/lib/folio-harness/runtime:/run/folio-harness:ro`。必须挂载目录才能跟随原子替换。若文件缺失、过期、配置无效或模型不一致，Reader 使用基线。
