# Folio Agent

Go 模块负责角色知情范围、声纹约束、重抽和基于证据的剧情问答。
Knowledge 直接引用 go 目录。Player 使用相同代码的源码副本。

## 对话上下文

角色用亲历、听说和推断区分信息来源。遇到假设，按角色立场作选择并解释原因。问起别人说了什么时，有听过的大意就用角色口吻转述。只有大意时不补写原话，连大意也缺少依据时就直接说不清楚。读者的说法和角色即兴回应可以延续对话，不能充当原作证据。

剧情问答按问题选择证据，读者点名哪一集就优先回答那一集。跨集问题交代不同事件各自的出处。提问、对话历史和追问建议都沿用同一套规则。阅读位置只帮助定位，不决定哪些事实可以回答。离线对照实验固定输入，便于复现。

## 回复自检

角色回复在写入 State 前会经过确定性验证。它会保留上下文取消和空回复错误，阻止私有声纹样本泄露，并对 heard、inferred、unknown 知识的长句直接复述做证据来源检查。短句、自然改写和无法确定的语义保持放行，避免把角色表演变成关键词过滤。验证器不评判幽默、吐槽、暧昧、二次元梗、情绪浓度或角色口吻。

需要独立语义审读时，调用 TurnWithVerifier 或 RerollReplyWithVerifier 注入 ReplyVerifier。验证失败不会写入对话状态，现有 Turn 和 RerollReply 保持默认行为并启用确定性验证。

## 本地验证与同步

```sh
go -C go test ./...
sh tools/release-go.sh ../folio-player/apps/api/third_party/folio-agent
```

[离线评测](evals/README.md)可检查角色对话和固定证据下的问答请求。

## FolioHarness 离线优化基线

`evals/harness/` 保存 role-dialogue 和 story-qa 的 manifest、固定 fixture 与 holdout，以及 P2 离线 Propose–Compose 示例。
`go/harness` 提供复用 `Turn` 和 `Orchestrator` 的离线 adapter、统一 `folio-trace/v1` trace、最小 A/B
runner 与有界预算的 Propose–Compose 生成器。adapter 默认禁止网络工具和生产状态写入，候选只能携带 prompt/model/strategy 配置，且不会接触 holdout 或把 grader verdict 写入 candidate prompt。

```sh
go -C go test ./harness
go -C go test ./harness -run 'TestEvaluateAB|TestGenerator'
```

## 按需启动设定卡制图服务

Knowledge 的 `knowledge companion-media step` 使用此服务提交图片任务并确认用量。
使用 Node 24.13+（24.x），分别设置 FOLIO_AGENT_TOKEN_PRODUCER 与 FOLIO_AGENT_TOKEN_USAGE。
令牌使用不同的 32 至 128 位字母、数字、下划线或短横线组合。
制图需 ARK_API_KEY，验图需 DEEPSEEK_API_KEY 或 VISION_AI_API_KEY。引用已发布图片时设置 COMPANION_MEDIA_REFERENCE_API。

```sh
npm ci
npm run check
FOLIO_MEDIA_DIR="$PWD/.local/media" AGENT_DB_PATH="$PWD/.local/state/agent.sqlite" npm run dev
```

默认监听 127.0.0.1:4312。Knowledge 端配置 FOLIO_AGENT_PRODUCER_URL、
FOLIO_AGENT_PRODUCER_TOKEN_PRODUCER 和 FOLIO_AGENT_PRODUCER_TOKEN_USAGE，指向同一服务并匹配两枚令牌。
