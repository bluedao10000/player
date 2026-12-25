# Folio 时光

中文追番读者在看完一集后，选一幕找角色说话，也可以切换到剧情问答，或押宝下一集。

| 目录 | 职责 |
| --- | --- |
| [folio-player](folio-player/README.md) | 中文网站、iOS、读者 API、会员与积分 |
| [folio-knowledge](folio-knowledge/README.md) | 分集编目、排期、场景材料和发布 |
| [folio-agent](folio-agent/README.md) | Go 角色对话和剧情问答，另提供设定卡制图工具 |

[重构计划与广州 Agent 部署边界](docs/folio-refactor.md)

## 本地启动

使用 Go 1.25、Node 24.13+（24.x）、Python 3 和 PostgreSQL 17。
按两个服务的 README 配好本地数据库、内容地址和令牌，先启动 Knowledge，再启动 Player。
对话模型在 Player 的 Go 进程中运行。当前集和场景帮助定位话题，剧情问答可引用同一作品版本中其他已发布集数的资料。角色对话按角色经历和对话记忆作答。

```sh
(cd folio-knowledge && docker compose up -d content)
(cd folio-player && npm ci && docker compose up -d --wait postgres && npm run dev)
```

## 验证

将 KNOWLEDGE_TEST_DATABASE_URL 指向允许创建临时 schema 的隔离 PostgreSQL 库。

```sh
(cd folio-agent && go -C go test ./... && npm ci && npm run check)
(cd folio-knowledge && go -C database test ./... && go -C apps/api test -p=1 ./... && go -C apps/admin test -p=1 ./...)
(cd folio-player && npm run check)
python3 folio-player/tools/check_public_repository.py
```
