# folio-global-reader · 海外站

本仓库 folio-global-reader 提供海外 H5、国际化、海外账号与交易 API。作品由独立的 folio-knowledge 底座生产。读者 Agent 由 folio-agent 发版，在本站使用独立状态卷与模型配置。

新环境的 Compose 项目名为 `folio-global-reader`。已有环境若使用 `folio-h5`，在该环境的私有 `.env` 中保留 `COMPOSE_PROJECT_NAME=folio-h5` 即可继续挂载原数据卷。

## 本地启动

使用 Node 24.13+ 的 24.x 版本和 Docker Compose。构建或通过 `FOLIO_AGENT_IMAGE` 选择 Agent 镜像。导入或订阅知识发布包时，构建知识底座的 `admin` 镜像，并使用 `FOLIO_KNOWLEDGE_ADMIN_IMAGE` 指定镜像。旧环境可沿用 `FOLIO_KNOWLEDGE_IMAGE`。

```sh
test -f .env || cp .env.example .env
# 在 .env 中设置本站的 POSTGRES_PASSWORD
npm ci
docker compose up -d --build --wait postgres api research-agent
npm run --silent knowledge:import < global.json
docker compose --profile h5 up -d --build h5
```

本地阅读入口为 [英文 H5](http://127.0.0.1:4330/en/)。启用 H5 账号时配置本站的 HTTPS SITE_URL 和 GLOBAL_H5_ACCOUNTS=true。

持续收取作品时，将 KNOWLEDGE_FEED_DIR 指向本站独享的 global 文件目录，然后运行 `docker compose --profile subscription up -d knowledge-subscription`。订阅者自行重试，服务中的阅读和对话只访问本站数据。换用已有环境时先保留原数据库和卷，按作品验收后切换。

## 发布英文译文

使用本站数据库的 DATABASE_URL。审校文件指定 work、page、locale、revision 和 strings。page 使用 world、chapter/章节标识、character/人物标识或 scene/场景标识。strings 将本页的原文字段映射到译文，命令会核对源修订与每个原文。

```json
{"work":"tidepost","page":"chapter/night-courier","locale":"en","revision":1,"strings":{"海风里的夜班邮差":"The Night Courier"}}
```

```sh
go -C apps/api run ./cmd/publish-translation < review.json
```

只有源页面仍匹配时 H5 才会采用译文。部分翻译会保留原文提示。读者 Agent API 可由 FOLIO_GLOBAL_EXPLORATION 启用，生产开通时应验收本站额度与支付策略。

[Gemini Carbon 设计交接 prompt](docs/diagrams/story-refactor/gemini-carbon-prompt.md) · [四个项目的重构架构图](docs/diagrams/story-refactor/index.html) · [项目文档索引](docs/README.md)

## 提交到公开仓库

公开配置使用空值、环境变量或示例域名。真实部署地址、账号和凭据应放在本机私有配置中。运行 `git config --local core.hooksPath .githooks` 可启用提交前检查，`python3 tools/check_public_repository.py` 检查已暂存内容。

新番上线后的三语补译、发布校验和回滚见[新番自动翻译](docs/episode-translations.md)。
