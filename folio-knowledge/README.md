# folio-knowledge · 知识底座

知识底座保存来源记录、分集草稿和发布修订。Folio Ops 负责发现、对账、通知和编辑流程。国内与海外读者读取同一份公开快照，各自维护账号、订单和会话。[编辑与接口](docs/api-contract.md) · [上线切换](docs/Ops切换与采集下线.md)

| 服务 | 权限与入口 |
| --- | --- |
| `content` | 独立 `knowledge-content` 镜像。数据库使用 `CONTENT_DATABASE_URL` 只读账号，宿主机监听 `127.0.0.1:4324`。角色材料另用 `CONTENT_ROLEPLAY_TOKEN` |
| `ops` | 独立 `knowledge-ops` 镜像，仅在 `ops` profile 启动，Linux 宿主机进程只监听 `127.0.0.1:4325`。独立的写库账号和采集、编辑令牌随私有环境文件注入 |
| `migrate`、`admin` | 运维镜像用于执行迁移、编目导入、归档、发布包、备份回执及旧定稿投递。迁移成功后退出，管理命令按需调用 |

Compose 项目默认为 `folio-knowledge`。已有环境应继续使用现网 Compose 项目名，例如在私有 `.env` 保留 `COMPOSE_PROJECT_NAME=story-knowledge`，按原配置挂载 PostgreSQL 与归档卷。

## 本地跑通公开内容

在 `folio-knowledge/` 下为隔离环境设置 `POSTGRES_PASSWORD` 后执行。示例使用仓库自带的原创作品「潮汐邮局」。

```sh
docker compose build migrate content
docker compose up -d --wait postgres
docker compose run --rm -T migrate
docker compose run --rm -T admin knowledge source-import tidepost-original
docker compose run --rm -T -e CONTENT_PUBLISH_DATABASE_URL=postgresql:///?sslmode=disable admin knowledge-content publish tidepost

reader_password=$(openssl rand -hex 24)
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -v reader_password="$reader_password" -U knowledge -d story_knowledge <<'SQL'
CREATE ROLE content_reader LOGIN PASSWORD :'reader_password';
GRANT SELECT ON knowledge_content_publications, knowledge_content_pages TO content_reader;
SQL
export CONTENT_DATABASE_URL="postgresql://content_reader:$reader_password@postgres/story_knowledge?sslmode=disable"
docker compose up -d content
curl --fail http://127.0.0.1:4324/healthz
```

部署环境将 `CONTENT_DATABASE_URL` 指向独立只读账号。向已有数据库执行迁移时，给独立管理进程设置 `KNOWLEDGE_MIGRATE_DATABASE_URL`，或在容器外通过私有 `DATABASE_URL` 调用 `knowledge migrate`。独立数据库完成迁移后，可用 `docker compose up -d --no-deps content` 启动公开进程。国内业务 API 使用 `CONTENT_API_URL`，海外 Reader API 或 Worker 使用 `GLOBAL_CONTENT_API_URL`。海外 `KNOWLEDGE_API_URL` 继续连接海外业务 API。

发布修订保留作品与章节的原链接。撤回会更新公开快照，重新发布沿用原地址。上线前比对国内、海外目录和原有作品 UUID，核实海外翻译 KV、站点地图、图片和缓存刷新。

## 运维与站点发布包

```sh
docker compose run --rm -T admin knowledge-feed export -work tidepost -market cn > .local/cn.json
docker compose run --rm -T admin knowledge-feed export -work tidepost -market global > .local/global.json
```

一次性发布包可在目标站点通过 `npm run knowledge:import --silent < release.json` 导入。持续订阅将宿主归档目录挂载到 `/exports`，为运维容器 UID 65534 创建可写的 `cn` 与 `global` 子目录，并只向对应市场分发。

```sh
docker compose run --rm -T admin knowledge-feed export -work tidepost -market cn -dir /exports/cn
docker compose run --rm -T admin knowledge-feed export -work tidepost -market global -dir /exports/global
docker compose run --rm -T admin knowledge-feed withdraw -work tidepost -market global -dir /exports/global
```

每个发布包包含一部作品在一个市场的完整快照。包中包括公开页面、章节、证据锚点、可用陪聊知识包和归档图片。相同内容复用修订，订阅方可跳过中间快照并拒绝过期和冲突版本。跨机器投递须使用有身份验证的传输，SHA-256 校验交付物的完整性。v1 单作品文件上限为 64 MiB，归档 JPEG/WebP 媒体总量上限为 40 MiB。

迁移已有站点内容之前分别备份知识库、读者库和归档。在隔离环境先核对作品 UUID、历史链接、场景、图片和读者记录。需对某一市场回退时，可从已验收的数据生成更高修订，再单独发送到目标市场。[旧读者库定稿投递](apps/admin/ops/reader-release/README.md)

## 开发检查

```sh
go -C database test ./...
go -C apps/api test -p=1 ./...
go -C apps/admin test -p=1 ./...
```

为 Go 测试设置隔离的 `KNOWLEDGE_TEST_DATABASE_URL`，可验证迁移、发布、两站导入与撤回。双站集成脚本需安装 PostgreSQL 17 客户端与服务端工具。脚本创建自己的测试库并只监听本地，支持 `--tcp` 切换至本机动态端口。[双站验收](docs/api-contract.md#复现双站验收)
