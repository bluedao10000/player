# folio-knowledge · 知识底座

此项目独立运行 PostgreSQL、来源采集和共享内容服务。编辑在 Codex 中维护分集稿、试演角色并发布修订，见[编辑操作与权限](docs/api-contract.md)。底座拥有源知识与发布修订。国内 folio-player 和海外 folio-global-reader 可从同一个内容入口读取已发布作品。各站现有读库仍保存站内证据和历史关联。共享 Agent 从 folio-agent 项目取得，底座单独配置生产实例和模型预算。

新环境的 Compose 项目名为 `folio-knowledge`。已有环境若使用 `story-knowledge`，在该环境的私有 `.env` 中保留 `COMPOSE_PROJECT_NAME=story-knowledge` 即可继续挂载原数据卷。

## 共享内容服务

`knowledge-content` 为国内和海外读取同一份作品发布快照。它支持 GET 和 HEAD，沿用现有目录、正文、站点地图和深链接。账户、会员、订单、会话和 Agent 的站内证据继续留在各自的业务库。

同步进程先应用知识库迁移。然后在 `apps/api` 中运行发布命令。发布时读取当时已审核的内容，并在同一事务内替换作品详情、首页卡片和站点地图。只有发生变化才增加修订号。已存快照独立于源稿更新，撤回后原详情返回 404，重新发布会恢复原地址。首页位置由发布时的首页编排确定，调整多个作品的位置时需重新发布受影响的作品。

```sh
# 发布环境私下配置 CONTENT_PUBLISH_DATABASE_URL，连接知识库。
go run ./cmd/knowledge-content publish tidepost
go run ./cmd/knowledge-content withdraw tidepost
```

在部署环境中，把 `CONTENT_DATABASE_URL` 指向单独建立的知识库只读账号（本地 Compose 默认沿用开发库凭据），仅授予 `knowledge_content_publications`、`knowledge_content_pages` 的 SELECT 权限。它默认监听 `127.0.0.1:4324`，可用 `CONTENT_LISTEN` 修改。本地 Compose 启动前先构建 sync 镜像并初始化内容。发布时可使用 `docker compose run --rm -T -e CONTENT_PUBLISH_DATABASE_URL sync knowledge-content publish tidepost`，本机环境需设置该变量。再执行 `docker compose up -d content`。

国内 API 通过 `CONTENT_API_URL` 接入共享快照。公开内容代理剥离读者凭据；角色接口单独用服务令牌取材。海外 Reader API 或 Worker 使用 `GLOBAL_CONTENT_API_URL`，其 `KNOWLEDGE_API_URL` 仍指向海外业务 API。海外公开图片可单独设置 `GLOBAL_IMAGE_ORIGIN`。旧的按站发布包继续用于站内证据、图像归档和历史关联。

切换线上前需核对首批快照的作品可见性、作品 UUID 和修订与海外翻译 KV 的匹配，以及各站的图片可用性。撤回演练还需覆盖国内网关首页缓存、海外首页及站点地图的缓存刷新，以及已配置的边缘缓存规则。

对于刚抓到的新番，使用[新番首次发布流程](docs/采集条目编辑发行.md)。可直接建立稳定作品标识并发布分集，无需启动旧制作任务。

## 从空库跑通一部作品

采集和读取内容都无需启动生产 Agent。在本项目的 .env 中设置 `POSTGRES_PASSWORD`。以下示例使用附带的原创作品「潮汐邮局」，可在两个站点都停机时运行。

```sh
docker compose build sync
docker compose up -d --wait postgres
docker compose run --rm -T sync knowledge-sync -once -source tidepost-original
mkdir -p .local/releases/cn .local/releases/global
docker compose run --rm -T sync knowledge-feed export -work tidepost -market cn > .local/cn.json
docker compose run --rm -T sync knowledge-feed export -work tidepost -market global > .local/global.json
```

一次性发布包可通过站点的 `npm run knowledge:import --silent < release.json` 导入。持续订阅时，给底座容器的非特权用户配置可写发布目录，然后使用下面的命令。每个目录只向对应市场的订阅者分发。

```sh
docker compose run --rm -T sync knowledge-feed export -work tidepost -market cn -dir /exports/cn
docker compose run --rm -T sync knowledge-feed export -work tidepost -market global -dir /exports/global
docker compose run --rm -T sync knowledge-feed withdraw -work tidepost -market global -dir /exports/global
```

每个文件是一个完整作品快照。发布器从同一数据库快照读取公开页面、章节及证据锚点、可用陪聊知识包和归档图片。发布通道按作品和市场独立编号，内容相同则复用修订。落盘采用先写临时文件再原子创建目标文件的方式。订阅者可跳过中间快照，拒绝过期修订及同版本冲突。各站独立切换可见版本并保留本地账号与订单；撤回只影响目标通道。

发布包为受信任的交付物，SHA-256 用于检测损坏。跨机器运行时，将不可变包通过有身份验证的传输写到各站自己的只读收件目录。授权作品、发布时间和市场由发布方指定。v1 单作品文件上限为 64 MiB，归档 JPEG/WebP 媒体总量上限为 40 MiB。随站点打包的静态插图通过原路径引用。

## 编辑与测试

编辑从 Codex 调用 `knowledge-content`，查询增量、找回草稿、试聊及发布。日常抓取运行 `docker compose up -d sync`。独立部署的旧分集制作队列可按原版本运行，新采集无需连接模型或等待图片和评分。

```sh
go -C database test ./...
go -C apps/api test -p=1 ./...
go -C apps/sync test -p=1 ./...
```

设置指向隔离测试数据库的 KNOWLEDGE_TEST_DATABASE_URL 后，测试会实际执行发布、两站导入、重复投递、损坏输入和单站撤回。首次创建底座沿用旧生产程序需要的历史迁移基线。迁移现有内容时应备份并演练作品、素材和版本映射；真实读者、订单和私有对话保留在各站。

## 现有站点的切换顺序

1. 分别备份国内库、海外库和原始素材归档。在隔离环境创建底座，使用各知识源的源文件、版本和归档重建一部作品。保留各站作品 UUID 与 slug 的对照，用于核对读者收藏和历史链接。
2. 从底座向 cn 和 global 分别导出该作品。先导入两个站点的测试库，核对章节、角色、场景、证据、图片和原有收藏链接。海外站另行审核译文。比对切换前后的用户、订阅、订单和会话记录。
3. 国内站按作品接管。在原生产任务停止写入后导入首个国内修订，通过现有 App 和 API 验证，保留原库备份。海外站可在另一个发布窗口用自己的修订完成同样的切换。
4. 每个市场各自保留上一份已验收的内容。已经导入新版后，需回退内容时，在底座从已验收的数据重新生成更高修订，只向目标市场发布。正式启用持续订阅前应演练停机追赶、重复投递和单站撤回。
