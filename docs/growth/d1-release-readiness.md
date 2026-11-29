# D1 上线前检查与放行单

2026-11-29 北京时间。D1–D14 为 **11 月 29 日至 12 月 12 日**。已执行公网 GET、生产宿主机只读检查、数据库只读事务和本机隔离测试。本单保留上线前快照。负责人随后放行 402b5736，**服务已切换，采集已于 11:59:26 验收**。本次发布第一方统计、搜索首屏与 sitemap、文末收藏；私有 Umami 和 Pi 正式增长任务可独立安排。对外内容和读者邀请按各自版本另审。[90 天计划](90-day-roadmap.md)

## D1 生产执行回执

2026-11-29，北京时间。放行范围为业务节点读者库、Gin、Reader API 和入口节点 H5／网关。持有人明确 DNS、Cloudflare、对外发布及邀请另审。未改动这些项目；Pi 与 Umami 也未随本批上线。

| 执行项 | 生产证据 |
| --- | --- |
| 维护窗口恢复点 | 新建读者库自定义格式备份，SHA-256 为 `5819645ea4a80f63da4c37e9231f2c1fbcbce0797478125693432f4129f4617a`，保存在业务节点受限备份目录。独立、无网络的临时 PG 完整还原成功，恢复库账本为 068。 |
| 迁移与授权 | 正式 player_reader 经候选迁移注册表升为 069（69 条）；两列默认值、事件表五个有效索引、行为与交易视图已核对。reader_app 获事件写入和清理所需授权，备份角色可读取新表。创建 NOLOGIN 分组角色 folio_growth_readonly，经 SET ROLE 实测可读视图。需要为具体运营人员分配只读身份时另办。 |
| 业务节点服务 | 先换 Gin（8ae64e3e4d03），内部 sitemap 接口通过、公网目录返回 25 部作品；再换 Reader API（4fb7e2dd9153），私网三部落点、sitemap 与访客账户状态均 200。两服务和 PG 最终健康。启用采集后再次确认 Gin 为 production。 |
| 入口节点切换 | 活跃容器 player-edge-static-402b5736，镜像 2b2ccb41ac74。新 site/config 位于 /var/lib/player-edge-prod/static-releases/402b5736，沿用生产 Mesh、证书、监听和 worker 身份。旧散列资源随新目录保留。新 nginx.conf / routes.conf 摘要前缀 ac94993b8e59 / 3bc1a13111a3。停用的旧容器及旧目录保留以供回退。 |
| 公开阅读 | 三条重点作品落点均有对应首屏、单一 canonical、可解析 JSON-LD 与已展开的 SSI 资源。公网 sitemap 当次 507 个 URL，五个原创缺页全部在列。/me 返回 noindex，缺失作品返回 404。图片就绪、iOS 发现接口、访客账户状态通过。390×844 Chrome 隔离会话三部均可从搜索结果进入、场景回到原段、文末加入／取消收藏、关页后从书架和「接着读」恢复。专用登录账号的两设备同步仍待 D7–14 验收。 |

**维护异常。** 首次临时迁移容器的 socket 挂载失败，尚未执行 DDL。改用候选二进制连接本机 socket 完成迁移。11:55:57，PG 记录一个服务进程收到 SIGTERM，随后自动恢复，约 0.1 秒后重新接受连接；首次新角色授权连接失败。恢复后只读核实主库可写、069 已提交、角色尚未创建，核对健康与公网读路径后单独事务补授权，再继续服务切换。没有重复迁移或回退数据。本次没有确认该信号的发送源。

**正式采集起算时间：2026-11-29 11:59:26（北京时间）。** 此时间取自生产库最终去重、分流断言通过后查询的时钟。新浏览器默认无同意、无上报；主动同意后可见阅读产生 reading_start、三个进度档、章节完成、收藏、场景查看和回跳。撤回后刷新、再次阅读超过 10 秒，观察到新增请求为 0。一次快速回跳测试未观察到 scene_return；等场景页面已上报 scene_view 后再回跳则能复现。分析该指标时须注明客户端加载时机可能造成漏计。

定向核库结果为同一 internal 有效阅读重放两次只存一条，另一个自动化会话存为 production/agent。两个验收会话在 growth_reader_activity 中均为 0 条。本次核库只筛选测试会话，未查询真实读者周指标。

**首个完整自然周**为北京时间 **2026-11-30 00:00（含）至 2026-12-07 00:00（不含）**。12 月 7 日零点后，数据负责人先核对整周采集连续性，再运行本单末尾的有界只读查询。真实 WER、渠道转化与留存现为待观察。若发生停采、分类错误或数据缺失，登记影响区间并按重新验收时点选完整周。

**本次版本的回滚入口。** 入口节点停止新容器并启动保留的 player-edge-static-20261125，即恢复旧静态目录与配置。业务节点 /var/backups/folio-d1-402b573 下保留 runtime.before-collection（关闭采集）、runtime.after-gin（旧 Reader API）和 runtime.before（旧 Gin 与旧 Reader API）；按本单回滚顺序恢复对应服务，保留已兼容的 069。当前没有触发服务回滚。

## 线上与候选差异

| 对象 | D1 实测（约 11:38） | 候选与判断 |
| --- | --- | --- |
| 入口节点网关 | 活跃静态容器 player-edge-static-20261125，镜像 ID 前缀 321904bf8476。Nginx 通过 Tunnel 监听回环 14480/14443，站点根为 /site。宿主挂载来自 /var/lib/player-edge-prod/static-20261125 下的 site 和 config。公网首页的 SHA-256 前缀 8b1909021ea5 与挂载文件相符。 | 同一发布目录应配套包含新 H5、folio-assets.html 和新网关配置。保留 /site、Tunnel、Mesh socket、图片缓存和 TLS 的实际挂载及身份。仓库通用 Docker 默认根为 /usr/share/nginx/html，直接替换镜像无法更新当前挂载站点。[渲染器](../../deploy/gateway/scripts/render.py) |
| 业务节点读服务 | Gin 镜像标签 6f9326d，ID 前缀 4ea53a345938；Reader API 标签 cc92719，ID 前缀 4b30914e96b8。两容器健康。Gin 连接 player_reader，使用 reader_app，verify-only 开启，FOLIO_ANALYTICS_ENV 未设置。 | 先让 Gin 提供内部 sitemap 和统计接口，再切 Reader API。两台主机均为 x86_64。[业务节点服务配置](../../deploy/origin/compose.yaml) |
| 正式读者库 | PG 主库只读查询确认 68 项迁移，最高 068.sql。reader_events、growth_reader_activity、growth_membership_purchases 均不存在。reader_sessions 属主为 postgres。public schema 所见该属主的默认表授权只列备份角色。 | 拟由迁移身份应用 069；另授 reader_app 写事件、按时间清理及必要列读权。确认新表可备份、汇总身份只读。当前真实 WER 及渠道阅读率未知。[迁移](../../database/migrations/069_growth.sql) · [实际写入与清理语句](../../apps/api/internal/repository/queries/reader/growth.queries) |
| 搜索与阅读 | 正式站与图片 readyz 均 200。robots 中 Baiduspider 为 Disallow: /。sitemap 有 502 个不同路径，缺 /character/mio 和 /story/ 下的 night-courier、last-ferry、lighthouse、unsent-letter。发现目录 25 个版本。章鱼哔终章、火影卡卡西页、星际牛仔第 5 集均返回与首页相同的通用 HTML；/me 未带 X-Robots-Tag。 | 正式库以 reader_app 身份只读执行候选 sitemap 查询返回 503 个内容条目（数量）；另有目录入口，切换时按当时发布视图比集合。隔离验证正文、canonical、回跳、私页响应头、文末收藏。引擎实际索引情况待站长报告。[搜索验收](search-strategy.md) · [阅读验收](first-readers-program.md) |
| 恢复点 | 业务节点读者备份 Job origin-reader-backup-29931575，快照 20261128T193500Z，11 月 29 日 03:41:28 完成，退出 0；恢复校验 verified=true，46,842,503 字节、118 表。 | 已有可恢复的当日备份。维护窗口内须另核最近写入、恢复点和恢复后补录范围；03:35 快照之后的订单、登录与作品发布仍在发生的可能性必须纳入恢复决策。[备份程序](../../deploy/pg-backup/backup.sh) |

## 候选版本及隔离验收

以远端 main 与本地 HEAD 相同的 6f9326d7607f00996036f4c230522f3fb6d93931 为底，在临时 Git index 中归集 52 个候选文件，得到源码树 **402b5736de0c92d9d29b882e0ff7600c6cd7c964**。该树含此前增长 Agent 代码，本次拟切流的单元只有 Gin、Reader API、H5 与网关。独立 iOS 工程改动留在原工作区。本机保留源码包于 `~/.local/share/folio/release-candidates/402b5736de0c92d9d29b882e0ff7600c6cd7c964/source.tar.gz`，SHA-256 为 `bc7811f2455bbee7fd2c665d9a4b82a491c03f483c07a319909ad2c23fb40370`。生产交付须比对此包或同一源码树。仅检出远端 main 会缺少候选改动。

- 根目录 npm run check 通过。专用 PostgreSQL 17 重跑 TestAnalyticsTraffic、TestAnalyticsIngestion、TestAnalyticsPurchases、TestWorldReadingPath、TestReaderConsentSessionAndParagraphs，五项均通过。另在空白隔离库先建 068，再用候选迁至 069，最后使用 068 注册表 verify-only 启动，三步 healthz 均通过。此次兼容测试覆盖迁移登记及启动，实际生产旧镜像仍须在切换后验证读路径。
- 启用浏览器的隔离网关 smoke 通过 TLS、重定向、代理、iOS、支付夹具、首屏、图片、390px 场景回跳和收藏同步。本地单次测试 TTFB 5 ms、FCP 52 ms，仅用于回归排错。业务节点及入口节点 Compose 已用占位配置离线通过 config --quiet。[网关冒烟入口](../../deploy/gateway/tests/smoke.sh)
- 已用这份冻结源码在本机构建三个 **linux/amd64** 镜像。Gin、Reader API、启用统计的静态网关本地镜像标签分别为 `folio-d1-gin:402b573`、`folio-d1-reader:402b573`、`folio-d1-site:402b573`，镜像 ID 前缀依次为 `8ae64e3e4d03`、`4fb7e2dd9153`、`2b2ccb41ac74`。静态候选 index.html 摘要前缀 f4fd4fb1499e，SSI 资源片段 acb68e941d13。镜像仅在本机，尚未推送。
- 模拟正式 /site 挂载，以 amd64 Reader API 和网关重跑 TLS、首屏、回跳、图片与书架检查；手机宽度浏览器验初始零上报、勾选后出现请求、撤回后刷新再导航无新增。该浏览器子测试拦截统计请求。另以实际 amd64 Reader API → Gin → 隔离 PG17 走通入库，Gin 以 verify-only 的受限 reader_app 身份运行，事件表只授 INSERT、DELETE 和 SELECT(event_name,event_time)。同一内部测试请求重放两次，表中一条 internal，真实读者视图零条。两项覆盖的环境均为本机，测试日志与冻结包保存在同一目录。
- 生产站长验权、边缘规则变更、正式统计事件、真实账号双设备同步和新版本线上性能均待生产放行后验收。第三方统计与渠道账号无需参加本地技术验收。

## 放行批次、验收和停止条件

以下步骤在负责人批准对应生产范围与时间后执行。逐步记下北京时间、操作者、镜像 ID、配置摘要、检查结果。任何一步失败，停在上一可用版本。

1. **冻结切换材料。** 运维在两端比对当前容器 ID、挂载和配置摘要，留存旧配置、完整静态目录及镜像。入口节点原 nginx.conf / routes.conf 摘要前缀为 49c1da05036a / bf069de294f5。用独立新目录准备 H5 与配置，保留仍可能被旧页面引用的散列资源。核对业务节点备份与还原回执、迁移账号和 reader_app 授权草案，在窗口记录正在写入的发布任务。若现场版本或路由拓扑已变，先重算差异。
2. **业务节点数据库与 Gin。** 仅对 player_reader 用拥有所需 DDL 权限的临时迁移进程运行正常迁移注册表，隔离收流、保持统计关闭，healthz 成功即停止该进程。检查 069 登记唯一、两列及默认值、事件表、约束、索引和两个视图。用 reader_app 验证既有会话/身份 SELECT，新增 reader_events 的 INSERT、DELETE、SELECT(event_time,event_name)，用专用只读身份验证汇总视图。核对实际建表属主对备份角色的授权。再替换 Gin，保持 verify-only，先不开生产采集；核对健康、公开发现、内部 sitemap 条目和旧 Reader API。锁等待超出维护窗口或主要读路径异常即停止。
3. **业务节点 Reader API。** 发布候选服务，沿用现有 Gin 地址和可信 Mesh 代理 IP。私网验证三部作品及场景、canonical、sitemap、匿名账户状态和 iOS 读接口；核对图片上游。原网关仍服务旧静态站。Reader API 出错时先恢复该服务，暂缓下一步。
4. **入口节点 H5 与网关。** 对新配置显式设 SITE_ROOT=/site，沿用现有回环监听、证书与 Mesh 上游。启用同意控件的构建使用 VITE_FOLIO_ANALYTICS=1。以同一构建验证 SSI 引入的散列 JS/CSS 均可读，执行 nginx -t 后配套切换挂载目录和配置。经两个公网域名验证就绪；免 JS 抽查三部落点的标题、正文或角色介绍、唯一 canonical、章节锚点和 JSON-LD；核五个缺页已进入 sitemap、/me 为 noindex、不存在的作品为 404。用手机复查匿名阅读→场景回跳→文末收藏→关页续读；专用账号复查跨设备同步。从同一网络比较切换前后错误率、响应时间、正文可见和图片失败。出现成片 5xx、空首屏、散列资源缺失、账户或阅读路径回归即回滚该批次。
5. **正式采集验收。** 隐私与角色权限获批后在业务节点 Gin 配置 FOLIO_ANALYTICS_ENV=production 并重启。QA 在新浏览器先设 `localStorage['folio.analytics.internal']='1'`，验未同意不发、同意后正文可见累计至少 10 秒触发 reading_start、段落进度、收藏、撤回后停发；同一事件重放只入一条。检查网关同源、请求体白名单、无私密字段。对照 production/internal 的入库记录与真实读者视图排除结果，自动化流量另验 agent 分类。接口 204 也可能表示关闭或重复，必须核库。登记验收完成时点、负责人、开关及数据版本，才启动完整周计时。[统计验收口径](analytics-foundation.md)
6. **边缘和站长独立放行。** 持有人批准后再调整百度搜索抓取策略；重取公网 robots，核查其他爬虫策略和缓存，使用站长诊断复查三条落点。提交 sitemap，留各平台验权、读取、抓取、索引状态和日期。上一步已通过的统计可独立计时；站长报表空缺标待观察。

## 回滚

| 触发点 | 执行顺序 | 恢复证据 |
| --- | --- | --- |
| 采集越界、分类错误或入库异常 | 首先停采，Gin 将环境改为 disabled 后重启；如需连定时清理也停止，将变量置空。需要撤下同意控件时切回旧 H5／网关配套版本。登记异常窗口。 | 读取仍可用、无新增验收事件；受影响的自然周作废并在重新验收后选完整周。清理任务在非空 disabled 下仍会运行。 |
| 新首屏、静态文件、账户或代理故障 | 入口节点先恢复原来 /site 和 config 挂载、旧镜像及启动参数，nginx -t 后重载；业务节点再依次恢复旧 Reader API、旧 Gin。保留兼容的 069，恢复旧服务权限与采集开关。 | 两个 readyz、三条深链、手机回跳、访客书架、账户状态和 iOS 读 API 通过；对照旧版本摘要和错误率。 |
| 迁移失败或数据受损 | 迁移失败先查事务回滚和版本账本。已成功的 069 不做在线降级删表。确需恢复数据时先止写、保留现场，在独立库从核准备份恢复并对账备份后的读者、订单和内容变更；负责人批准恢复点后再切写端。 | 对比表计数、账本和发布指针，验证备份/恢复回执后放开写入。 |
| 百度或其他抓取规则意外改变 | 持有人恢复切换前的边缘策略和对应缓存配置。 | 公网 robots 摘要、实际抓取诊断及其他既定策略均已复核。 |

## D1–D14 排期与基线

| 日期（北京时间） | 主责及当前动作 | 交付凭证 |
| --- | --- | --- |
| 11/29 · D1 | 运维、数据完成只读差异和隔离验收；负责人审本单 | 冻结源码、线上恢复点、放行或暂缓决定 |
| 11/30–12/02 · D2–4 | 获批后运维分批上线；QA 与数据负责人执行采集验收 | 镜像与配置、成功／回滚记录、采集验收时间；延迟则移动数据窗口 |
| 12/01–12/07 · D3–9 | 持有人办理站长与边缘事项；搜索编辑逐引擎核对落点 | 验权、XML 差集、抓取回执、未解决项 |
| 12/05–12/12 · D7–14 | 产品与 QA 复核三部手机路径和专用账户；数据负责人核窗口是否成熟 | 走查报告、基线卡；尚未成熟则只记首个可出数时间 |

**基线触发条件。** 以验收通过后首个完整的北京时间周一 00:00 至次周一 00:00 为半开窗口。若 11/29 通过，最早窗口为 **11/30–12/07**，12/07 00:00 后可出数；若 11/30 白天至 12/06 才通过，则窗口为 **12/07–12/14**，D14 时仍未成熟。只有整周持续有效且完成分流核验后才查真实基线。北极星为窗口内至少有一个 reading_start 的去重 reader_key，同时记录同意覆盖限制、采集版本、起止时间和可归因渠道。未验收、缺报或未结束写“待观察”；确认完整且查询得到零才记零，零分母不报比率。

只读汇总示例，start_at、end_at 绑定到已确认窗口并带 +08:00；在成熟窗口结束后执行。

```sql
SELECT count(DISTINCT reader_key) AS weekly_engaged_readers
FROM growth_reader_activity
WHERE event_name = 'reading_start'
  AND event_time >= :'start_at'::timestamptz
  AND event_time <  :'end_at'::timestamptz;
```

## 需要负责人配置或审核

| 项目 | 你需要决定或授权的动作 |
| --- | --- |
| 生产发布与隐私 | 确认候选树、业务节点和入口节点维护窗口、生产操作者、回滚负责人；审核同意/撤回、保留期限与删除受理方式。技术发布、采集启用、边缘规则可分批批准。 |
| 站长账号 | 持有人添加正式 HTTPS 站点，确认百度搜索资源平台、Google Search Console、Bing Webmaster Tools 的所有权和只读授权。留平台回执。 |
| DNS | 在 folio.example 权威 DNS 按 GSC 给定值配置并保留验证 TXT；Bing 可导入 GSC 或走自身验证，百度按账号实际提供方式验权。现有站点、图片域名及 Tunnel 指向继续沿用。 |
| Cloudflare 边缘规则 | 审核并导出现有托管 robots、AI 抓取和 WAF 策略，明确允许百度搜索抓取的范围及回滚人；按平台验证来源，避免仅凭自报 UA 放宽 WAF。 |
| 数据库和运维凭据 | 由现有保管人提供迁移身份、读者 API 最小授权、只读汇总身份、备份恢复及专用跨设备测试账号；配置在受保护主机。无需将密码、DNS 验证串或令牌贴入聊天。 |
| 后续可选配置 | 私有 Umami 的域名、认证、库和密钥按需另批。正式增长 Agent 的审核令牌及渠道账号在首次 live 运行前配置。任何外发稿件和邀请批次仍逐次由你审核。 |
