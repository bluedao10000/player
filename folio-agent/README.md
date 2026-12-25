# Folio Agent

Go 模块负责角色知情范围、声纹约束、重抽和基于证据的剧情问答。
Player、Knowledge API 和管理工具通过各自 go.mod 的本地替换直接引用本目录的 `go/`。三个消费者均从同一提交构建。

## 对话上下文

角色用亲历、听说和推断区分信息来源。遇到假设，按角色立场作选择并解释原因。问起别人说了什么时，有听过的大意就用角色口吻转述。只有大意时不补写原话，连大意也缺少依据时就直接说不清楚。读者的说法和角色即兴回应可以延续对话，不能充当原作证据。

剧情问答按问题选择证据，读者点名哪一集就优先回答那一集。跨集问题交代不同事件各自的出处。提问、对话历史和追问建议都沿用同一套规则。阅读位置只帮助定位，不决定哪些事实可以回答。离线对照实验固定输入，便于复现。

## 回复校验

写入 State 前只做硬校验：空回复、超长、大段照搬私密声纹样本。命中后带原因重写一次，仍不合格则返回错误，对话状态不变。神态照搬样本时只清空神态。

来源语气、编造和人设等语义问题不拦截回复，只通过输入材料、提示词和评测改进。heard 知识可用 source 写明是谁告诉角色的。约定见 [AGENTS.md](AGENTS.md)。

## 本地验证

```sh
go -C go test ./...
go -C ../folio-player/apps/api test ./...
go -C ../folio-knowledge/apps/api test ./...
go -C ../folio-knowledge/apps/admin test ./...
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
