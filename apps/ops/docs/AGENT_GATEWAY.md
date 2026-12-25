# Ops 通过广州私网 Agent 调用模型

启用前确认 Ops 运行节点可连接广州私网，广州 Agent 能通过 HTTPS 访问硅谷 Magpie。公共站点和浏览器均不应访问 Agent。原有本地演示和独立部署继续使用原配置。

## 配置

1. 在 Agent 上维持 `CONTENT_AI_MODE=magpie-only` 及已验收的 `MAGPIE_BASE_URL`、`MAGPIE_CONTENT_MODEL`、`MAGPIE_API_KEY`。为图片指定 `MAGPIE_IMAGE_MODEL`。确认文字路由同时支持聊天和 Responses 的函数工具调用，图片路由支持生成和编辑。供应商密钥留在硅谷。
2. 给 Agent 和 Ops 配置同一枚独立的 `FOLIO_AGENT_OPS_TOKEN`。使用随机生成的 32 至 128 位字母、数字、下划线或连字符，与读者、预览及 Magpie 令牌分别管理。Agent 未设置此令牌时关闭 Ops 接口。
3. Ops 设置 `FOLIO_AGENT_OPS_URL` 为 Agent 根地址，只允许私网 IP 的 HTTPS，证书须受信且包含对应 IP。仅在共享回环网络内可使用 `http://127.0.0.1:4326`。使用 Cloudflare 容器前先验证实际私网路由和受信证书。
4. Ops 保留 `OPS_OPENAI_MODEL` 作为 Pi 模板。移除 Ops 中的 `MAGPIE_*`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`GOOGLE_API_KEY` 和读者侧 `FOLIO_AGENT_TOKEN`。现有 R2 对象存储凭据仍由 Ops 管理。配置不全时停止调用，禁止自动改走其他路由。

## 行为和限制

- Ops 只看到 `agent/text` 和 `agent/image` 两个固定选项。Agent 使用私有配置解析真实路由。切换前将待执行队列中旧的模型选择重新核对，避免把旧任务送往新路由。
- `/internal/ops/v1/models` 仅返回固定选项。`/responses` 保留 Pi 原生 SSE 与本地工具续轮，拒绝外部文件、远程图片和托管工具。每进程最多并行 4 次文字调用，请求上限 12 MiB，单次输出最多 8192 tokens，最长 4 分钟。
- `/images/generations` 接收 JSON，`/images/edits` 接收最多 4 张 PNG 参考图。沿用工作台原生字段和 `b64_json` 响应。每进程最多并行 1 次图片调用，最长 15 分钟。网关不重试付费请求，超时后应先核对用量。
- 普通图片工具仍负责缩放、格式校验和对象存储。带签名上传地址和幂等键的旧 R2 直传协议不兼容该接口。依赖此协议的 newsroom 定时任务须保留原独立执行环境及单一调度，不得混配。翻译脚本在切换时同步更新。

## 检查和回滚

从仓库根执行 `go test -race ./apps/agent/inference`，然后在 `apps/ops` 执行 `node --import tsx --test --test-concurrency=1 tests/ops-agent.test.ts tests/magpie.test.ts tests/delivery.test.ts`。这些用例只连接本地模拟服务。实际切流前用私网预发布环境检查首段、工具续轮、制图、编辑、取消、中断和计费。回滚时停止新任务，待在途调用结束后一起恢复旧版程序和对应私有配置，避免两套执行器同时领取同一任务。
