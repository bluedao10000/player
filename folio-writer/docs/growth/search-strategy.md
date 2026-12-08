# 搜索基础与需求研究

> 此文档保留纯 H5 改造前的记录。已移除组件的路径用于定位改造前的提交，当前运行方式见技术架构和运维手册。

**先让搜索引擎取得与读者对应的已发布内容，再用站长报告验证发现、抓取和索引。** 本轮覆盖公开目录、作品、角色、章节、场景及原创故事。代码基于 2026-11-29 远端 main 的 `6f9326d7` 和已验收的本地 Phase 1；下面分别记录正式站现状与待发布版本。

## 正式站复核

采样于 2026-11-29 11:02–11:03（北京时间），使用普通客户端 GET 并解压正文。内容在采样期间继续发布。

| 对象 | 公网证据 | 判断 |
| --- | --- | --- |
| robots.txt | 11:02:46 返回 Cloudflare Managed Content 段，Baiduspider 专属组为 Disallow: /，文件末尾另有通用 Allow 与 sitemap。SHA-256 前缀 a9e0f1520045 | 百度搜索抓取受限；即使改源站通用组，仍需核对边缘叠加规则。实际索引状态未知。[公网文件](https://www.folio.example/robots.txt) |
| sitemap 与发现目录 | 11:02:48 的 XML 有 454 个不同地址；11:02:50 的公开目录有 25 部作品。差集含 /character/mio、/story/ 下 night-courier、last-ferry、lighthouse、unsent-letter，以及《学生会也有洞！》第 8 集。11:03:43 的 XML 增至 462 项，第 8 集已出现；上述五个原创地址仍缺。两次 XML 摘要前缀分别为 75c3fd5fefc5、b6710f02c023 | 分开处理固定路径过滤问题及跨时点差异。已核实灯塔、未寄出的信和阿澪的公开详情 API 返回 200。[sitemap](https://www.folio.example/sitemap.xml) · [公开目录](https://www.folio.example/api/v1/knowledge/discovery) |
| 初始 HTML | 11:02:51 获取首页和《星际牛仔》第 1 集，解压正文 SHA-256 前缀均为 8b1909021ea5。原始文档为通用标题、空 app 容器 | JavaScript 客户端可以读，单取初始 HTML 无法识别该章。搜索排名、展现、点击及流量损失均未知。[首页](https://www.folio.example/) · [章节](https://www.folio.example/work/cowboy-bebop-tv/chapter/asteroid-blues) |

## 已实现的改动与验收

- **sitemap。** Gin 在一条 PostgreSQL 查询内枚举当前发布视图中的作品、角色、章节、扩展分集和场景，按 href 去重。Reader API 加入四个目录入口、校验公开路径并生成 XML，免去按首页作品逐一拉取世界详情。章节存在当前版本之后已发布的编辑指针时，使用该次 published_at 输出 lastmod。未取得可靠页面级修订时间的记录省略该标签；构建和请求日期不用作内容日期。[查询](../../apps/api/internal/repository/queries/catalog/worlds.queries) · [XML 输出](../../apps/web/src/features/seo/sitemap.server.ts) · [Google sitemap 规范](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)
- **首屏内容。** 现有 Nginx 将公开落地页交给 Reader API，使用同一 Gin 读模型返回标题、摘要、canonical、可点击内链。章节含已发布正文及段落 ID，场景含回到原段的链接，内容详情复用 H5 的 JSON-LD 和 Open Graph。原创章节及阿澪专页在渲染后继续使用同一 canonical。网关通过 SSI 插入本次静态构建的带散列资源，现有 React 应用接管阅读、书架与登录。普通读者与爬虫共用响应。这里提供的是可读首屏，交互仍由浏览器执行。[落地页](../../apps/web/src/features/seo/landing.server.ts) · 网关（原路径 `deploy/gateway/nginx/routes.conf`）
- **索引边界。** 内容别名 308 到已发布主地址，保留查询参数。不存在的内容返回 404；内容服务异常返回 503、no-store 和 Retry-After。个人页、登录、书架、知识库查询与互动页沿用现有 noindex 意图，网关直接输出 X-Robots-Tag。目录筛选 canonical 指向稳定目录，站点地图仅列主地址。独立剧情插画优先用已有图注，缺图注时用页面标题；带可读同名文字的装饰缩略图保留空 alt。[页面组件](../../apps/web/src/features/worlds/pages.tsx) · 网关响应头（原路径 `deploy/gateway/nginx/nginx.conf`）
- **运行证据。** 隔离 PG 从原创作品导入开始验证 4 篇故事、阿澪和场景地址唯一；真实 TLS Nginx、Reader API 和测试数据服务验证 HTML 正文、canonical、JSON-LD、别名、404、私有 noindex、带和不带 lastmod 的 XML。390px/2x Chrome 检查客户端接管后只有一个 canonical 和一份 JSON-LD，场景能返回同一段。隔离回环单次章节 TTFB 5 ms、FCP 40 ms，桌面与手机图片宽度测试通过。生产真实网络分位数未知。另用本地新 Reader API 对正式只读数据抽查 10 个页面，四个目录、两条原创路径及第三方四种详情均返回可读标题。[数据库测试](../../apps/api/internal/handler/knowledge/world_test.go) · HTTP 测试（原路径 `deploy/gateway/tests/probe.py`） · 手机测试（原路径 `deploy/gateway/tests/browser.cjs`）

本轮未发布生产版本。审核后先发布 Gin 的内部 sitemap-entries 读接口，再升级 Reader API，最后一起发布 H5 构建与网关配置。混用新网关和旧 H5 会缺少资源片段。回滚时先恢复旧网关及其静态产物。正式首屏多一次服务端内容读取，H5 接管仍会调用 loader；发布后在大陆真机比较冷访问 TTFB、正文可见时间、LCP、CLS、API 延迟与 5xx。运行 npm run check、隔离 TestWorldReadingPath 和带浏览器的 deploy/gateway/tests/smoke.sh 可重复本轮验收。

## 需要站点持有人办理

| 项目 | 操作 | 完成凭证 |
| --- | --- | --- |
| Cloudflare 边缘规则 | 在 folio.example 区域检查生成 robots 的 Bot Preference Sync、AI Crawl Control 和自定义 WAF。允许百度的搜索抓取，保留其余既定训练/代理政策；如托管规则不能逐项覆盖，先保存现行策略，再用可维护的等效规则替代。避免按任意自报 UA 放行防火墙 | 从公网重取 robots，核对 Baiduspider 匹配的全部规则；用平台抓取诊断确认能到达三个试点深链。记录变更前后正文与时间。[Cloudflare 说明](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/) |
| 百度搜索资源平台 | 站点持有人添加正式 HTTPS 站点，按账户界面执行可用验权方式，授运营只读权限。验权后检查抓取诊断和实际可用的链接提交入口 | 已验证站点、抓取时间、状态、示例 URL；没有数据时记录待观察。[平台入口](https://zy.baidu.com/) |
| Google Search Console / DNS | 对 folio.example 添加 Domain property，在权威 DNS 设置账户生成的验证记录并保留。提交正式 sitemap，检查章节、原创故事和角色样本 | 属性验证结果、sitemap 读取时间、URL 检查状态及 Google 选择的 canonical。[所有权验证](https://support.google.com/webmasters/answer/9008080) |
| Bing Webmaster Tools | 登录后导入已验证 GSC 资源，或按 Bing 提供的 DNS/文件方式单独验证。提交同一 sitemap | 已验证资源、sitemap 状态与 URL Inspection 结果。[Bing 官方流程](https://blogs.bing.com/webmaster/2025/6/Start-Using-Bing-Webmaster-Tools-to-Improve-Your-Site-Visibility/) |

搜索侧无需向 H5 放入管理凭据，也无需新域名。提交成功、已抓取、已索引、获得展示和点击分别记录；尚未取得任何引擎后台的真实读数。

## 搜索需求从哪里来

每个研究条目记录日期、平台、准确查询词、命中的具体 URL、版本/集号、该页实际回答的问题和证据类型。平台可用后按查询词和落地页导出同一窗口的展示、点击与 CTR，分别保留各引擎口径；站点展示量也不能直接推算全网月搜索量。另查百度公开结果、小红书公开笔记、知乎问题、B 站投稿与公开评论，记下具体语境，跨平台搬运只计一个来源。本轮直接请求百度结果页只得到跳转 HTML；知乎、小红书未取得可核验的相关问题或笔记，不填排名和搜索量。已核实的公开讨论、出处与竞争页面见[入选清单](priority-works.md)。

| 意图 | 对应入口与研究问题 |
| --- | --- |
| 作品介绍、世界观专题 | 哪个版本、谁适合读、设定如何影响这一集？先看作品总览及已有设定 |
| 角色资料、人物关系 | 谁在何集登场、两人的关系何时改变？以角色页连至明确出场章节 |
| 章节剧情、剧情解析 | 哪一集发生、为何发生？区分事件叙述与编辑解释，分别核实来源 |
| 场景探索、作品时间线 | 读者记得哪一幕、实际顺序与播出顺序有何差别？用场景和段落锚点核对 |

更新顺序为补证据、复核发布内容、按[评分规则](content-strategy.md)选题、人工审核。上线后先记录站长基线，再观察合规采集范围内的自然搜索会话、有效阅读及场景回跳。没有基线时不设增幅，不以新页面数量代替结果。

## D3–9 验权与抓取放行准备（11 月 29 日提前只读复核）

**全站百度抓取与 robots 自管迁移复核（11 月 29 日 12:53，北京时间）。** 本次范围更新为仅在 `www.folio.example` 上允许 Baiduspider 抓取 sitemap 与全部公开网页，替代前述四条试点规则。Cloudflare DNS 显示 14 条记录，其中八个代理主机实测均返回 HTTP 200 和托管 robots：`folio.example`、`www.folio.example`、`a.folio.example`、`animeapi.folio.example`、`animeimg.folio.example`、`img.folio.example`、`player-origin.folio.example` 和 `player-preview.folio.example`。逐主机快照、草案和 SHA-256 清单留在本机 `~/.local/share/folio/release-candidates/robots-migration-20261129-125309/`。七台非正式站草案与当前公网字节完全相同。正式站草案仅将唯一 Baiduspider 组的 `Disallow: /` 改为 `Allow: /`，保留 sitemap、其他爬虫指令和内容信号。

**切换条件未满足。** 此区域的 Training 为 `Disallow`，Bot Preference Sync 已启用。Cloudflare 文档说明两者配合也会对训练爬虫执行边缘拦截，并排除搜索和训练混用的爬虫。自管文本可维持声明，无法替代边缘执行。需先在测试区域验证等效拦截方案，包含专用训练爬虫与混用爬虫的行为，然后验证八个主机均能独立提供对应文件。本轮未切换、未消耗百度诊断或提交配额。[Cloudflare 爬虫政策](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/)

**迁移验收与回滚。** 等效测试通过后先预置八份自管文件，再切换同步并比对公网响应与草案清单，同时核对边缘拦截。随后在百度检查 robots 和三条代表页正文。普通收录有 sitemap 配额时优先提交正式站 sitemap，否则按实际手动配额提交从三条代表页开始的规范 URL，逐批记录接受条数、余额和回执。切换异常时先恢复源站或 Worker 上预置前的路由和响应，再恢复 `Training=Disallow` 与 Bot Preference Sync 原设置；复核八个公网摘要、边缘防护和百度侧 robots。已提交链接单独记录，恢复 robots 不撤回历史提交。

**百度首轮抓取试点复核。** 正式站仍在百度「站点管理」中，普通收录的手动入口可用，界面显示每次最多 20 条，未显示当日剩余额度。本轮没有消耗诊断或提交配额。Cloudflare 域名的 Bot Preference Sync 已启用，Training 为 `Disallow`，单爬虫 Baidu 拦截开关关闭。公网 robots 中的 `Baiduspider` 全站禁止来自托管段。当前面板没有路径级 robots 编辑项，源站追加规则会排在托管禁令之后。按百度公开文档的顺序匹配说明，不依赖相互冲突的重复爬虫组。未变更生产规则，逐条诊断与提交待精确规则生效。[Cloudflare 托管规则](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/) · [百度匹配说明](https://www.baidu.com/search/robots_english.html)

**精确规则草案。** 仅在 `www.folio.example/robots.txt` 的唯一 `Baiduspider` 组中，将下列四条规则置于 `Disallow: /` 之前。若需从 Cloudflare 区域托管切换为自管，先另审迁移范围，盘点区内相关主机并证明非百度策略等效。上线前保存原始公网 robots 和托管设置。上线后先检查四条路径与相邻未放行路径，再在百度 robots 工具核对生效内容，逐条执行抓取诊断。只有返回对应阅读正文的页面才进入手动提交，并记录实际回执。

```text
User-agent: Baiduspider
Allow: /sitemap.xml$
Allow: /work/takopi-ona-2025/chapter/to-all-of-you$
Allow: /work/naruto-tv-2002/character/kakashi$
Allow: /work/cowboy-bebop-tv/chapter/ballad-of-fallen-angels$
Disallow: /
```

如果上线后范围扩大、非百度策略有差异或诊断异常，恢复变更前的托管设置及源站文件，复核公网 robots SHA-256 为 `a9e0f1520045df5da90be50c866dce90b9aa0537a18a61ef528066e808458d93`，再在百度 robots 工具核对全站禁抓已恢复。提交回执与后续索引状态单独追踪，恢复 robots 不撤回历史提交。

**百度验证文件撤回（11 月 29 日 12:46，北京时间）。** 按持有人要求撤下文件、构建复制步骤和 Nginx 精确路由。H5 构建通过且产物不含该文件，入口节点 `nginx -t` 通过后重载，公网验证地址返回 404。原文件与验证时配置保存在原发布备份目录（`withdrawn.html`、`routes.after`），需要恢复时须重新检查后台验证状态。百度定期复查，删除验证文件可能使验权失效。公网 robots 摘要与撤回前一致，Baiduspider 仍禁止抓取，sitemap 仍列出 507 个 URL 和三条试点落点。抓取放行与提交待另审。[百度网站验证手册](https://ziyuan.baidu.com/college/courseinfo?id=267&page=1)

**百度验权回执（11 月 29 日，北京时间）。** `https://www.folio.example/` 已通过百度文件验证，并在当前账号的站点管理中核对到正式站。H5 构建只额外复制百度下发的验证文件，入口节点 Nginx 为该文件设置精确路由。12:42 重载前 `nginx -t` 通过，公网 GET 返回 200 且正文与原文件逐字节一致。百度首次报告无法连接，重试后显示验证成功。后续发布需保留验证文件和路由。发布前路由备份位于入口节点 `/var/lib/player-edge-prod/baidu-verification.Tn8aBJuU/routes.before`。若需回滚，恢复该路由备份，将验证文件移出站点根目录，执行 `nginx -t` 后重载，再复测 `/readyz`、sitemap 和公开落点。撤回验证文件可能导致百度复查失效。公网 robots 在发布前后逐字节一致。[百度站点管理](https://ziyuan.baidu.com/site/index)

按 D1 为 11 月 29 日计，D3–9 对应 12 月 1–7 日。三平台的账户内所有权状态均为**待持有人核实**。本次仅获取公开证据；尚无所选资源的已登录后台回执、Cloudflare 规则 ID、优先级或安全事件导出。

| 平台 | 当次证据 | 持有人下一步与待审批记录 |
| --- | --- | --- |
| GSC | 公共 DNS 解析器查询 folio.example 根 TXT 成功、无返回记录；首页原始 HTML 未发现 Google 验证标签。其他验证方式及 URL 前缀资源仍可能存在。 | 用已有 Google 账号查看 folio.example 域名资源及 www 的 HTTPS 前缀资源，记录资源名、当前角色和所有权状态。已有所有者优先授只读权限。若域名资源确需 DNS 验证，提交一条待批 TXT，主机 @，值逐字取该账号生成的 google-site-verification 值，TTL 自动。成功后保留记录。[官方验权说明](https://support.google.com/webmasters/answer/9008080) |
| Bing | 首页未发现 msvalidate.01；/BingSiteAuth.xml 返回 404。GSC 导入或 DNS 验证的状态未知。 | 先查 Bing 站点列表、权限及最近 sitemap 状态。若缺站点，优先提请从已验证 GSC 导入；若选独立 DNS 验证，将 Bing 当次给出的 CNAME 主机、目标和 TTL 单列送审。[官方操作说明](https://blogs.bing.com/webmaster/2025/6/Start-Using-Bing-Webmaster-Tools-to-Improve-Your-Site-Visibility/) |
| 百度 | 首页未发现 baidu-site-verification。公开门户显示登录入口；现有站点所有者、验证方式和后台抓取结果未知。 | 登录搜索资源平台查看 https://www.folio.example 的站点归属。确需新验证时，按后台实际可选方式提供验证文件及路径，或 DNS 类型、主机、目标和 TTL，取得批准再部署。[百度搜索资源平台](https://zy.baidu.com/) |

**Cloudflare 当前效果。** 公开 NS 由 DNS 服务商托管。公网 robots 摘要为 a9e0f1520045df5da90be50c866dce90b9aa0537a18a61ef528066e808458d93。Cloudflare Managed Content 中 Baiduspider 专属组禁止全站，末尾源站通用组允许抓取并声明 sitemap。托管 robots 表达爬取偏好；是否还有 WAF 拦截或挑战须由持有人查看 Bot Preference Sync、AI Crawl Control、WAF 和安全事件。当前 sitemap 有 507 个不同 URL，三部试点落点均在列。[公网 robots](https://www.folio.example/robots.txt) · [公网 sitemap](https://www.folio.example/sitemap.xml) · [Cloudflare 托管规则说明](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/)

**百度放行范围（待批）。** 首轮仅验证 www.folio.example 的 sitemap 和三条公开路径：章鱼哔终章 /work/takopi-ona-2025/chapter/to-all-of-you、火影 /work/naruto-tv-2002/character/kakashi、星际牛仔 /work/cowboy-bebop-tv/chapter/ballad-of-fallen-angels。拟在百度专属组保留默认禁止，增加上述精确路径允许项。持有人先确认托管配置能表达该粒度；若只能全站切换或连带影响训练类爬虫，另提等效规则差异供审。若真实百度抓取诊断命中独立 WAF 规则，留时间、请求标识及命中规则，再讨论经验证的爬虫身份、指定主机及路径的 GET/HEAD 例外。无需改变网站 A/AAAA、Tunnel 或登录/API 路由。

**验收与回滚。** 修改前保存各记录的类型、名称、值、TTL，以及边缘策略导出、规则顺序和公网 robots。批准后分别验证 DNS 解析和平台所有权；再用平台抓取诊断检查三个 URL 的状态、正文及 canonical，记录 sitemap 读取、索引和展示日期。若影响其他爬虫、私有路径或公开阅读，撤回新增例外，恢复原策略与顺序，重取 robots 并对比摘要、复测三页。错误 DNS 记录只撤销本批新增项，曾修改的记录恢复旧值与 TTL；撤销已生效的所有权证明前先核对对现有所有者的影响。本轮未提交 sitemap 或执行配置变更。

**12 月 7 日基线。** 北京时间 12/07 00:00 后，数据负责人核对 11/30 00:00 至 12/07 00:00 半开窗口的采集开关、版本／重启、代理错误、入库与分流，核查异常空档；日志及服务健康用于辨别断流。连续性确认后按只读视图统计有效阅读去重读者。证据不足注明缺口，待重新验收后取完整周。对外发布与邀请另审。[D1 起算回执及查询](d1-release-readiness.md)
