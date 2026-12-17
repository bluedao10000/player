# Folio Agent

Go 模块负责角色知情范围、声纹约束、重抽和按进度防剧透的剧情问答。
Knowledge 直接引用 go 目录。Player 使用相同代码的源码副本。

## 本地验证与同步

```sh
go -C go test ./...
sh tools/release-go.sh ../folio-player/apps/api/third_party/folio-agent
```

[离线评测](evals/README.md)可检查角色对话和固定证据下的问答请求。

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
