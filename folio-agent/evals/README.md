# 对话评测

在 folio-agent 下离线核对角色视角、历史记忆、重抽、跨集问答证据与固定输入指纹。

```sh
go -C go test -count=1 ./roleplay ./exploration
go -C go run ../evals/reader-quality/capture.go < evals/reader-quality/cases.json
```

角色多轮采样使用 `go -C go run ../evals/role-dialogue/candidate.go /绝对路径/模型适配器`，
从标准输入读取含 scene 和 questions 的 JSON。适配器接收 system 与 input，返回包含 id、model 和 text 的 JSON。

[猫猫对话离线开发评测](dialogue/README.md)覆盖角色扮演、伴读和匿名四轮对比。Go 测试位于 Player 的 `apps/api/internal/dialogueeval`，默认无外部调用。

[角色陪聊评测](companionship/README.md)包含固定历史配对、自由连续对话、正向分享保留样本和离线回放。
