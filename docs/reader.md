# Folio 时光 · 中文读者站

首页按推荐、最近可聊和本周更新引导读者进入作品与分集。
Go API 在本地执行角色对话、重抽和剧情问答，管理访客试聊、登录认领、下集押宝与会员积分。
Web 和 iOS 共用读者服务，支持邮箱和微信登录。iOS 还支持 Apple 登录与账号绑定。
支付宝和 StoreKit 的服务端密钥仅在后端配置。

## 聊天资料与会话

角色对话使用发布的角色场景和本房间的有效对话。剧情问答按作品版本检索，当前集作为默认焦点，支持点名集数、上下集和结局。普通分集检索每轮最多选取四集。独立发布的单集导读提供本集简介和正文。简介引用链接到本集，正文引用定位到段落。追问依据时，回答还需在正文里说明线索和结论之间的关系。配图按引用段落匹配人物造型与场景。

同一问答会话切换阅读位置后，已完成的对话可继续用于理解指代。账号、作品、版本和材料快照仍需匹配。旧请求的摘要兼容逻辑仅用于识别重复提交，客户端无需传递额外开关。

## 本地启动

在仓库根目录使用 Node 24.13+（24.x）、Go 1.25、Docker Compose 和 Python 3。

Go API 与 Agent 共用根目录 go.mod。Docker 构建上下文也设为仓库根目录。

```sh
test -f .env || cp .env.example .env
npm ci
docker compose up -d --wait postgres
npm run dev
```

首次启动前在 .env 设置 POSTGRES_PASSWORD。CONTENT_API_URL 指向本机 Knowledge 内容服务，
CONTENT_ROLEPLAY_TOKEN 与内容服务一致。按模型配置填写 CONTENT_AI_PROVIDER、CONTENT_AI_MODEL 和服务端密钥。
千问 Token Plan 可将 `CONTENT_AI_PROVIDER` 设为 `qianwen-token-plan`，并配置
`QIANWEN_TOKEN_PLAN_API_KEY`。默认使用千问套餐专属地址和 `qwen3.8-flash`，也可用
`CONTENT_AI_BASE_URL`、`CONTENT_AI_MODEL`、`CONTENT_AI_PROTOCOL` 覆盖。切换到 DeepSeek、OpenAI 兼容网关或 Magpie 时只需切换对应 provider 配置。
Web 监听 4310，Go API 监听 4311。本机运行 Go 时请将 KNOWLEDGE_API_URL 设为 http://127.0.0.1:4311。
使用容器版 API 时执行 `docker compose up -d --build api` 和 `npm run dev:web`，默认映射端口为 4321。

## 验证

设置指向隔离 PostgreSQL 库的 KNOWLEDGE_TEST_DATABASE_URL，并通过 CHROME_BIN 指定可用的 Chromium。
根入口会构建 Web 和 Reader relay，再执行风险契约及浏览器旅程；缺依赖或跳过必跑场景会失败。
完整分层、场景边界和报告位置见 [测试说明](../tests/README.md)。

```sh
GOFLAGS=-p=1 npm run check
python3 tools/check_public_repository.py --index
```

SQL 查询修改后运行 `python3 apps/api/internal/repository/queries/generate.py`。
