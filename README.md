# Folio 时光 · 作品世界

从作品找到人物，从人物读到出场章节，再从一幕场景回到故事里的那一段。H5 提供公开阅读、作品搜索和私人分支试玩；数据服务把上游作品档案、分集取证和已验收插画组织成可发布的知识库。

**开发入口**　[文档索引](docs/README.md) · [架构与采集图](docs/diagrams/README.md)

配置私有站点域名见[域名设置](deploy/README.md#配置自己的域名)。部署新环境请使用 [部署入口](deploy/README.md)，单集制作与图片导入见 [sync 生产任务](apps/sync/ops/production/README.md)。

## 本地启动

根目录 compose.yaml 仅用于本地开发，OPS_NODE_NAME 缺失或留空时默认为 local，无需 compose.local-env；新环境部署请按[部署入口](deploy/README.md)显式配置唯一节点名。

需要 Node 24.13+（24.x）、npm、Go 1.25+ 和 Docker Compose。首次创建 `.env` 后设置数据库密码。已有环境沿用原文件。新库会在后台导入上游，样板的公开范围取决于本地数据和模型任务进度。

```sh
test -f .env || cp .env.example .env
# 首次启动前编辑 .env，填写 POSTGRES_PASSWORD
npm ci
docker compose up -d --build
npm run dev:web
```

打开 [H5 首页](http://127.0.0.1:4310/)或 [知识库](http://127.0.0.1:4310/knowledge)。模型配置、端口、空库启动及恢复步骤见[运维手册](docs/运维手册.md)。

数据工作台从 `apps/workbench` 独立启动。配置根目录 `.env` 的运营凭据后，运行 `npm run dev:workbench`，打开 [数据工作台](http://127.0.0.1:5199/)。离线演示、构建和联调步骤见[工作台接口契约](docs/api-contract.md#10-联调与部署)。

## 提交到公开仓库

公开配置使用空值、环境变量或示例域名。真实部署地址、账号和运行配置放在 `.local/`、`deploy/private/` 或服务器上，密码和密钥通过部署环境的凭据存储注入。生产专用的匹配值可各占一行写入 `.local/git-sensitive.txt`，由本机检查使用。

每个克隆运行一次 `git config --local core.hooksPath .githooks` 启用提交前检查。手动检查时运行 `python3 tools/check_public_repository.py`，它只读取已暂存的内容。CI 扫描提交中的已跟踪文件。检查输出只标记位置和规则；提交前仍需检查截图、日志和其他附件中的实际信息。
