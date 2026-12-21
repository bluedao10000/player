# FolioHarness 离线基线

`manifest.json` 固定 harness schema、父版本、prompt/policy bundle、离线 runtime、评测套件、随机种子、holdout 和预算。候选配置只有 `promptVersion`、`strategy` 和参数，不能覆盖 verifier、evaluator、fixture、线上 state 或 egress。

`role-dialogue.json` 与 `story-qa.json` 是版本化 fixture set，各自包含独立 holdout。`manifest.json` 和 `story-qa-manifest.json` 分别固定两类评测的 parent、bundle 与预算。Go 包 `folio.local/agent/harness` 的 `RoleplayAdapter` 和 `StoryAdapter` 复用生产离线 Turn/Orchestrator，固定 evidence 工具并记录统一 trace。adapter 只接受注入的模型接口，不会发起网络调用。

```sh
go -C ../../go test ./...
go -C ../../go test ./harness -run 'TestEvaluateAB'
```

`EvaluateAB` 是最小离线 A/B 入口。调用方先用 `DecodeManifest` 和 `DecodeFixtureSet` 读取本目录文件，再传入 baseline 与 candidate 的 `CandidateRunner`。它会对 training 与 holdout 各执行一次，返回每个 fixture 的 trace 和完成/错误比较。candidate 只收到 manifest 的 `CandidateConfig`，holdout 通过副本用于评估，固定集合不会被写回。
