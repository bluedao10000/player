# 追更、发布与旧采集切换

代码默认关闭追更和邮件。合并代码不会修改正在运行的容器、定时器、数据库或邮箱。以下操作按环境独立进行。部署前先保存当前镜像摘要、Compose 项目名、两个数据库备份和 systemd 清单。切换前确认[内容库配置](../../../docs/content.md)与[统一 API 的访问和回退方式](INTEGRATIONS.md)。

## 日常操作

1. 从邮件链接 `/?task=<id>` 登录，或打开「剧集待办」。先检查来源、季度和集号。未绑定作品先核对 Bangumi 条目。热门候选可收录或忽略，忽略后 14 天内不再推荐。
2. 领取新集。仅有日本播出日期、国内整季排期或证据冲突时，核实本集已播时间和国内分集 HTTPS 地址。特别篇和无法判定集号的条目留待复核。待办不会向读者公开。
3. 填写阅读内容、角色状态、开场及引文，保存草稿，校对预览。需要时使用选定模型协助拟稿或带问题试演。无模型时可手动编辑和预览开场。确认发布后，读者才可看到本次修订。版本冲突先重新读取最新内容，再决定如何修改。
4. 已发布的分集可更正、撤回、继续做推广。制作图片、登记外站链接和站内发布分别确认。制作失败不会撤销站内修订。

## 部署顺序

1. 按 Player 手册在原 Knowledge 数据库执行迁移，确认 097 回执表和 098 首页发布时间投影存在。统一模式在 API 进程中启用内嵌内容读写，在回环或受控内网地址独立监听运营请求。沿用旧部署时，先启用独立的只读 content，再启用仅回环监听的 knowledge-ops。写入使用 `CONTENT_PUBLISH_DATABASE_URL`，公开服务只读两张快照表。两者不共用数据库角色。需要带问题试演时，额外配置 Knowledge 的 `EDITOR_ROLEPLAY_MODEL_*`。
2. 让 Ops 容器通过受保护的 HTTPS 地址访问独立运营入口。可在 Knowledge 主机用 Tunnel 指向回环服务，在专用主机名上仅允许对应的 Access Service Auth 身份。只代理所需的内部路径。容器中的 localhost 指容器自身，不能用它连接远端 Knowledge。公开 reader 和 content 路由不开放内部接口。
3. 按 [Cloudflare 部署手册](CLOUDFLARE_DEPLOY.md) 在 Ops 数据库用迁移角色执行 `npm run migrate`，为 Hyperdrive 角色补齐 discovery 权限，禁用查询缓存。将下表配置注入 Worker 后部署至影子模式。新版本应重新启动容器以载入环境变量。工作台浏览器不会拿到这些令牌。
4. 国内 API 先发布，再分别上线 H5 与 iOS。新接口 `/api/v1/knowledge/latest-updates?region=cn` 与 `/ios-data/v1/latest-updates` 走读者站。每部作品最多保留一集，按国内播出与首次发布中较晚者排序，最多 12 部。旧客户端仍用周更。停掉 Ops 不影响公开查询。

| 配置 | 用途 |
| --- | --- |
| `OPS_DISCOVERY_MODE` | `off` 停止，`shadow` 只读来源和目录并写独立的影子记录，`active` 接管。 |
| `CRON_SECRET` | Worker 通过私有容器绑定分别触发追更和指标，每五分钟一次。无需设置指标 URL 就能追更。勿放行公网 Cron。 |
| `KNOWLEDGE_OPS_URL` | 私有 HTTPS 根地址，不含 `/internal/ops`、查询串或用户凭据。 |
| `FOLIO_OPS_READ_MODE`、`CONTENT_API_URL` | 统一模式设为 `api`，公开内容地址指向读者 API。已发布角色稿和当日发布记录使用私有入口和编辑令牌，工作台不持有内容库连接。 |
| `KNOWLEDGE_DISCOVERY_TOKEN`、`KNOWLEDGE_EDITOR_TOKEN` | 分别对应来源和人工操作，在 Knowledge 端配置不同的随机值。影子核对只需要前者。 |
| `KNOWLEDGE_OPS_CF_CLIENT_ID`、`KNOWLEDGE_OPS_CF_CLIENT_SECRET` | 运营入口由独立 Access 应用保护时同时设置。与编辑人员登录凭证隔离。 |
| `OPS_DISCOVERY_MAX_WORKS_PER_RUN`、`OPS_DISCOVERY_FOLLOW_SUBJECTS` | 每轮默认 12 部，范围 1 至 40。手选加速的已绑定 Bangumi ID 用逗号分隔。 |
| `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD` | 运营域名对应的 Access 身份校验。独立单人 Basic 可指定 `OPS_BASIC_EDITOR_EMAIL` 记名操作，不启用白名单发信。 |
| `OPS_DISCOVERY_ACCESS_ACCOUNT_ID`、`OPS_DISCOVERY_ACCESS_GROUP_ID`、`OPS_DISCOVERY_ACCESS_API_TOKEN` | 同一运营应用实际使用的显式邮箱组。授权只读组配置。空名单、复杂条件、嵌套组、域名规则或读失败时暂停发信并告警。 |
| `OPS_DISCOVERY_ORIGIN`、`OPS_DISCOVERY_MAIL_FROM`、`OPS_DISCOVERY_RESEND_API_KEY` | 运营站的 HTTPS 根地址、已验证发件身份和单独的 Resend 凭据。 |
| `OPS_DISCOVERY_MAIL_ENABLED` | 仅 active 下设为 `1` 才投递。关闭时保留尚未投递的事件，恢复前核对积压。 |

常规部署留空外部 API 覆盖地址。只允许受信环境配置来源和服务商端点，测试使用环回替身。标准 bangumi-data 未提供逐集证据时，国内状态进入「待核实」。如接入增强排期，在对应国内 onair 站点的 episodes 提供 externalEpisodeId、episode、status、airedAt 与 url。ID 和集号均匹配、证据一致且已到播出时间才自动认定已播。

## 接管验收

- **影子阶段**保持旧采集唯一写入。至少跑完一个实际更新周期，覆盖三部在播和一部未收录热门候选。核对已绑定分集、待核实、忽略、撤回、活跃作品未映射项及两站可见修订。影子阶段不导入 Knowledge、不发信、不允许编辑。不要使用清理孤立容器的部署命令。
- **核对报告**使用单独只读 Ops 数据库连接、采集凭据和所需的服务身份。可选配置 `FOLIO_DISCOVERY_PUBLIC_ORIGIN` 指向国内读者 API。结果只留在受控环境。报告不操作旧进程，也不将首页未入榜视为未发布。检查每部活跃作品都能唯一映射、没有未完成批次或失效来源，再核实邮件和站点证据。

```sh
umask 077
mkdir -p .local
OPS_DISCOVERY_MODE=shadow npm run --silent discovery:report > .local/shadow.json
```

- **切换窗口**先在隔离环境验收编辑、收录、修订回滚和白名单测试投递。现场按部署方式核对读写身份，独立服务可运行 [verify-handoff.py](../../api/content/admin/ops/verify-handoff.py)，备份来源游标，暂停旧调度并等待在途写入结束。切换 active，保留原镜像和回退路径。检查新一轮入库、实际白名单及来源后，再开启发信。首批积压按每人一封汇总，在完成对账后的上海时间 09:00 投递。新集每批合并，热门候选每日 09:00 汇总。
- **确认稳定**检查重复触发无重复待办、每人每个事件只发一次。对新增且有国内依据的分集，目标一小时内看到待办和发信服务受理。以新请求验证发布、纠错和撤回后五分钟内两端分集及修订一致。对已处理工单验收后才退役旧服务和定时器。保留管理、备份、订阅方仍需的发行工具和历史数据。
- **回退**先关闭邮件和追更，确认没有在途采集租约，再恢复旧版镜像与调度，确保只有一个写入方。保留已发生的人工发布与通知回执。若误发内容，按单集撤回，避免覆盖整个数据库。

## 运行与验证

正常情况下，追更对在播、近 90 天更新及人工关注作品每 30 分钟检查一次，其余映射在上海时间 03:00 分批复查。每次按外部 ID 分页获取到期作品的完整分集集合，单部最多 3000 条，超限或分页漂移按异常处理。此版本使用逐作品集合差异，来源变更记录保留为审计依据。热门样本每六小时一次，按在看人数排序。连续两次进入前 20 或 24 小时内上升至少 10 位且进入前 30，每日最多新增五部。

关注连续两轮失败、积压和邮件未知状态。每轮有时间和作品数上限，活跃作品过多时按实测调整批量。邮件重试复用幂等键，超出窗口先在服务商核对回执。不要删除发件箱来重试。

从仓库根目录执行，使用 Node 24、Go 及 Python 3。自动拉起并清理临时 PostgreSQL。第三方来源、白名单和邮件由回环服务替代。默认依次验证独立内容服务与统一 API。

```sh
npm ci
npm run install:ops
npm run build:reader-api -w @anime/web
npm run check:ops
npm run test:ops-handoff
```

## 自动分流与复查

每次对账按来源重新计算 `autoLane`，无需运营逐集领取。此字段只表示由系统跟踪，底层 `review` 仍保留证据门槛。试运行只更新 shadow 记录。清晨简报按处理方式、作品折叠，可展开查看原始链接。原有任务链接继续可用。

- 已有目录正文的正片不重复建稿。其余缺国内分集证据的正片按来源日期分组，超过 365 天归为历史补录，日期仅用于排序分流。
- 明确非正片单列，延期和未来排期自动复查。站内原创 tidepost 无需外部绑定。只有在相同来源的作品、分集 ID 和集号一致，国内已播时间和 HTTPS 凭据齐全且无冲突时，才自动转入待更新。
- 缺少证据时不发送催办。集号重复、来源冲突、未确定类型的集号、其他作品未绑定和人工接手事项仍供编辑判断。决策时先看来源，选择可信凭据或暂缓，不以日本播出日期代替国内证据。
- 巡检按作品检查 discovery.jobs 的失败次数、最后成功时间和下一次到期时间。按 mode、value->>'autoLane'、value->>'reason' 聚合 discovery.tasks 核对数量。外部数据长期没有分集证据时应补充分集数据源，不能用整季排期确认已播。

## 日本进度自动发布

广州以 active 模式运行。OPS_JAPAN_AUTO=1 开启自动出版，OPS_JAPAN_BATCH 每轮 1 至 3 部，每部优先较早的待更集。Bangumi 仅给日期时，等日本当地播出日结束。只处理映射无歧义、有简介且未入库的近期正片。日本日期、站内发布时刻和国内播出凭据独立保留。国内周历不会使用日本日期。正文和角色场景由 Magpie 生成，由知识库在同一事务内核对来源、保存和发布。发现已有草稿或修订时不得覆盖。关闭自动出版不会停止追更。

OPS_DISCOVERY_SINGLE_RECIPIENT 指定单一通知地址，覆盖邮箱组模式并校验重试收件人。地址、发信身份、Resend 密钥均由运行环境注入。自动发布范围限于站内，不含社交平台。
