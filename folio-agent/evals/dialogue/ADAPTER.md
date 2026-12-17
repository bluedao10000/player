# 对话评测模型适配器

`chat_adapter.py` 是手动启用的评测入口，使用 Python 3.9+ 标准库，运行于支持 POSIX 定时器的环境。普通 Go 测试使用本机模拟响应，离线回放沿用原有选项。获得模型和资料发送授权后，从 `player` 仓库根目录配置以下变量。凭据由当前环境安全注入。

| 变量 | 值 |
|---|---|
| `FOLIO_EVAL_ENDPOINT` | 完整 Chat Completions URL，路径以 `/chat/completions` 结尾。非环回地址须用 HTTPS。HTTP 只用于环回 IP 字面量，例如 `127.0.0.1` 或 `[::1]`。 |
| `FOLIO_EVAL_MODEL` | 提供商可回显的固定模型版本。每个事件的版本须与配置一致。 |
| `FOLIO_EVAL_API_KEY` | Bearer 凭据，仅环回地址可省略。 |
| `FOLIO_EVAL_TEMPERATURE` | 必填，0–2。 |
| `FOLIO_EVAL_MAX_COMPLETION_TOKENS` | 必填，正整数。服务只支持旧字段时改填 `FOLIO_EVAL_MAX_TOKENS`，二选一。 |
| `FOLIO_EVAL_TOP_P` | 0–1，默认 1。 |
| `FOLIO_EVAL_SEED` | 可选，32 位有符号整数。需提供商支持，复现仍是尽力而为。 |
| `FOLIO_EVAL_EXPECTED_FINGERPRINT` | 可选，要求提供商在回包中报告指定的 `system_fingerprint`。 |
| `FOLIO_EVAL_TIMEOUT_SECONDS` | 单次请求的总时限，默认 60 秒，范围 0.01–180 秒。 |

沿用 [README](README.md) 的采样和导出命令，将适配器路径设为 `$PWD/folio-agent/evals/dialogue/chat_adapter.py`。用本机假服务自测可以运行以下命令。

```sh
python3 -B -m unittest discover -s folio-agent/evals/dialogue -p 'test_chat_adapter.py'
(cd folio-player/apps/api && go test -count=1 ./internal/dialogueeval -run 'Test(ChatAdapter|Adapter)')
```

适配器将 Go 的 system 文本、结构化 input 的 JSON 文本按两个消息发送。角色须返回含非空 `line` 的 JSON 对象，伴读保留原正文和引用。每次调用只发一个 POST，禁用代理、重定向和工具。完成条件为单一文本选项以 `stop` 结束、收到独立用量帧和 `[DONE]`。截断、拒答、用量缺失、回包中的模型或响应 ID 变化均导致失败。诊断只给出固定错误说明或 HTTP 状态码。

| 回执字段 | 范围 |
|---|---|
| `input_tokens`、`output_tokens` | 来自提供商的 `prompt_tokens` 与 `completion_tokens`，细分用量和计价随提供商而异。 |
| `ttft_ms` | 从发起请求到收到首个非空文本增量的客户端时间，含网络和缓冲。Go 的 `elapsed_ms` 包含整个回合。 |
| `settings_sha256` | 对协议、端点、请求选项、超时以及配置和回显的指纹做规范 JSON 哈希。回显指纹变化会改变摘要。凭据、提示词和回答不参与。摘要用于比对采样设置，服务端没有版本或指纹保证时仍无法核实其底层路由。 |

采样回执含完整回答，应随原始记录私存。既有第三方 CLI 仍可按原契约省略用量、`ttft_ms` 与设置摘要。
