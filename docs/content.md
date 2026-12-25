# Folio Knowledge

管理来源、分集草稿、角色材料、排期和修订。Ops 通过私有接口采集与编辑，读者服务读取已发布的内容。
公开目录和周更位于 `/api/v1/knowledge/`，周更和最近更新使用 `region=cn`。
分集角色材料由 CONTENT_ROLEPLAY_TOKEN 保护，仅供业务 API 读取。

## 角色听闻的依据

已有角色知识优先。对缺少知识条目的场景，可以在 [heard_bindings.json](../apps/api/content/internal/handler/content/heard_bindings.json) 标明听者、场景、修订和本集导读中的转述。先核对全段里的代词指向和事件时点，再选取其中完整的一句作为 `report`。仅凭提及角色姓名不能确认角色在场。

国内角色接口在同一次查询中核对已发布场景和可读导读。原段、角色或修订不匹配时不补入内容。更新导读或重新发布后需重新核对绑定。此处保存的是转述依据，不作逐字台词。

## 本地启动

在仓库根目录为新的隔离环境设置 POSTGRES_PASSWORD 和 CONTENT_ROLEPLAY_TOKEN。首次启动时创建只读账号。

```sh
docker compose -f deploy/content/compose.yaml build migrate content
docker compose -f deploy/content/compose.yaml up -d --wait postgres
docker compose -f deploy/content/compose.yaml run --rm -T migrate
reader_password=$(openssl rand -hex 24)
docker compose -f deploy/content/compose.yaml exec -T postgres psql -v ON_ERROR_STOP=1 -v reader_password="$reader_password" -U knowledge -d story_knowledge <<'SQL'
CREATE ROLE content_reader LOGIN PASSWORD :'reader_password';
GRANT SELECT ON knowledge_content_publications, knowledge_content_pages TO content_reader;
SQL
export CONTENT_DATABASE_URL="postgresql://content_reader:$reader_password@postgres/story_knowledge?sslmode=disable"
docker compose -f deploy/content/compose.yaml up -d content
curl --fail 'http://127.0.0.1:4324/api/v1/knowledge/latest-updates?region=cn'
```

复用数据库时使用已有只读账号。需要编辑时，在私有 deploy/content/.ops.env 中配置 CONTENT_PUBLISH_DATABASE_URL、
KNOWLEDGE_DISCOVERY_TOKEN、KNOWLEDGE_EDITOR_TOKEN，执行 `docker compose -f deploy/content/compose.yaml --profile ops up -d ops`。
Ops 默认监听 127.0.0.1:4325，采集与编辑使用独立令牌。单作品发布包使用 `knowledge-feed`，默认市场为 cn。

## 验证

设置 KNOWLEDGE_TEST_DATABASE_URL 指向独立测试库。端到端脚本使用本机 PostgreSQL 17 工具自行创建临时库。

```sh
go test -p=1 ./db/content/... ./apps/api/content/...
python3 tests/episode_workflow.py --tcp
python3 tests/episode_workflow.py --tcp --embedded
```
