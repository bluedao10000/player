# Folio 时光 · iOS 与国内移动站

读者打开应用应当能直接找到可聊的一集。没有周更时，也可以从作品进入剧情陪聊。老读者可以继续上次读到的段落。目录、正文、对话和书架使用 SwiftUI，保留系统返回手势、键盘避让和辅助功能。最低支持 iOS 17。

## 页面与代码

| 读者的动作 | H5 参照 | 原生实现 |
| --- | --- | --- |
| 打开应用、切换栏目 | [站头与导航](../web/src/features/post/design.tsx) | [FolioApp.swift](Folio/FolioApp.swift) 保留独立导航栈，按发现、作品、角色、故事、我的排列。发现顶栏右侧进入我的 |
| 看完一集想找人聊 | [首页](../web/src/features/worlds/discover-pages.tsx)、[入口选择](../web/src/features/worlds/home-agent.ts) | [Discovery.swift](Folio/Discovery.swift) 从周更中找已播集，进 [EpisodeRoleplay.swift](Folio/EpisodeRoleplay.swift) 后再确认观看状态。没有已播集时打开精选作品陪聊。目录为空时引导浏览作品 |
| 找作品或角色 | [目录规则](../web/src/features/worlds/discover.ts) | [Library.swift](Folio/Library.swift) 从同一份目录派生精选、检索结果与分组。[Directory.swift](Folio/Directory.swift) 使用所属作品与人物或章节的标识跳转 |
| 读正文、回看出处 | [作品](../web/src/features/worlds/work-overview.css)、[分集](../web/src/features/worlds/episode-roleplay.css) | [Reading.swift](Folio/Reading.swift) 保留正文锚点、章节跳转、收藏、查证和猜想。读者输入、角色回复与原片出处分开呈现 |
| 在当前作品里追问 | [陪聊](../web/src/features/worlds/work-chat.css)、[输入区](../web/src/features/worlds/chat-composer.css) | [Exploration.swift](Folio/Exploration.swift) 保留当前作品、场景和会话上下文。键盘弹出时仍能发送，点场景卡能回到对应正文 |
| 继续阅读、管理书架 | [续读](../web/src/features/post/progress.tsx) | 沿用 [ReaderAccount.swift](Folio/ReaderAccount.swift) 的访客本地进度、登录同步和账号切换逻辑 |

## 布局与内容

[Components.swift](Folio/Components.swift) 对应 [主站色彩和字号](../web/src/features/post/tokens.css) 与 [首页主视觉](../web/src/features/worlds/home-agent.css)。深蓝底色 `#0b0e1a`，正文 `#f4f6ff`，常规主按钮用樱粉 `#ff8fb8`，剧情陪聊入口用暖桃 `#ffd6bd`。纸飞机取自站内品牌资源。首屏标题、说明、作品名和按钮都是可缩放的文字，星轨只作装饰。手机按单列浏览，宽屏控制正文行长，目录随可用空间调整列数。

发现页先给出陪聊入口和精选，再展示周更、继续阅读、作品、人物与故事。没有阅读记录时省略续读。周更失败与本周没有新集分开显示，目录仍可用。切换栏目和进入详情都不应自动发送消息、扣积分或标记已看。

## 数据与兼容

- 目录沿用 `GET /ios-data/v1/discovery`，周更沿用 `GET /ios-data/v1/weekly-updates`。两个请求各自管理状态，避免周更错误挡住目录。追番和进度按当前账户读取，切换账号不得沿用前一位读者的状态。
- [iOS 阅读投影](../web/src/features/reader/ios-data.server.ts) 未提供 H5 的作品来源字段和首页场景预览。原生按版次年份和目录顺序挑选，使用版次中的“原创”标记作辅助。场景从作品或章节进入，避免首页逐部请求详情。
- 复用现有 `Page`、`ExplorationContext` 和分集修订号。网页“查作品”仍走已有受限容器。保持登录方式、Keychain、StoreKit、签名、版本和服务端契约不变。

## 验收顺序

1. 按 [开发环境与测试说明](README.md) 启动隔离环境。检查周更已播、仅待播、空列表和接口错误。检查入口文字与实际目的地一致。
2. 在紧凑宽度与放大字号下核对品牌、双行标题、长作品名和主按钮。弱网时标题与导航仍可读。检查五栏切换、搜索、筛选、清空和无结果。
3. 从作品进入人物、章节和场景，回到正文原段落。收藏后重启，从我的继续阅读。对照 [ReadingTests.swift](Tests/ReadingTests.swift) 验证锚点。
4. 分别检查访客与已登录读者。验证提问后留在原作、重启后恢复、场景卡跳转和追问。使用本地模拟交易与 [StoreTests](StoreTests/MembershipTests.swift) 复核订阅绑定和周更排序。
