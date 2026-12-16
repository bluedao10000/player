# Phase 1 · Folio 阅读统计

当站点构建启用阅读统计且浏览器没有保存偏好时，H5 默认开始记录，通过 Reader API 和 Gin 将事件写入读者 PostgreSQL。读者可以在页脚关闭，浏览器会记住这项选择。运营可用只读 SQL 查询 `growth_reader_activity`，如需事件计数界面可单独启用私有 Umami。浏览器直接加载的第三方统计脚本为零。

**D1 上线更新。** 402b5736 已在正式链路完成同意、撤回、去重与分流验收，生产起算时点为 2026-11-29 11:59:26（北京时间）。首个完整周为 11 月 30 日至 12 月 7 日零点，真实基线待窗口结束后计算。下文 Phase 1 验收记录保留原阶段时间口径。[D1 生产回执](d1-release-readiness.md)

## 工具决策与费用

2026-11-29 核对官方资料。各渠道分别保留数据源、日期、时区、覆盖范围和权限。

| 工具 | 能回答的问题 | 使用决定与成本 |
| --- | --- | --- |
| 百度统计 | 配置站点并安装监控代码后，查看国内访问来源和访客报告 | 站长版与商业分析产品分别核价。本轮无需采购；高级功能与导出费用须以账户实际权益为准。百度要求显著告知、持续有效授权、撤回机制等。首版不在读者页注入百度脚本，避免全 URL、账户回跳参数及重复采集。[站点设置](https://tongji.baidu.com/web/help/article?id=170&type=0) · [产品与账户](https://tongji.baidu.com/web/help/articleList?category=13&type=0) · [隐私政策](https://tongji.baidu.com/web/help/article?id=330&type=0) |
| Umami | 哪些事件和来源分类有活动 | 自托管软件免费，主机、磁盘、备份与运维按实际资源计费。选定经拉取验证的 v3.5.0；官方要求 PostgreSQL 12.14+，推荐 UTC。现有 Compose 为 PostgreSQL 17。只增可选应用容器、独立数据库及用户。云托管有独立配额和订阅，本方案不使用。[安装](https://docs.umami.is/docs/install) · [版本](https://github.com/umami-software/umami/releases/tag/v3.5.0) · [费用](https://umami.is/pricing) · [变量](https://docs.umami.is/docs/environment-variables) |
| Google Search Console | Google 搜索展示、点击、CTR 与查询 | 免费，由域名持有人验证。无需安装行为脚本；按引擎自己的定义读数。[产品](https://support.google.com/webmasters/answer/9128668) · [验证](https://support.google.com/webmasters/answer/9008080) · [表现报告](https://support.google.com/webmasters/answer/10268906) |
| Bing Webmaster Tools | Bing 抓取、索引、关键词和点击 | 免费；可导入已验证的 GSC 站点或单独证明所有权。无需引入 Clarity。[官方入门](https://blogs.bing.com/webmaster/2025/6/Start-Using-Bing-Webmaster-Tools-to-Improve-Your-Site-Visibility/) |
| 百度搜索资源平台 | 百度的站点抓取与搜索表现 | 与百度统计分别开户、验权和读取。本站账户可用功能及配额待持有人确认。站点提交、robots 改动归 Phase 2。[官方入口](https://zy.baidu.com/) |

Umami 的服务端副本使用 /api/send，仅传固定站点、事件名、页面类别和枚举来源。它看到的是 Folio 代理，故只查看**事件计数**。网络故障可能造成副本少计；浏览器无需等待 Umami。访客识别、收入、漏斗和留存以 Folio 账本为准。各站长平台的点击量与到站会话可并排检查，不相加。[发送接口](https://docs.umami.is/docs/api/sending-stats) · [实际转发字段](../../apps/web/src/features/analytics/umami.server.ts)

## 事件契约

入口为同源 POST /reader-auth/analytics。浏览器按 JSON 白名单发送，代理校验 Origin、媒体类型、体积，转发到私有 Gin。公开网关为此路径独立限流。Gin 拒绝未知字段，按服务器环境、UA 和测试标记分类。数据库事件主键去重，网络或服务短暂失败时浏览器以同一键重试一次。页面关闭、断网、拒绝存储、关闭统计均可能影响覆盖率。不可用时读者仍可继续阅读。[浏览器事件](../../apps/web/src/features/analytics/events.ts) · [Gin 接收端](../../apps/api/internal/handler/reader/growth.go) · [入库查询](../../apps/api/internal/repository/queries/reader/growth.queries)

| 字段 | 来源与语义 |
| --- | --- |
| event_id、event_time、event_name | 浏览器随机 UUIDv4；数据库接收时间 timestamptz。登录、注册、交易使用业务发生时间与业务唯一键 |
| anonymous_id、session_id | 首次记录事件时生成随机本机 UUID。标签页内 30 分钟无事件后新建会话；匿名跨设备无法判同。关闭或成功退出账户时清除本机统计标识，下一位使用者重新分配身份 |
| user_id | 同源 HttpOnly 会话经服务端校验取得的内部账户 UUID。未登录为空。读数仅将同一匿名标识、同一会话内唯一已验证账户所对应的匿名事件归入该账户；同一会话出现多账户时，未登录事件保留匿名身份 |
| page_type、content_id、work_id | 页面类别枚举；公开内容 slug 与作品版本 slug，二者组合标识内容，目录页留空。原创 /story 与 /character 使用 tidepost。work_id 在统计中为稳定路由 slug，关联知识库 UUID 时用公开作品映射 |
| source、medium、campaign | 会话首触；认可的搜索、社交域名或来源标签，其余归 direct/referral。medium 允许 organic、social、referral、direct、email、cpc、paid、other；显式未知媒介归 other。campaign 仅允许 first-readers、kusuriya-ep12、xhs-profile、roleplay-card、answer-card，其余留空。分享使用 folio 和 share。无 referrer 或隐私浏览会损失归因 |
| device_type、environment、traffic_type | 按视口分 mobile / tablet / desktop。环境由 Gin 配置，分类为 production / test / development。流量按 internal、agent、crawler、reader 顺序识别。无需 Cookie 才能归入 reader |
| milestone、consent_since | 进度仅 25/50/75，其余为 0。开始记录的时间用于避免给此前已创建的登录会话补记转化；不会向 Umami 转发 |

| 事件 | 触发与去重 |
| --- | --- |
| page_view；work_view、character_view、chapter_view、scene_view | 统计开启时记录已渲染页面；按路由路径和导航身份防同次重复，内容页追加对应详情事件。锚点滚动不增加浏览 |
| reading_start | 正文与视口相交且标签页可见，累计 10 秒。自然人有效阅读的可观测代理；同一会话、作品、章节只记一次 |
| reading_progress；chapter_complete | 达到有效阅读后，视口下沿到达正文 25%、50%、75% 各记一次；95% 记完成。同一会话返回章节、重发或来回滚动不会重复计入。短章可一次达到多个档位，无法据此判定逐字读完 |
| reading_time | 额外事件；每累计 15 秒可见正文发一次，后台或卡住的长采样间隔跳过，仅传时间片，无正文。离开时不足 15 秒的余数舍去 |
| scene_return | 在场景页点击回跳，落地章节路径与 hash 匹配，且段落元素存在 |
| bookmark_add | 访客本机书架写成功，或登录态书架服务确认成功；移出后再次加入属于另一次动作；首次收藏指标按读者去重 |
| signup_complete、login_complete | 统计开启时，H5 在签发后 5 分钟内携带有效会话产生事件，服务端补记该次登录；身份与会话在同一事务中新建时同时记注册。会话与账户各有稳定业务键。旧会话没有签发标识，不补历史。此漏斗可能漏记登录后立即关页的读者 |
| return_visit | 同一本机上次活动距今至少 30 分钟，在新会话首次触发。留存按自然日发生的有效阅读另算 |
| membership_purchase | 从 growth_membership_purchases 读取支付宝已支付会员单和 Production StoreKit 已购买记录，按渠道加业务键唯一。保留退款/撤销时间和币种；交易缺少的会话、内容与渠道字段为 NULL，traffic_type 为 settlement，报告仅连接正式交易库。浏览器不能提交注册、登录或购买成功；收入不依赖行为统计同意 |

[阅读计时与授权控件](../../apps/web/src/features/analytics/preferences.tsx) · [迁移及账本视图](../../database/migrations/069_growth.sql)

## 指标字典

统一使用北京时间，日/月为自然日/月，周为周一 00:00 至下周一，不含区间右端。行为指标取 growth_reader_activity，已限定 production 且 traffic_type=reader；人数为 distinct reader_key，会话数为 distinct session_id，章节键为 (work_id,content_id)。统计覆盖已开启记录且可识别的读者。人机识别按已知特征，匿名跨浏览器、清除存储和退出统计会引入偏差。首次均指保留窗口内首次观察到，历史不足 90 天须标明上线日期。分母为零报告“暂无样本”；尚未结束的队列单列。

| 指标 | 窗口、分母与计算 |
| --- | --- |
| Organic Search Sessions / Referral Sessions / Social Sessions | 自然周内，按该会话首个事件日期归属，分别对 medium=organic / referral / social 的会话去重计数 |
| New Readers | 保留窗口内首次 page_view 位于当周的读者数 |
| 首次阅读率 / 首次收藏率 / 注册转化率 | 以当周 New Readers 为队列，首次访问起 7 天内分别发生 reading_start / bookmark_add / signup_complete 的人数 ÷ 队列人数；只报观察满 7 天的队列 |
| 章节阅读完成率 | 当周 reading_start 的不同（会话、作品、章节）中，同会话同章随后出现 chapter_complete 的比例；跨周完成归开始周 |
| 每用户阅读章节数 | 当周不同（读者、作品、有效章节）数 ÷ 当周有效读者数 |
| 场景探索率 / 跨作品浏览率 | 当周有效读者中，同一周至少打开一个 scene_view / 浏览至少两个不同作品版本内容页的人数占比；跨作品按详情事件的 work_id 合并 |
| 阅读时长 | 当周 reading_time 条数 × 15 秒；平均阅读时长再除当周有效读者数。定时采样是估算 |
| **Weekly Engaged Readers / Monthly Engaged Readers** | 自然周 / 月内至少一个 reading_start 的去重读者。周指标为北极星 |
| D1 / D7 / D30 | 按首次有效阅读自然日 D 分组；D+n 当日再次有效阅读的人数 ÷ 当日首读人数。只计算 D+n 已结束的组 |
| 收藏后回访率 | 当周首次 bookmark_add 的读者中，次日至第 7 个自然日，在另一会话再次有效阅读的人数占比 |
| 会员转化率 | 当月有效读者中，首次有效阅读后至当月结束有首次已付会员订单的人数 ÷ 当月有效读者数；通过已验证账户关联。未关联身份记入分母，单列身份匹配覆盖 |
| 会员续费率 | 当月会员权益到期的不同付费账户中，到期前已衔接下一期或到期后 7 日内续上有效付费期的人数 ÷ 到期账户数；按 growth_membership_purchases 的 starts_at、ends_at 与退款状态合并有效权益，不含赠送，观察至月末后 7 日 |
| 收入 / ARPPU | 按币种报告当月实付总额及当月退款额，净收=当月支付−当月退款；ARPPU=当月支付总额 ÷ 同币种当月去重实付账户。视图按订单/商店交易键去重，缺价格、缺币种单列；未获得结算汇率时不合并币种 |
| 内容生产成本 | 以制作库模型调用回执/供应商对账为来源，按发生月及作品归集，含返工、失败计费和图像调用，回执键去重。已核对金额分币种合计；只有 token、张数或缺报价的部分单列，不以免费估算。[成本账本](../模型用量与计费.md) |

北极星查询可直接交给只读运营角色。先记录采集启用时间，排除启用当周的不完整窗口；只有经过生产验收后才开始制定增长目标。

```sql
SELECT date_trunc('week', event_time AT TIME ZONE 'Asia/Shanghai')::date AS week_start,
       count(DISTINCT reader_key) AS weekly_engaged_readers
FROM growth_reader_activity
WHERE event_name = 'reading_start'
GROUP BY 1 ORDER BY 1;
```

## 发布、运维与验收

1. **第一方最小发布。** 对正式读者库做可恢复备份，通过正常迁移入口应用 069，核查 reader_events、growth_reader_activity 和 growth_membership_purchases。读者 API 数据库角色需能读会话和身份、插入与清理 reader_events；汇总使用独立只读角色。先发布 Gin、Reader API 和网关，再以 VITE_FOLIO_ANALYTICS=1 重建 H5，Gin 运行时设置 FOLIO_ANALYTICS_ENV=production。预发布用 test，本地用 development，严禁测试进程连接正式库。正式站沿用已有 HTTPS；服务间跨机走受保护的既有网络。环境模板仅含变量名。[部署模板](../../deploy/.env-example) · [网关](../../deploy/gateway/nginx/routes.conf)
2. **保留、删除与停用。** 开启维护的 API 启动时及每小时清理超过 90 天的第一方事件。日志仅供运维，沿用原网关独立保留策略。用户可在页脚撤回；本机即时停止未来上报。收到删除申请时由授权人员核验身份，按 user_id 或读者能证明持有的 anonymous_id 定向删除，核对备份过期及恢复后重放删除。支付法定业务账本独立管理。紧急停采可设 Gin 环境为 disabled 并重启（禁写、继续清理），H5 构建开关置 0 重新发布。回滚前端不需要撤销数据库迁移。
3. **可选 Umami。** 正式机器的 CPU、磁盘、可用连接及备份窗口尚未实测；余量不足时保持第一方采集即可。使用已有 PG 集群的独立 umami 数据库和仅能管理该库的用户，数据落在现有持久卷。将数据库 URL、APP_SECRET、2FA 加密键放在主机密钥存储或权限 0600 的环境文件。两个密钥分别用 openssl rand -hex 32 生成。组合 deploy/docker-compose.yml 和 deploy/compose.umami.yml，先 config --quiet，再按正常发布流程仅启动 umami。镜像以版本和 digest 固定，端口仅绑定服务器回环 23830。初次登录在私网完成，立即替换默认密码、启用 2FA、关闭公共分享。通过已有身份网关或[管理端双向 TLS 配置](../../deploy/umami/private-nginx.conf.example)将 HTTPS 私有域名反代至 127.0.0.1:23830，TLS 与 ACL 生效后才开放管理访问。通过认证的管理用户读取报表；服务端 /api/send 只允许 Reader API 所在私网访问。不要把管理 token 交给 H5。[Compose 叠加文件](../../deploy/compose.umami.yml)
4. **接通计数副本。** 在私有 Umami 添加 www.folio.example，把其网站 ID 和可从 Reader API 访问的内部服务地址分别设置为 FOLIO_UMAMI_WEBSITE、FOLIO_UMAMI_ORIGIN；跨主机使用受保护的 HTTPS 地址。两个参数留空即可停用。浏览器不会下载 tracker。只有 Gin 成功插入的 production/reader 前端事件会异步转发，失败仅记录状态，不回填重复计数。Umami 不持有账户、匿名 ID、原始路径、来源 URL、设备标识、凭据和订单。登录/注册及交易以库内视图核算。不要用 Umami 的独立访客数计算 WER。
5. **备份恢复。** 第一方事件跟随正式读者库备份，Umami 单库另做每日 pg_dump -Fc；密钥与备份分开保存，备份加密并按批准期限轮换。每次升级前留一份，先恢复到空的隔离数据库，用 pg_restore --exit-on-error 核对事件按日计数、Umami heartbeat、管理登录与 2FA，再升级。恢复读者库后先执行 90 天清理与删除重放，再允许查询。可选副本故障时，先关转发；运维检查服务状态、磁盘和 /api/heartbeat，第一方事件可继续入库。
6. **正式验收路径。** 由运维用新手机浏览器先设置 localStorage['folio.analytics.internal']='1'，确认页脚默认开启。在真实章节停留可见正文 10 秒，滚动越过各档，往回滚再划到底，进入场景再回跳，加入书架，随后关闭统计并刷新，确认没有新的统计请求。各操作检查 /reader-auth/analytics 响应和库内明细；网络面板确认正文、原始查询串、邮箱和 token 未出现在分析请求体。内部访问只应出现在 production/internal，不计入 WER。登录、注册使用专用测试身份；支付仅用隔离账本夹具验收。对同一数据包重发，事件总数不增长。用单独测试浏览器验已知爬虫 UA、webdriver、无 Cookie 且可用本机存储的普通浏览器。自动化必须标识身份；未知或伪装 UA 仍会造成误差。
7. **读数核对。** 确认 H5 与代理 p95、数据库入库错误率和资源变化，超时可先关副本。记录版本、环境、授权覆盖边界与开始时间。正式自然访问出现后分别核对读者表及副本趋势。站长平台须独立验权；尚无数据时记“待观察”。Cloudflare 的既有边缘采集设置与保留期应由账户持有人另外核对，本开关仅管理新增的 Folio 统计。

```sql
SELECT environment,traffic_type,event_name,milestone,count(*)
FROM reader_events WHERE event_time >= now()-interval '1 hour'
GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;
```

### 本轮验证记录

- 在隔离 PostgreSQL 17 从空库应用迁移，用测试覆盖重复请求、不同事件 ID 重复进度、UA/自动化/内部分类、同意后新登录与注册、身份去重、拒收额外私密字段和伪造交易事件、支付宝及 StoreKit 正式与沙箱账本分流。可用专用 KNOWLEDGE_TEST_DATABASE_URL 运行 go -C apps/api test ./internal/handler/reader -count=1。
- 在本机启动实际 H5 静态构建、Reader API、Gin 与临时 PG，以公开章节快照提供阅读内容。390px Chrome 中，未授权零上报；同意后记录章节浏览、匿名加入书架、有效阅读、进度档位与阅读时间；继续实测到章节完成、场景详情和返回原段。将临时会话模拟为闲置 30 分钟后刷新，产生 return_visit。撤回后刷新零新增。合成流量落在 test/agent。开发 SSR 的 /me 返回 200 并包含统计设置。未访问生产账户、未制造正式读者。
- 拉取固定 Umami 镜像并在隔离库运行，/api/heartbeat 成功。以服务端转发函数发送测试 reading_start，数据库记录 /chapter；将 pg_dump 备份恢复至另一空库后仍能读到同一条事件。隔离 Nginx 的双向 TLS 验收中，无客户端证书返回 400，有受信证书访问 heartbeat 返回 200。生产域名 TLS、管理员 2FA、正式备份计划和首个真实样本均待持有人配置或验收。

### 需要你配置的账号、域名与凭据

| 项目 | 持有人动作 | 影响范围 |
| --- | --- | --- |
| 正式读者部署 | 确认隐私说明、撤回与删除受理入口、日志和备份期限；审核发布版本并配置生产开关、数据库角色 | 第一方正式采集与基线；无需第三方账号 |
| 私有 Umami（可选） | 指定私有域名、TLS、管理访问策略，创建独立 PG 用户、数据库和两个密钥，设置管理员密码、2FA、网站 ID 和内部连接地址 | 仅影响 Umami 计数和管理 |
| 百度统计（可选） | 持有人创建站长账户及站点，核实权益与授权要求。启用第三方收集前另审知情同意、儿童保护、退出和删除方式 | 本轮保持关闭 |
| GSC、Bing、百度搜索资源平台 | 域名持有人取得账号；GSC 配置 DNS 验证，Bing 可导入已验证站点，百度按后台给出的流程验权，仅授予分析人员必要权限 | 各平台搜索表现；不影响阅读采集 |
| Cloudflare | 核对现有 Insights 的启用范围、数据访问权限与隐私披露 | 区分边缘数据与应用事件 |

请在主机或管理控制台配置秘密值，仓库和聊天中只登记变量名及验证结果。Phase 2 的 robots、sitemap、索引策略与内容选题仍待单独确认。

## folio-ops 内部接口

在国内站读者库应用迁移 101。两个地址均指向 Go API，沿用私网或受控隧道，公开读者网关继续拒绝其他 API 路径。工作台与 API 两端分别配置两枚不同的随机密钥，调用时使用 `Authorization: Bearer <token>`。密钥留空时对应接口返回 503，鉴权失败返回 401。

| 工作台配置 | 方法和路径 | 密钥 |
| --- | --- | --- |
| `FOLIO_PREVIEW_URL` | `POST /api/internal/ops/roleplay-preview` | `FOLIO_PREVIEW_TOKEN` |
| `PLAYER_METRICS_URL` | `GET /api/internal/ops/pack-metrics` | `PLAYER_METRICS_TOKEN` |

试演沿用国内站角色稿服务、试点范围和陪聊模型。每次只接受一条 1 至 600 字符的 speak，语言为 zh-CN 或 en。回复取 `session.state.turns[0].answer`。模型调用产生上游用量，读者库不创建会话、不扣额度。

落地统计沿用 H5 构建开关 `VITE_FOLIO_ANALYTICS=1` 和 API 运行时 `FOLIO_ANALYTICS_ENV=production`，尊重阅读统计开关。每个合法 utm_content 按匿名浏览器标识去重。当前标签页的阅读会话沿用最近一个有效图文包，空闲 30 分钟后失效。游客成功提交即计首轮，同一游客完成两轮才计第二轮，成功认领且满足两轮才计注册。失败、打断和请求重放不会增加完成轮数。

工作台每五分钟拉取一次，按其契约每次最多返回最近变动的 500 个包。90 天无新活动的明细随阅读统计清理，仅保留按包汇总的人数。明细过期后再次访问会重新计入。
