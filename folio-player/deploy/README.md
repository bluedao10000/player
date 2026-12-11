# 新环境部署

从仓库根目录运行以下命令。基础 Compose 启动 PostgreSQL、Gin API、sync 和 Pi Durable，公开 H5 另由 Nginx 托管。首次部署需要 Docker Compose v2.20.3 以上及 Node 24.13+。数据库、媒体归档和 Agent 检查点使用命名卷。

部署时必须在 .env 中显式设置唯一 OPS_NODE_NAME（例如单机生产用 prod、业务节点用 origin、媒体节点用 media）；deploy/docker-compose.yml 保留必填校验，缺失或空值会阻止启动。根目录 compose.yaml 仅用于本地开发，缺失或空的 OPS_NODE_NAME 默认 local，无需 compose.local-env。两个入口共用 compose.services.yml，根入口通过 compose.local.yml 配置本地默认值。分节点 systemd 调度在每台主机的 lane.env 中显式设置该节点唯一值和 APP_VERSION，见[生产调度说明](../../folio-knowledge/apps/sync/ops/production/README.md)。

作品世界目录导入或分集登记新建作品时，会在同一事务内自动补齐已有 `mio`、`bebop%` 图片候选的批次归属；重复导入不会重复创建映射。

```sh
test -f .env || (umask 077 && cp deploy/.env-example .env)
# 在 .env 中设置随机 POSTGRES_PASSWORD 和非空且唯一的 OPS_NODE_NAME；生产不可使用 local
docker compose --env-file .env -f deploy/docker-compose.yml config --quiet
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
curl -fsS http://127.0.0.1:4321/healthz
npm ci
npm run dev:web
```

默认 H5 监听 4310，API 的宿主机端口由 KNOWLEDGE_API_PORT 控制。更改端口后按实际值检查。生产与新环境部署始终使用 deploy/docker-compose.yml 并显式设置 OPS_NODE_NAME；根目录 compose.yaml 是本地开发入口。自定义 EPISODE_PLAN_DIR 时建议填写宿主机绝对路径。

| 按需安装 | 入口 |
|---|---|
| 公开 Nginx 与业务节点服务 | [网关安装与验收](gateway/README.md) · [业务节点部署顺序](origin/README.md) |
| DNS 与跨节点 Mesh | [Cloudflare 部署架构](cloudflare/README.md) |
| K3s PostgreSQL 备份及恢复校验 | [备份部署](pg-backup/README.md) |
| 业务节点图片服务 | [systemd 单元](image-service/folio-image.service) |
| iOS 沙盒账户与验单服务 | [独立 Compose](compose.ios-sandbox.yaml) |

分集登记、取证、图片导入和定稿投递随 [sync 生产流程](../../folio-knowledge/apps/sync/ops/production/README.md) 维护。部署新环境后可单独启用这些业务任务。

## 现有环境使用公开模板

目录和示例变量按入口（edge）、业务源站（origin）和媒体（media）命名。真实地址、节点映射、证书、SSH 配置及 Compose 覆盖文件放入仓库外的运维目录，或本机已忽略的 `deploy/private/`。

已有环境升级时，沿用现有 Compose 项目名、外部卷、Secret、备份 CronJob 和 systemd 安装路径，在私有覆盖文件中映射。报告器可通过 `BACKUP_CRONJOB_NAME` 选择原任务。已有分集队列在升级前将 PostgreSQL 数据库设置 `folio.aired_queue` 和 `folio.batch_hold_reason` 分别设为原队列标识和原暂停原因；API 与调度程序重新连接后使用相同值，保留原有请求 ID 和调度状态。

## 配置自己的域名

公开源码使用保留域名 `folio.example`。要构建自己的站点，在仓库根目录创建 `.local/site-domain`，只写根域名（不带协议、端口或路径）。该文件和生成目录均由 Git 忽略。使用 Python 3 与 tar生成部署副本：

```sh
umask 077
mkdir -p .local
# 编辑 .local/site-domain 后执行
cd "$(python3 deploy/prepare-site.py)"
```

副本来自当前提交，主站、图片、账户、iOS 沙盒和网关测试会使用同一根域名。请在副本中构建前端、服务端、Worker 与移动端，并按原部署流程提供环境文件和证书。每次生成都会创建独立目录。公开源码中的链接与归档里的历史来源地址均已示例化。
