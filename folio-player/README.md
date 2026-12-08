# folio-player · 国内站

国内 App、阅读 API 和国内 H5 使用本站数据库。作品由独立的 folio-knowledge 底座生产。读者 Agent 由 folio-agent 发版，在本站使用独立状态卷与模型配置。

新环境的 Compose 项目名为 `folio-player`。已有环境若使用 `tidepost-knowledge`，在该环境的私有 `.env` 中保留 `COMPOSE_PROJECT_NAME=tidepost-knowledge` 即可继续挂载原数据卷。

## 本地启动

使用 Node 24.13+ 的 24.x 版本和 Docker Compose。首次启动前，在 folio-agent 和 folio-knowledge 各自的仓库中构建 folio-agent:0.1.0 与 folio-knowledge:0.1.0 镜像，也可以通过 FOLIO_AGENT_IMAGE 和 FOLIO_KNOWLEDGE_IMAGE 选择已分发的版本。

```sh
test -f .env || cp .env.example .env
# 在 .env 中设置本站的 POSTGRES_PASSWORD
npm ci
docker compose up -d --build --wait postgres api research-agent
npm run --silent knowledge:import < cn.json
npm run dev:web
```

本地阅读入口为 [国内 H5](http://127.0.0.1:4310/)。iOS 工程位于 [apps/ios](apps/ios/README.md)。

持续收取作品时，将 KNOWLEDGE_FEED_DIR 指向本站独享的 cn 文件目录，然后运行 `docker compose --profile subscription up -d knowledge-subscription`。订阅者自行重试，服务中的阅读和对话只访问本站数据。换用已有环境时先保留原数据库和卷，按作品验收后切换。

[项目文档索引](docs/README.md)

## 提交到公开仓库

公开配置使用空值、环境变量或示例域名。真实部署地址、账号和运行配置放在 `.local/`、`deploy/private/` 或服务器上，密码和密钥通过部署环境的凭据存储注入。生产专用的匹配值可各占一行写入 `.local/git-sensitive.txt`，由本机检查使用。

每个克隆运行一次 `git config --local core.hooksPath .githooks` 启用提交前检查。手动检查时运行 `python3 tools/check_public_repository.py`，它只读取已暂存的内容。CI 扫描提交中的已跟踪文件。检查输出只标记位置和规则；提交前仍需检查截图、日志和其他附件中的实际信息。
