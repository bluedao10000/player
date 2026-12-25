# 对话评测

在 folio-agent 下离线核对角色视角、历史记忆、重抽、跨集问答证据与固定输入指纹。

```sh
go -C go test -count=1 ./roleplay ./exploration
go -C go run ../evals/reader-quality/capture.go < evals/reader-quality/cases.json
```

角色多轮采样使用 `go -C go run ../evals/role-dialogue/candidate.go /绝对路径/模型适配器`，
从标准输入读取含 scene 和 questions 的 JSON。适配器接收 system 与 input，返回包含 id、model 和 text 的 JSON。

[角色陪聊评测](companionship/README.md)提供固定历史和连续对话用例，默认离线运行。

[回复送达用例](reply-contract/replies.json)由 `go test ./roleplay` 检查，每条都必须原样送达。带 `finding` 的是语义有问题的回复，留给质量评测打分。

## FolioHarness 离线递归优化基线

`harness/` 固定两类任务的 manifest、训练 fixture 和 holdout fixture。Go 包
`folio.local/agent/harness` 提供 `RoleplayAdapter` 与 `StoryAdapter`，复用线上领域
执行器的注入接口，记录统一 `folio-trace/v1`。adapter 默认禁止网络工具和生产状态写入。

```sh
go -C go test -count=1 ./harness
go -C go vet ./...
```

角色质量字段包含声线、情绪、共情、角色一致性和鲜活度。语义分数由离线 `MetricsHook` 或盲评器
提供，默认不会伪造通过分数。剧情问答同时记录 evidence、citation safety、parser binding
和 follow-up。候选只能携带 prompt/model/strategy 配置，不能修改回复硬校验、评测器、fixture、
线上状态或工具出口，也不允许向 candidate prompt 写入 grader verdict。P2 离线 Propose–Compose
示例见 `harness/README.md` 与 `harness/propose_compose.go`。
