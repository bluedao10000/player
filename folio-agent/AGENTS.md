# folio-agent 开发约定

## 回复校验

拦截和质量评价是两件事，不要合并。

- **硬校验**只在 `go/roleplay/guard.go`，仅限空回复、超长、大段照搬私密语料。命中后带原因重写一次，仍不合格才失败。
- **语义问题**（传闻说成事实、编造、语气、人设、口癖等）不得拦截、重写或丢弃回复，也不得用关键词、正则或字面重合判断后影响当前回复。
- 发现坏回复时，依次考虑：调整给模型的材料（`Knowledge.kind`、`Knowledge.source`、揭示阶段）、调整提示词、在评测中新增用例。
- 新增或收紧硬校验须先得到仓库所有者明确批准，并在 PR 中说明误拦截的影响。
- 质量观察只能返回发现，不能返回“通过/拒绝”，也不能让回复失败。

`evals/reply-contract/replies.json` 中的每条回复都必须原样送达，包括带 `finding` 的坏例子。`finding` 供评测使用。不要为了让新规则通过而删改用例。

## 同步

修改 `go/` 后运行 `sh tools/release-go.sh ../folio-player/apps/api/third_party/folio-agent`，不要手改副本。
