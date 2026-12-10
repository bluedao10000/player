# folio-knowledge · 知识底座

此项目独立运行 PostgreSQL、sync、知识生产工作台，并按市场发布作品。它拥有源知识与发布修订。国内 folio-player 和海外 folio-global-reader 分别导入本地读库。共享 Agent 从 folio-agent 项目取得，底座单独配置生产实例和模型预算。

新环境的 Compose 项目名为 `folio-knowledge`。已有环境若使用 `story-knowledge`，在该环境的私有 `.env` 中保留 `COMPOSE_PROJECT_NAME=story-knowledge` 即可继续挂载原数据卷。

## 从空库跑通一部作品

先在 folio-agent 仓库构建 `folio-agent:0.1.0`。在本项目的 .env 中设置 `POSTGRES_PASSWORD`。以下示例使用附带的原创作品「潮汐邮局」，可在两个站点都停机时运行。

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

## 工作台与测试

开发工作台使用 `go -C apps/api run ./cmd/knowledge-api`（默认 127.0.0.1:4323）配合 `npm ci && npm run dev:workbench`。为 API 设置底座专用的 DATABASE_URL、KNOWLEDGE_ADMIN_OPERATOR 和 KNOWLEDGE_ADMIN_TOKEN，并在 Vite 开发环境配置相同令牌。受限生产工作台入口为 `apps/api/cmd/workbench`。常驻采集通过 `docker compose up -d sync agent` 运行，模型配置位于未入库的 .agent.env。

```sh
npm run build:workbench
npm run check
go -C apps/api test ./...
go -C apps/sync test ./...
```

设置指向隔离测试数据库的 KNOWLEDGE_TEST_DATABASE_URL 后，测试会实际执行发布、两站导入、重复投递、损坏输入和单站撤回。首次创建底座沿用旧生产程序需要的历史迁移基线。迁移现有内容时应备份并演练作品、素材和版本映射；真实读者、订单和私有对话保留在各站。

## 现有站点的切换顺序

1. 分别备份国内库、海外库和原始素材归档。在隔离环境创建底座，使用各知识源的源文件、版本和归档重建一部作品。保留各站作品 UUID 与 slug 的对照，用于核对读者收藏和历史链接。
2. 从底座向 cn 和 global 分别导出该作品。先导入两个站点的测试库，核对章节、角色、场景、证据、图片和原有收藏链接。海外站另行审核译文。比对切换前后的用户、订阅、订单和会话记录。
3. 国内站按作品接管。在原生产任务停止写入后导入首个国内修订，通过现有 App 和 API 验证，保留原库备份。海外站可在另一个发布窗口用自己的修订完成同样的切换。
4. 每个市场各自保留上一份已验收的内容。已经导入新版后，需回退内容时，在底座从已验收的数据重新生成更高修订，只向目标市场发布。正式启用持续订阅前应演练停机追赶、重复投递和单站撤回。
