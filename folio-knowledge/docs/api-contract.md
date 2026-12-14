# 编辑、发布与共享内容接口

## 四项职责

| 谁在操作 | 可写入的位置 | 谁能看见 |
| --- | --- | --- |
| Folio Ops 采集 | 通过 `knowledge-ops` 写入来源及变化 | 有权限的运营可以在任务中核对来源 |
| Folio Ops 编辑 | 通过 `knowledge-ops` 保存草稿、试演和发布 | 草稿只供编辑取回或试演 |
| 共享内容服务 | 只读。通过独立数据库凭据读取发布数据 | 两站共用公开正文。角色演出材料仅交给带服务令牌的业务 API |
| 国内和海外业务 API | 各自的站内库 | 会话绑定本站读者、作品分集、角色场景和内容修订。账户、订单和对话不跨站 |

## 更新来源

Ops 获取现有目录、映射、可用分集及发布修订，从 Bangumi 和 bangumi-data 收集资料。私有接口提交归一化来源批次，重复内容复用已有记录。排查可在 Ops 查看最近一次成功、未绑定作品和缺集。使用管理 CLI 的 `knowledge-content changes --after ID` 按变化游标查询，也可按 RFC3339 时间或作品过滤。

对于待收录作品或之前缺失的旧集，先核实外部条目、分集和国内播出，再编辑与发布。[新番首次发行](采集条目编辑发行.md)

## 私有接口

`knowledge-ops` 在单独进程提供 `POST /internal/ops/{operation}`，接收 JSON 和 Bearer 令牌。采集令牌只允许 `inventory` 和 `ingest`。编辑令牌用于 `bind`、`state`、`save`、`preview`、`publish`、`withdraw`。编辑写操作另传 `X-Folio-Ops-Email` 和 `Idempotency-Key`，更正及撤回使用当前发布修订。Ops 的浏览器请求先进入其业务 API，由服务端访问知识底座。公开内容进程只提供读接口。[部署与切换](Ops切换与采集下线.md)

## 编辑一集

日常从 Ops 的待办认领、编辑、试演并确认发布。人工维护时可从 `folio-knowledge/apps/api` 运行 `go build -o /tmp/knowledge-content ./cmd/knowledge-content`，或用管理镜像内同名命令。把编辑库连接放在私有环境变量 `CONTENT_PUBLISH_DATABASE_URL`。以下以《星际牛仔》第一集为例，修订号从命令输出读取。

```sh
tool=/tmp/knowledge-content
work=cowboy-bebop-tv
chapter=asteroid-blues
"$tool" draft-save "$work" "$chapter" 0 ./cmd/knowledge-content/testdata/bebop-episode-1.json
"$tool" draft-show "$work" "$chapter"
"$tool" preview "$work" "$chapter"
"$tool" episode-publish "$work" "$chapter" 1
"$tool" history "$work" "$chapter"
```

换一个 Codex 对话可用 `drafts` 列出稿件，再用 `draft-show` 取回。更正时从当前草稿修订开始保存，调用 `episode-correct WORK CHAPTER BASE DRAFT`。BASE 是当前已发布分集修订，DRAFT 是要发布的草稿修订。需要撤回时调用 `episode-withdraw WORK CHAPTER BASE`。使用旧修订操作发生冲突时，先取回当前内容并展示差异，再根据编辑原意修改。保留同一个章节 slug 和旧发布记录。

### 从对话发生前的原句挑选角色样本

在 `folio-knowledge/apps/api` 下运行以下命令，可用[原创转录样本](../apps/api/cmd/knowledge-content/testdata/weekly/harbor-frequency/transcripts.json)复核闻汐在第三集的说话方式。命令只读取本地文件，末尾的文件名可换成 `-` 从标准输入读取。无需数据库连接，不修改草稿或发布内容。

```sh
go run ./cmd/knowledge-content voice-samples harbor-frequency episode-3 wen-xi \
  ./cmd/knowledge-content/testdata/weekly/harbor-frequency/transcripts.json
```

输入须有 `locale`、`cast[].id` 和 `episodes[章节].onRecordBeforeChat`。每句写明 `character`、`text` 和 `source`，来源形如 `/work/harbor-frequency/chapter/episode-3#paragraph-1`。只把该场对话开始前确已说出口的原句放进这组记录。同一集有多个场景时，按各自开场时间截取转录。不要用之后的台词、旁白或编辑推测填满样本。

[筛选命令](../apps/api/cmd/knowledge-content/voice_samples.go)核对角色、作品和章节路径，按说话人去重。少于三句时停止，多于五句时优先选该角色在不同句子里反复使用、其他人较少用的句首或句尾片段，最终按转录顺序输出三至五句。输出是场景 `voice` 字段的候选值。人工逐条回看原段，确认锚点存在、说话人、授权和时间顺序，再把样本合入对应场景，保留经核实的 `habits` 和 `avoidPhrases`。缺少原句时保留原有编辑说明。工具无法证明转录真实，生成的演绎对白不得回填为原句。

## 部署边界

共享内容进程通过独立只读连接 `CONTENT_DATABASE_URL` 读取发布页。先升级知识库和内容进程，再升级国内读者库到 [100_reader_episode_progress.sql](../../folio-player/database/migrations/100_reader_episode_progress.sql)、海外读者库到 [097_reader_episode_progress.sql](../../folio-global-reader/database/migrations/097_reader_episode_progress.sql)，然后启动两站 Go API 与读者页面。角色稿服务与两站 Go API 使用同一个私有 `CONTENT_ROLEPLAY_TOKEN`。跨主机使用受保护的网络和 HTTPS。已有的 `CONTENT_API_URL` 继续负责原书目，单独接通周更或角色稿时分别配置 `WEEKLY_CONTENT_API_URL` 和 `ROLEPLAY_CONTENT_API_URL`。两个地址留空时沿用 `CONTENT_API_URL`。

`WEEKLY_ENABLED` 和 `ROLEPLAY_ENABLED` 默认开启。试点可在 `WEEKLY_PILOT_WORKS` 填逗号分隔的作品 slug，在 `ROLEPLAY_PILOT_EPISODES` 填逗号分隔的 `作品/章节`。空名单开放全部已发布内容。禁用或无法读取周更时，首页显示周更暂不可用。上游可用且没有当周条目时显示本周无更新。角色稿未发布、撤回或关闭时，角色场景不可用，旧作品页继续可读。旧版共享内容服务仍能提供角色稿，缺少猜想截止信息时业务 API 拒绝保存猜想。

猜想使用本站正式账户和当时的分集修订。原集更正后，页面显示新修订的猜想，旧选择保留在对应修订中。当地下一集已播，或已播稿明确回看该源集时，停止接受该源集的猜想。回看只认仍已发布、在当地已播的同一源修订。看过揭晓后，本站保留该账户的截止记录。后续撤回或更正不会覆盖这条记录。撤回分集稿后，原本就有目录正文的章节仍可通过原链接阅读。仅由分集稿产生的公开页面会随稿撤回，再访问原页面返回 404。

恢复时可单独关闭周更或角色稿开关，再修正对应的上游地址或试点名单。两站的迁移都是新增表。保留已保存数据，恢复上游和开关后会继续读取。上线切换及旧工作台下线分别处理。

### iOS 跨作品回访

国内读者服务用原有的角色稿令牌调用私有只读接口 [`POST /api/v1/knowledge/roleplay/activity-metadata`](../apps/api/internal/handler/content/activity.go)。请求只带 `region` 和 `episodes`，每批 1 至 60 个作品与章节标识。知识服务按地区和已播时间过滤，返回当前分集修订、集号、场景与角色名，以及后续集对该修订所列的选项编号。服务不接收读者身份、对话、个人选择或理由，也不返回揭晓结果。读者服务在本地匹配私有记录。公开网关无需开放此接口。

先更新共享内容进程，再更新国内读者服务、iOS 网关和客户端。无需为回访新增数据库迁移。当回访列表需要远端角色元数据且接口不可用时，读者服务返回 503，客户端保留同一身份已经加载的列表并提供重试。详见[客户端与读者服务约定](../../folio-player/docs/ios-chat-design.md#14-对话和猜想共用一个只读列表)。

## 复现双站验收

本地安装 Go 和 PostgreSQL 17，将 `initdb`、`pg_ctl`、`createdb` 和 `psql` 加入 PATH。在仓库根目录执行下列命令。脚本创建、关闭并清理自己的临时集群，无需提供线上凭据。它验证私有来源导入、令牌隔离、公开发布修订、匿名周更、分地区播出、两站独立登录、观看与已聊标记、追番、精确匹配修订和选项的私有揭晓、撤回、删号清理，以及分集 API 的本机 p95。还会检查更正后旧会话拒绝生成和撤回后保留的旧章节链接。在两站分别运行 `npm run build:reader-api -w @anime/web` 构建 Node 读者服务后，可追加 `--web` 验证真实 HTML 服务。执行环境限制 Unix socket 时，追加 `--tcp` 使用动态分配的本机回环端口。

```sh
python3 folio-knowledge/tests/episode_workflow.py
```
