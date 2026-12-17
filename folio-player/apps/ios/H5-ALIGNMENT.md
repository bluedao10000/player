# Folio 时光 · iOS 与国内移动站

读者打开应用应当能直接找到可聊的一集。没有周更时，也可以从作品进入剧情陪聊。老读者可以继续上次读到的段落。目录、正文、对话和书架使用 SwiftUI，保留系统返回手势、键盘避让和辅助功能。最低支持 iOS 17。

## 页面与代码

| 读者的动作 | H5 参照 | 原生实现 |
| --- | --- | --- |
| 打开应用、切换栏目 | [站头与导航](../web/src/features/post/design.tsx) | [FolioApp.swift](Folio/FolioApp.swift) 为发现、书库、对话、我的保留独立导航栈。书库默认显示作品，也可以切到角色或故事。发现顶栏右侧进入我的 |
| 找到上次的对话或猜想 | [读者网关](../web/src/features/reader/ios-account.server.ts) | [对话列表](Folio/ActivityHub.swift) 跨作品显示真实互动。「发现」展示最近两段。「我的对话」进入完整列表。猜想详情先显示个人理由，确认看完目标集后展示对应结果 |
| 看完一集想找人聊 | [首页](../web/src/features/worlds/discover-pages.tsx)、[入口选择](../web/src/features/worlds/home-agent.ts) | [Discovery.swift](Folio/Discovery.swift) 的主卡和最近可聊横排将「阅读本集」与「看完了，聊第 N 集」分成两个按钮。观看状态已确认时直接进入 [角色对话](Folio/EpisodeRoleplay.swift)。章节、人物、周更和分享入口在原页弹出简短确认。读者也可和 Folio 聊本集，或在第二集起只聊此前剧情。没有已播集时主按钮打开精选作品陪聊，目录为空时可浏览作品 |
| 找作品或角色 | [目录规则](../web/src/features/worlds/discover.ts) | [Library.swift](Folio/Library.swift) 从同一份目录派生精选、检索结果与分组。[Directory.swift](Folio/Directory.swift) 使用所属作品与人物或章节的标识跳转 |
| 读正文、回看出处 | [作品](../web/src/features/worlds/work-overview.css)、[分集](../web/src/features/worlds/episode-roleplay.css) | [Reading.swift](Folio/Reading.swift) 保留正文锚点、章节跳转、收藏、查证和猜想。读者输入、角色回复与原片出处分开呈现 |
| 在当前作品里追问 | [陪聊](../web/src/features/worlds/work-chat.css)、[输入区](../web/src/features/worlds/chat-composer.css) | [Exploration.swift](Folio/Exploration.swift) 保留当前作品、场景和会话上下文。键盘弹出时仍能发送，点场景卡能回到对应正文 |
| 继续阅读、管理书架 | [续读](../web/src/features/post/progress.tsx) | 沿用 [ReaderAccount.swift](Folio/ReaderAccount.swift) 的访客本地进度、登录同步和账号切换逻辑 |

## 布局与内容

[Components.swift](Folio/Components.swift) 对应 [主站色彩和字号](../web/src/features/post/tokens.css) 与 [首页主视觉](../web/src/features/worlds/home-agent.css)。深蓝底色 `#0b0e1a`，正文 `#f4f6ff`，常规主按钮用樱粉 `#ff8fb8`，剧情陪聊入口用暖桃 `#ffd6bd`。纸飞机取自站内品牌资源。首屏标题、说明、作品名和按钮都是可缩放的文字，星轨只作装饰。手机按单列浏览，宽屏控制正文行长，目录随可用空间调整列数。

发现页按当前读者的历史展示「接着聊」、追番和猜想提示。首次使用时优先给出可聊的一集或作品。没有阅读记录时省略续读。周更失败与本周没有新集分开显示，目录仍可用。切换栏目和进入详情都不应自动发送消息、扣积分或标记已看。

## 数据与兼容

- iOS 角色房间保留编辑开场词全文。长按最后一条可替换的角色回答，或在右上角选择「换个说法」，确认后才提交请求。客户端根据读者服务的 `rerollAvailable` 展示按钮，旧服务不会显示该操作。
- 场景标题旁的「问 Folio」使用独立的分集会话。打开时复核观看进度，首次发送才建会话。返回后仍停留在原来的角色对话，不把角色台词带到陪聊。详见[角色房间设计](../../docs/ios-chat-design.md#46-从角色演绎转到剧情陪聊)。

- 目录沿用 `GET /ios-data/v1/discovery`，周更沿用 `GET /ios-data/v1/weekly-updates`。两个请求各自管理状态，避免周更错误挡住目录。追番和进度按当前账户读取，切换账号不得沿用前一位读者的状态。
- [跨作品回访](../../docs/ios-chat-design.md#14-对话和猜想共用一个只读列表)使用 `GET /ios-account/activity`。选中的会话失效时停在该条，不能回退到作品默认会话。普通内容旧链接的兼容逻辑单独保留。
- [iOS 阅读投影](../web/src/features/reader/ios-data.server.ts) 未提供 H5 的作品来源字段和首页场景预览。原生按版次年份和目录顺序挑选，使用版次中的“原创”标记作辅助。场景从作品或章节进入，避免首页逐部请求详情。
- 复用现有 `Page`、`ExplorationContext` 和分集修订号。网页“查作品”仍走已有受限容器。沿用现有登录方式、StoreKit、签名和版本配置。

## 验收顺序

1. 按 [开发环境与测试说明](README.md) 启动隔离环境。检查周更已播、仅待播、空列表和接口错误。检查入口文字与实际目的地一致。
2. 在紧凑宽度与放大字号下核对品牌、双行标题、长作品名和主按钮。弱网时标题与导航仍可读。检查四栏切换、书库分段、搜索、筛选、清空和无结果。
3. 从作品进入人物、章节和场景，回到正文原段落。收藏后重启，从我的继续阅读。对照 [ReadingTests.swift](Tests/ReadingTests.swift) 验证锚点。
4. 分别检查访客与已登录读者。验证提问后留在原作、重启后恢复、场景卡跳转和追问。使用本地模拟交易与 [StoreTests](StoreTests/MembershipTests.swift) 复核订阅绑定和周更排序。

## 游客试聊

- 首页、作品、角色和章节里的剧情陪聊直接显示输入框。第一次发送问题或确认看完本集时，才向 `/ios-account/guest/session` 申请游客凭证。凭证按正式和沙盒环境分开保存在钥匙串，不改变书架、订阅和追番的登录状态。
- 默认共用十轮。由国内 Go 服务判断额度，客户端不累加次数。试聊用完或暂时不可用时，保留未发送的问题，显示「登录继续聊」。微信、Apple 和邮箱登录都会认领试聊记录。返回后重新读取原会话，读者手动发送草稿。退出登录清除当前对话状态。
- 发布时先更新国内 Go 服务和 Reader API，沙盒同样需要更新。用独立的模拟器和十轮试聊环境执行 [游客流程测试](Tests/ReadingTests.swift)。按 [README](README.md) 的登录验收步骤配置站点、Mailpit 和钥匙串，额外设置 `TEST_RUNNER_FOLIO_GUEST_TEST=1`，选择 `ReadingUITests/ReadingTests/testGuestChatFromDiscovery`。另用有已播场景的测试环境和新游客，设置 `TEST_RUNNER_FOLIO_GUEST_ROLE_TEST=1`，运行 `ReadingUITests/ReadingTests/testGuestEpisodeFromDiscovery`。

## 追番聊天与登录

- [猫箱的实测界面（图 11）](https://pdf.dfcfw.com/pdf/H3_AP202501241642506030_1.pdf#page=10)用气泡把角色和读者区分开。[星野和猫箱的体验对比](https://www.woshipm.com/evaluating/6146340.html)还展示了角色设定对互动的影响。Folio 里聊作品用纸飞机，进角色场景才用人物头像。角色同名或缺图时只写名字。普通聊天一次只接一件事，具体到一个动作。比如读者问「壬氏怕的是蝗虫吗？」，可以答「蝗虫吃掉的是庄稼。可一旦大家认定这是天罚，挨骂的就是朝廷了。」这只是写法示例，实际回答受已读范围限制。
- 只有服务端检查过的 `followUps` 可以当追问。角色建议与剧情追问均为轻点填入，修改后按发送提交。旧回复里的分隔符后面即使有问句也不直接展示。出处默认收起，展开后保留原文定位，同章不同锚点都能跳。
- [微信读书授权流程](https://www.php.cn/faq/3111484.html)和[QQ 音乐手机登录示例](https://jingyan.baidu.com/article/219f4bf732f9a59f442d38eb.html)都把第三方授权做成直达入口。这些是公开示例，版本可能不同。Folio 微信可用时首位显示绿色按钮，同屏保留等宽等高的[系统 Apple 按钮](https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple)，邮箱按需展开。微信不可用时直接展示后两种方式。验收微信跳转、取消和返回需用装有微信的真机。
- 回归时先从作品提问，杀掉应用，重新打开历史，展开出处进入场景。切到「我的」退出，原账号登录后回场景继续问。再换账号验证不串历史。旧链接返回 `session_unavailable` 时最多恢复一次，保留所在章节和场景。不能因 `scope_unavailable` 而放宽剧透范围，不能自动重投问题。
- 若全新账号打开作品级对话就收到 `work_unavailable`，请核对**当前账户环境**的已发布作品。TestFlight 的显示目录与沙盒账户服务可能来自不同数据库。只有正式站目录有这部作品，不足以证明沙盒可聊。不要把沙盒令牌发到正式站。
