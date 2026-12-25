# 读者站部署

在仓库根目录按 [.env-example](.env-example) 配置私有 `.env`，设置数据库密码、内容地址和模型凭证。
保留已有 Compose 项目名和数据卷映射。

所有镜像以仓库根目录为构建上下文。单独构建 Reader API 可以运行 `docker build -f apps/api/Dockerfile .`。站点导出的目录直接作为仓库根目录使用，传输部署包时请保留完整目录结构。

```sh
docker compose --env-file .env -f deploy/docker-compose.yml config --quiet
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
curl -fsS http://127.0.0.1:4321/healthz
```

| 按需安装 | 入口 |
|---|---|
| 公开 Nginx 与业务节点服务 | [网关安装与验收](gateway/README.md) · [业务节点部署顺序](origin/README.md) |
| DNS 与跨节点 Mesh | [Cloudflare 部署架构](cloudflare/README.md) |
| K3s PostgreSQL 备份及恢复校验 | [备份部署](pg-backup/README.md) |
| 业务节点图片服务 | [systemd 单元](image-service/folio-image.service) |
| iOS 沙盒账户与验单服务 | [独立 Compose](compose.ios-sandbox.yaml) |

Folio Ops 负责新分集制作，通过知识底座发布。仍使用旧定稿投递的站点可按需部署管理工具。[投递手册](../apps/api/content/admin/ops/reader-release/README.md)

## 旧部署迁移与独立内容服务

- 将旧 `folio-player/` 下的私有 `.env` 和 `.local/` 配置迁至仓库根目录，保留原访问权限。部署根为 `/opt/player` 时，一并更新 systemd 工作目录及 SSH 强制接收命令，参见[业务节点部署顺序](origin/README.md)。
- 内容服务仍可独立部署。用 `--env-file` 显式指定原内容服务配置，避免读取读者站凭据。将原 `.ops.env` 放至 `deploy/content/.ops.env`，或将 `KNOWLEDGE_OPS_ENV_FILE` 指向原文件的绝对路径。管理工具默认导出目录是 `deploy/content/.local/releases`，沿用旧目录时用 `KNOWLEDGE_EXPORT_DIR` 指定绝对路径。
- 保持原 Compose 项目名（默认 `folio-player`、`folio-knowledge`、`player-origin`）及数据卷。更新前核对私有覆盖文件中的相对路径。广州部署应同时加载[对应的 Magpie 配置](origin/README.md)。

从仓库根目录检查和构建独立内容服务。仅本地开发时按需追加 `-f deploy/content/compose.ops-local.yaml`。

```sh
docker compose --env-file /etc/folio-knowledge/settings -f deploy/content/compose.yaml --profile ops config --quiet
docker compose --env-file /etc/folio-knowledge/settings -f deploy/content/compose.yaml --profile ops build migrate content ops
```

## 现有环境使用公开模板

目录和示例变量按入口（edge）、业务源站（origin）和媒体（media）命名。真实地址、节点映射、证书、SSH 配置及 Compose 覆盖文件放入仓库外的运维目录，或本机已忽略的 `deploy/private/`。

已有环境升级时，沿用现有 Compose 项目名、外部卷、Secret、备份 CronJob 和 systemd 安装路径，在私有覆盖文件中映射。报告器可通过 `BACKUP_CRONJOB_NAME` 选择原任务。已有分集队列在升级前将 PostgreSQL 数据库设置 `folio.aired_queue` 和 `folio.batch_hold_reason` 分别设为原队列标识和原暂停原因；API 与调度程序重新连接后使用相同值，保留原有请求 ID 和调度状态。

## 配置自己的域名

公开源码使用保留域名 `folio.example`。要构建自己的站点，在仓库根目录创建 `.local/site-domain`，只写根域名（不带协议、端口或路径）。该文件和生成目录均由 Git 忽略。使用 Python 3 与 tar 生成部署副本：

```sh
umask 077
mkdir -p .local
# 编辑 .local/site-domain 后执行
cd "$(python3 deploy/prepare-site.py)"
```

副本来自当前提交，主站、图片、账户、iOS 沙盒和网关测试会使用同一根域名。请在副本中构建前端、服务端、Worker 与移动端，并按原部署流程提供环境文件和证书。每次生成都会创建独立目录。公开源码中的链接与归档里的历史来源地址均已示例化。

## 国内 H5 图片发布

从仓库根目录运行 `./deploy/production.sh`。首次在未跟踪的 `.local/` 中配置三个单行文件。用 `site-domain` 记录根域名，`edge-host` 记录 SSH 主机，`edge-site` 记录边缘节点上以 /site 结尾的静态目录绝对路径。发布机使用 Node 24、Chrome 和无交互 SSH。可用 CHROME_BIN 指定浏览器。边缘节点需要 sudo、flock 和 systemd。

脚本快进更新干净的 main，保留已提交的本地版本。它从同一根域推导并校验 FOLIO_SITE_DOMAIN、VITE_IMAGE_PUBLIC_ORIGIN、VITE_MEDIA_PUBLIC_ORIGIN。Reader API 使用同一域的 IMAGE_PUBLIC_ORIGIN。开发模式保留示例地址。禁用手动拷贝 dist 到生产站点。Docker 和原生网关首次部署也须给出上述三个构建变量。

发布前检查浏览器真实图片、缩略图故障、原图故障和构建产物。切换后验证入口脚本和可见图片。两次线上检查均失败时恢复原入口。发布连接中断后，边缘节点的定时器在 8 分钟后恢复未确认的版本。旧哈希资源保留供已打开的页面使用。脚本只发布 H5，不更新网关和 API。网关配置变更需独立验证 nginx -t 并重载。

每五分钟用 Python 3 执行 `deploy/image-watch.py 根域名 计数文件`。检查首页构建、原图、角色头像、章节插图和 R2 缩略图。连续两次失败时写入本机错误日志，恢复后归零。用 `journalctl -t folio-image-watch` 查阅。更换验收作品时一并调整 check-images.mjs 和 image-watch.py 的样本路径。
