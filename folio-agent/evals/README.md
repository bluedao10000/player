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
