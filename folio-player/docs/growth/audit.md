# Folio 首批读者计划 · Phase 0 增长审计

2026-11-29，北京时间。中国大陆自然搜索的首要障碍是正式站 robots.txt 对 Baiduspider 的整站限制。公开站已能承接匿名读者完成阅读、场景探索和收藏，但目前没有可核验的每周有效读者数，也无法判断漏斗在哪一步流失。建议先建立可信的阅读基线，并由站点负责人单独确认百度抓取策略。

## 审计范围与证据等级

已验证事实分为公网响应、浏览器实测和源码检查。采样使用公开 GET、无账户 Chrome、390 × 844 CSS 像素视口；浏览器拦截写请求，访客操作留在临时本机存储。源码基准为远端 main 与本地 HEAD 一致的 `5959e3986b87242641cbe030fd875674e6dd80f3`。未访问生产数据库、运营或站长后台，未验证线上二进制对应的提交。下文单列推测和待验证假设。

## 已验证事实

### 公开内容有多少

以正式读者能访问的内容地址为单位，同一类按完整 href 去重，角色按作品版本计。首页精选、知识库基础档案、制作队列与读者发布目录有不同口径。以下是公开读模型快照；接口按次读取，发布期间没有跨请求的一致事务。[发现目录](https://www.folio.example/api/v1/knowledge/discovery) · [首页作品入口](https://www.folio.example/api/v1/knowledge/worlds) · [公开 sitemap](https://www.folio.example/sitemap.xml)

| 内容 | 10:42 快照 | 核对依据 |
| --- | ---: | --- |
| 作品世界 | 25 | discovery 的作品；25 个作品总览中 1 部 original、24 部 external |
| 角色详情地址 | 70 | 目录中 70 个不同 href；69 个作品内角色地址进入 sitemap，另有原创专页 /character/mio |
| 章节及原创故事 | 92 | discovery 章节 href 去重；其中 88 个作品章节与 sitemap 的 chapter 地址集合相同，4 个原创故事走 /story/ |
| 场景详情地址 | 90 | 第二次 sitemap 中去重的 scene 地址；全站总览在较早一轮逐部读取时有 87 个，不以 discovery 的单个精选场景推算总数 |

10:40:45 的 sitemap 有 264 项；10:42:07 的有 276 项，后者含 4 个目录入口、25 个作品、69 个角色、88 个章节和 90 个场景。10:42:08 的 discovery 与后者交叉核对，4 个原创故事为 night-courier、last-ferry、unsent-letter、lighthouse。首轮逐作品检查与较早 sitemap 相差 9 个地址，复查时其中 3 组第三方章节和场景已出现。两次响应差异的原因未核实。不要将短时差额登记成永久漏页。第二次 sitemap 解压正文 SHA-256 为 `572fbf08de4b4ec5bf3887767e52f62d435162667f136baa393e6695ba0f4708`。

**内容完整度。** 首轮逐部读取作品总览，24/25 有非空 reader_intro 和 completed_scope。对首轮目录与总览合并得到的 85 个第三方章节逐个读取详情，85/85 按页面选择正文的逻辑能取得非空文本，都有关联场景和 accepted_art，64/85 有 next_chapter。每一部作品的末章也进入分母，不能将其余 21 篇直接算成断链。4 个原创故事的入口返回 HTML，使用独立的前端故事目录。《星际牛仔》当时有 10 个章节入口，《火影忍者》有 5 个；这些数量表示站内导读范围。[正文选择逻辑](../../apps/web/src/features/reader/chapter-reading.ts) · [原创目录](../../apps/web/src/features/post/catalog.ts) · [星际牛仔总览](https://www.folio.example/api/v1/knowledge/worlds/cowboy-bebop-tv)

**来源和权利。** 85 篇第三方章节均有 research 及执行身份，公开详情中只有 2 篇具有非空顶层 attribution。阅读组件仅在没有 research 时渲染该处 Sources；research 段落另有 cites 字段。accepted_art 表示制作流程已选图。这些字段不能证明每段分析的事实准确性、图片授权或渠道再发布权。现有 original/external 和 original/editorial_guide 区分作品归属和阅读类型。外发前仍需逐篇标明原创、第三方事实或独立分析，并由人工核对来源 URL、证据、作者或生成方式、审核记录及图片授权范围。[共享契约](../../packages/shared/knowledge.ts) · [章节展示](../../apps/web/src/features/worlds/pages.tsx)

### 搜索落地和移动性能

| 检查项 | 公网观测 | 增长影响 |
| --- | --- | --- |
| robots | 200；通用组允许抓取并给出 sitemap；Cloudflare Managed Content 内单列 Baiduspider，规则为 Disallow: /。仓库的 Reader API 仅输出通用组及 sitemap | 大陆首选渠道存在直接抓取障碍。变更需同时核查边缘配置和源站 |
| 首次 HTML | 首页、星际牛仔章节和登录页的解压 HTML 字节相同，通用标题、空 app 容器；未含正文、内容链接、canonical 或 JSON-LD | 搜索及分享预览依赖客户端执行；站长后台实际索引情况未知 |
| 渲染后 | 作品、芙兰达角色、《Asteroid Blues》章节和红邮筒场景样本均有对应 canonical 与 JSON-LD；作品目录有标题、摘要、canonical，无 JSON-LD。原创夜班邮差别名落地样本无 canonical | 已有元数据生成逻辑可复用；需分别验收普通 HTML 和执行 JS 后的 DOM |
| 索引边界 | 无效作品路径返回 HTML 200，对应 Gin 详情 404；登录及书架 DOM 有 noindex，登录原始响应未见 X-Robots-Tag | 存在软 404 风险；非公开页面的索引指令依赖呈现层 |
| sitemap 与更新时间 | XML 200，无 lastmod；生成器从 homeWorlds 遍历作品，仅接受 /work/ 路径，随后添加 4 个目录地址 | 4 个 /story/ 与 /character/mio 持续缺失；若发布范围超出首页集合，需重新验证枚举来源。更新时间应取实际发布修订 |
| 内链与图片 | 渲染后能沿目录、章节、场景和段落链接导航；作品目录样本 27/27 个 img 的 alt 为空，角色页为 4/5 | 逐图区分装饰图、已由同一链接文字说明的封面、需单独描述的剧情图 |

[线上 robots](https://www.folio.example/robots.txt) · [Reader API](../../apps/web/src/reader-api.ts) · [网关回退](../../deploy/gateway/nginx/routes.conf) · [sitemap 实现](../../apps/web/src/features/seo/sitemap.server.ts) · [内容页 head](../../apps/web/src/features/seo/world.ts)

**加载性能。** 在同一桌面 Chrome 临时会话中顺序直达各页，模拟手机视口，无网络限速，一页一次。导航开始至首字节 / 首次内容绘制（秒）分别为：首页 0.53 / 3.44，作品目录 0.44 / 1.99，潮汐邮局总览 4.38 / 7.62，红邮筒场景 0.49 / 1.52，芙兰达角色页 0.43 / 1.56。上述页面文档宽度均为 390px。FCP 可能早于正文出现；样本混合了首次资源加载和复用，尚无大陆真机分位数、LCP、INP、CLS 或线上读者性能基线。

### 读者能完成哪些动作

| 路径 | 验证层级与结果 |
| --- | --- |
| 发现 → 作品 → 阅读 | 手机宽度的首页与 /works 渲染出作品及可读数。匿名直达第三方章节能看到正文标题和加入书架按钮。角色详情和原创故事也有独立入口。搜索引擎结果页到站转化尚无来源数据 |
| 阅读 → 场景 → 回到原段 | 实际从《Asteroid Blues》点进酒吧场景，再点回章节；浏览器回到 #passage-bar-visit，目标元素存在。章节结尾按 next_chapter 与 research 决定是否展示“下一集” |
| 收藏 → 书架 | 临时匿名会话点击“加入书架”，按钮变为“已加入书架”，访问 /shelf 可见该章。跨作品目录可复用现有书架 |
| 登录 → 跨设备续读 | 正式登录页可见邮箱验证码入口。源码中访客收藏和阅读位置写 localStorage，登录态由同源 reader-auth 读写；数据库有 reader_bookmarks、reader_positions 和 reader_sessions。本轮没有发送验证码、登录或进行双设备写入，因此端到端同步待验 |
| 回访 | 书架、最近章节、百分比及段落锚点提供续读入口；没有观察到能将一次有效阅读与次日或次周回访相连的分析记录 |

[实测章节](https://www.folio.example/work/cowboy-bebop-tv/chapter/asteroid-blues) · [酒吧场景](https://www.folio.example/work/cowboy-bebop-tv/scene/bar-visit) · [账户与收藏](../../apps/web/src/features/reader/account.ts) · [进度保存与恢复](../../apps/web/src/features/post/progress.tsx)

### 数据、日志与运营能力

| 可复用能力 | 已验证的边界 | 首轮数据缺口 |
| --- | --- | --- |
| 网关、Gin、边缘统计 | 网关日志格式含客户端地址、路径、响应状态、耗时和缓存状态。Gin 记录路由模板、状态、耗时。浏览器请求过 static.cloudflareinsights.com，实际后台开关、数据保留、可查询权限未知 | 缺少经核验的渠道、会话、有效阅读、内部与爬虫分流。HTTP 请求含资源、重试及自动化，本轮探测本身也会产生请求 |
| H5 与 PostgreSQL | 在 apps/web、共享包、部署和迁移中检索 Umami、百度统计脚本、GA、PostHog、sendBeacon 及典型事件名，未定位到读者分析采集链。已有收藏、当前位置、会话、会员订单、商店交易和模型消耗等业务记录 | 当前状态不能还原匿名读者的事件序列。注册、支付、续费和成本应分别核对权威服务端事实；未查询真实账户或金额 |
| AI Operations Center | 有鉴权的 /api/v1/briefing、/stats/overview、/trends、/runs、/runs/:id/events、/evidence、/decisions、/plans/:id 等路由 | 已有运行、证据、决策及运营统计入口；未发现现成的读者漏斗或按周去重的有效读者查询。未持凭据实测运营后台 |
| Pi Durable 与制作流程 | 可沿任务执行记录、证据和调用回执核对制作。PostgreSQL 保存业务事实，Pi 使用自身执行存储 | 可复用任务身份、执行轨迹和人工决策入口；运行次数、章节数、模型成本都不足以证明获客或留存 |

[网关日志](../../deploy/gateway/nginx/nginx.conf) · [Gin 请求日志](../../apps/api/internal/router/api.go) · [业务表](../../database/migrations/init.sql) · [运营路由](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/api/internal/handler/workbench/api.go) · [Agent 执行入口](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/executions.ts) · [模型用量](../模型用量与计费.md)

## 推测

1. 百度抓取限制与大陆自然搜索目标冲突，但无法由 robots 推导已收录 URL 数或流量损失。Google、Bing 的呈现和索引结果同样未知。
2. 作品内容与章节内链靠 JS 和 API 加载，部分搜索客户端、慢网络和分享预览可能只取得通用标题。同一个作品页的单次慢响应不足以归因给 CDN、数据库或前端。
3. 访客可直接读、收藏和回跳，具备形成首读漏斗的条件。跨设备身份关联、访客存储被清除、重复触发和自动化流量都会影响留存估算。

## 待验证假设与取证方法

| 假设 / 未知量 | 所需证据与责任方 |
| --- | --- |
| 主要搜索引擎能发现并理解同一批作品页 | 域名持有人提供百度搜索资源平台、GSC、Bing 管理权限及验证。分别检查 sitemap、抓取、渲染、索引和查询报告。百度规则由站点负责人确认用途后再决定是否调整 |
| 大陆真实手机访问的主要等待发生在正文出现前 | 前端负责人在大陆不同网络和设备复测冷、热访问，分开文档、JS、数据、首段和首图时间，取得真实用户性能数据后比较 |
| 首读之后会探索、收藏并回访 | 在授权的测量环境中，验证匿名、登录、拒绝存储、内部人员、Agent 和已知爬虫样本。按真实事件计算基线；缺 Cookie 单独保留未知身份。当前 Weekly Engaged Readers、阅读完成、D1/D7/D30 及渠道贡献均未知 |
| 入选内容可在外部渠道分发 | 内容负责人从章节、角色、场景各抽样，追到来源与授权凭证、人工审核记录，区分事实与分析。受邀读者与访谈归后续阶段，本轮无真实反馈样本 |

## 下一轮最小实施计划（待确认）

1. **先定测量边界。** 由增长与运维负责人核实 Cloudflare 可用数据、现有服务器余量、备份恢复能力和访问权限。按最新官方文档比较百度统计、自托管 Umami 的部署、费用、采集字段及隐私要求；站长平台单列为搜索表现来源。确定用途、告知与选择、保留期、受控关联和删除方式后，选择单一行为指标权威来源。
2. **列出最小改动范围再开发。** 预计涉及 H5 路由、阅读/场景/收藏组件、账户与支付成功入口、部署配置和 Phase 1 文档；需要自有事件持久化时才评估 Gin 入口和追加式迁移。复用已有登录、支付与成本回执，避免同时向多个工具送全量身份和行为。运维端继续使用现有入口。
3. **先验收再积累基线。** 为约定的 14 类事件建立字段白名单、幂等键、会话边界及有效阅读判据。以北京时间自然周统计至少一次有效阅读的去重真实读者；用同一路径检验重复进度、SPA 前进后退、登录关联、内部与 Agent 流量、已知爬虫、无 Cookie 访客和敏感字段排除。将测试事件与真实读者隔离，验收后开始基线窗口。
4. **独立排期搜索问题。** 留给 Phase 2 评审的范围包括边缘 robots、原创路径枚举、原始 HTML、HTTP 状态码、更新时间和站长工具。外部账号、域名验证、DNS 与凭据由人类配置。任何对外发布仍需人工确认。

**复核方法。** 保存正式站 robots、sitemap、discovery 的响应正文、Date 与哈希。用 XML 的 loc 集合与 discovery.items 的 href、characters[].href、chapters[].href 分别去重比对。遍历作品总览的 scenes 和 storylines[].chapters，抽查或逐个读取章节详情；不要按 scene_previews 算全量。用 curl 比较首页、深链、无效作品和登录页的原始 HTML/状态，再用新浏览器会话重复上述阅读路径，分别记录 head、目标锚点、书架和时序。各快照需标注时间与分母。下一轮以负责人确认 Phase 1 范围为起点。
