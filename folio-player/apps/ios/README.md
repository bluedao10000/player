# Folio 时光 iOS

用 Swift 6、SwiftUI、URLSession 和 XcodeGen 构建。最低支持 iOS 17。读者可以搜索作品、按作品浏览人物与故事，在场景页回到章节原段落。访客书签保存在本机。登录后可选择导入，书签和段落位置与 H5 共享。角色和章节可以分享同一内容的 H5 原链接。

## 启动与签名

从本目录执行以下命令。选择 iPhone 模拟器，运行 AnimeApp-Dev。本地 H5 使用仓库的开发启动方式，目录请求依次经过 H5、Gin 和 PostgreSQL。

~~~sh
xcodegen generate
open AnimeApp.xcodeproj
~~~

| Scheme | Bundle ID | 默认内容站 |
| --- | --- | --- |
| AnimeApp-Dev | com.kmszz.starWiki.dev | http://127.0.0.1:4310 |
| AnimeApp-Test | com.kmszz.starWiki.test | https://www.codeiy.com |
| AnimeApp-Sandbox | com.kmszz.starWiki | 正式站内容，独立沙盒账户与支付 |
| AnimeApp-Prod | com.kmszz.starWiki | https://www.codeiy.com |

可在 Xcode 的 Edit Scheme → Run → Arguments → Environment Variables 设置 FOLIO_SITE_URL，指向包含本版只读接口和图片的站点。模拟器可以使用 Mac 的回环地址；真机联调使用设备可访问的 HTTPS 地址。

正式包沿用旧应用的标识和 Apple 团队自动签名。工程使用钥匙串中的签名身份。

## 版本与归档

App Store 已上架的版本和 TestFlight 已上传的构建号以 App Store Connect 为准。重新上传二进制需要新的构建号。

四个方案共用 [Config/Version.xcconfig](Config/Version.xcconfig)。发布负责人先在 App Store Connect 核对当前上架版本和最近上传的构建，再修改这一个文件。更改商店展示版本时更新 `MARKETING_VERSION`，每次上传新二进制前将 `CURRENT_PROJECT_VERSION` 递增。Xcode 和命令行归档直接读取该文件。归档命令无需传版本参数。

从本目录执行以下步骤。将 `LAST_UPLOADED_BUILD` 设为 App Store Connect 刚查到的构建号。若当前仍是已上传的构建，第一条检查会提示版本冲突，停止本次归档。仅核对已存在的构建时，省略 `--after-build`。

~~~sh
python3 check_release.py --after-build "${LAST_UPLOADED_BUILD:?set last uploaded build}" &&
xcodebuild -project AnimeApp.xcodeproj -scheme AnimeApp-Prod \
  -destination 'generic/platform=iOS' -archivePath build/Folio.xcarchive archive &&
python3 check_release.py --archive build/Folio.xcarchive
~~~

最后一步核对归档的方案、Bundle ID、展示版本、构建号以及包内 Info.plist。验证通过后，用 Organizer 分发该归档，取消勾选 **Manage version and build number**，保留已核对的编号。上传后在 TestFlight 确认实际收到的版本与构建号，App Store 上架后再更新上架记录。

## 真机验收

连接已启用开发者模式的 iPhone，在 Xcode 选择 AnimeApp-Test 和该设备，点击 Run。测试版使用独立 Bundle ID，默认读取正式站。如使用已导出的开发签名 IPA，可在 Xcode 的 Window → Devices and Simulators 中选择描述文件已登记的手机，通过 Installed Apps 下的加号安装。

## 阅读接口

`/ios-data/v1` 是 Swift 客户端消费的 HTTP 契约。[阅读投影](../web/src/features/reader/ios-data.server.ts)由 Web 工程构建，在开发路由与独立 Reader API 中复用；原生工程不参与适配器镜像构建。

正式站的[作品目录](https://www.codeiy.com/ios-data/v1/discovery)可以直接在设备上打开。读取支持 GET 和 HEAD，其他方法返回 405。

App 从内容站读取下表的 GET 路径。正式站图像使用 `https://img.codeiy.com/i/…`。服务端按字段返回发布内容。人物、章节和场景 slug 以所属作品为作用域。场景的 anchor 与章节 blocks 中的 anchors 对应。

| 路径（以 /ios-data/v1 开头） | 内容 |
| --- | --- |
| /discovery | 作品、角色图鉴与故事目录 |
| /works/{work} | 作品简介、故事线、人物、场景与世界观 |
| /works/{work}/characters/{slug} | 人物介绍和出场章节 |
| /works/{work}/chapters/{slug} | 章节正文、段落锚点、入选插画与下一章 |
| /works/{work}/scenes/{slug} | 场景正文、在场人物与章节回跳 |

## 验收

在 Xcode 中选择 AnimeApp-Dev 并按 ⌘U。UI 测试使用本地知识库中已发布的《潮汐邮局》，从阿澪的出场章节打开《末班渡船》，收藏后查看「旧渡口核对名册」，回跳正文第二段，重启后从「我的」恢复。命令行可将 destination 替换为本机可用模拟器的名称。

~~~sh
xcodebuild -project AnimeApp.xcodeproj -scheme AnimeApp-Dev -destination 'platform=iOS Simulator,name=Folio 时光 iPhone 17' -parallel-testing-enabled NO test
~~~

### 作品探索登录验收

`testAuthenticatedExplorationJourney` 从《星际牛仔》作品页进入探索，通过本地 Mailpit 读取一次性邮箱验证码，从作品页直接提交问题，再重启应用并通过恢复的场景卡进入正文，从场景页直接追问。用独立测试数据库和未登录的模拟器。将 Gin 的 SMTP 指向测试 Mailpit，H5 连接同一 Gin 实例。设置 `FOLIO_APPLE_TEAM_ID` 和模拟器 UUID `FOLIO_SIMULATOR_ID`，以下命令在 `apps/ios` 运行。这里的 H5 和 Mailpit 端口可按本机设置替换。

~~~sh
folio_test_build=$(mktemp -d)
folio_sim_entitlements="$folio_test_build/Simulator.entitlements"
folio_sim_group="$FOLIO_APPLE_TEAM_ID.com.kmszz.starWiki.dev"
plutil -create xml1 "$folio_sim_entitlements"
plutil -insert application-identifier -string "$folio_sim_group" "$folio_sim_entitlements"
plutil -insert 'com\.apple\.developer\.team-identifier' -string "$FOLIO_APPLE_TEAM_ID" "$folio_sim_entitlements"
plutil -insert keychain-access-groups -json "[\"$folio_sim_group\"]" "$folio_sim_entitlements"

xcodebuild -project AnimeApp.xcodeproj -scheme AnimeApp-Dev \
  -destination "id=$FOLIO_SIMULATOR_ID" -derivedDataPath "$folio_test_build" \
  DEVELOPMENT_TEAM="$FOLIO_APPLE_TEAM_ID" build-for-testing
xcodebuild -project AnimeApp.xcodeproj -scheme AnimeApp-Dev \
  -destination "id=$FOLIO_SIMULATOR_ID" -derivedDataPath "$folio_test_build" \
  DEVELOPMENT_TEAM="$FOLIO_APPLE_TEAM_ID" CODE_SIGN_ENTITLEMENTS="$folio_sim_entitlements" build

folio_test_run=$(find "$folio_test_build/Build/Products" -maxdepth 1 -name '*.xctestrun' -print -quit)
TEST_RUNNER_FOLIO_SITE_URL=http://127.0.0.1:4310 \
TEST_RUNNER_FOLIO_EXPLORATION_MAILPIT_URL=http://127.0.0.1:8025 \
xcodebuild -xctestrun "$folio_test_run" -destination "id=$FOLIO_SIMULATOR_ID" \
  -parallel-testing-enabled NO \
  -only-testing:ReadingUITests/ReadingTests/testAuthenticatedExplorationJourney test-without-building
~~~

模拟器登录需要 Xcode 在链接时写入测试应用的 Keychain 权限。上面的第二次构建只为 Dev App 注入临时权限文件，第一步生成的测试运行器沿用默认签名。

### 跨作品回访验收

「发现」只列最近两段对话，点「全部」或底栏「对话」可筛选和翻页。作品、角色、故事统一从「书库」检索。[回访设计](../../docs/ios-chat-design.md)说明了原会话恢复、观看确认与服务升级顺序。

在本目录运行 `python3 -B Fixtures/activity_server.py --port 49047`。该服务只监听本机，使用测试作品和本地账户。在独立的未登录模拟器上沿用上面的 Dev 测试构建与临时钥匙串配置，运行以下命令。测试用例从该服务取得模拟验证码，全程无需真实邮件或线上服务。

~~~sh
TEST_RUNNER_FOLIO_SITE_URL=http://127.0.0.1:49047 \
TEST_RUNNER_FOLIO_ACTIVITY_TEST=1 \
xcodebuild -xctestrun "$folio_test_run" -destination "id=$FOLIO_SIMULATOR_ID" \
  -parallel-testing-enabled NO \
  -only-testing:ReadingUITests/ReadingTests/testFourTabNavigationOffline \
  -only-testing:ReadingUITests/ReadingTests/testUnifiedCatalogSearch \
  -only-testing:ReadingUITests/ReadingTests/testEditorialRoleplayOpeningPrompt \
  -only-testing:ReadingUITests/ReadingTests/testRoleplayRerollRetriesWithoutReplacingUntilSuccess \
  -only-testing:ReadingUITests/ReadingTests/testRoleplayEpisodeCompanionKeepsRoomAndDraft \
  -only-testing:ReadingUITests/ReadingTests/testRoleplayRecommendationRecoversSameEpisode \
  -only-testing:ReadingUITests/ReadingTests/testExactRoleplayInviteAndExpiredRecovery \
  -only-testing:ReadingUITests/ReadingTests/testRoleplayGuestClaimsOriginalRoomAndRetries \
  -only-testing:ReadingUITests/ReadingTests/testDiscoveryWatchActionIsSeparateAndOneShot \
  -only-testing:ReadingUITests/ReadingTests/testOrdinaryRoleplayEntryUsesCancelableWatchSheet \
  -only-testing:ReadingUITests/ReadingTests/testActivityJourney test-without-building
~~~

重点检查同一关键词能命中作品、角色和章节。登录后，首页不展示原话或猜想答案。从「发现」进入角色对话，写下草稿后返回并重启应用。从「对话」打开原会话，应能找回未发送的文字。切到另一部作品的剧情陪聊，核对原来的问答。夹具故意让翻页首次失败，重试应补齐旧记录。看完后才可查看对应猜想结果。停留在详情时切到「我的」退出，回到「对话」不能残留上一个读者的记录。

角色房间还要核对以下行为。

- 确认看完后才能看到本集简介。可换幕时点场景标题重新选择，单场景、精确邀请和历史恢复不显示换幕按钮。
- 轻点开场建议应完整填入并聚焦，不自动发送。检查原文发送、修改后发送、空文案、超长禁发与第一次发言后收起选项。
- 结束演绎时先取消，确认草稿和会话保留。再确认结束，检查只提交一次并收起输入框。
- 「换个说法」可从菜单和长按进入。取消保留原话。测试服务第一次返回相同回答错误，重试须复用请求 ID。成功后读者的原话和草稿不变，同一轮不能再次替换。
- 从场景标题旁轻点「问 Folio」，应先核对观看记录，不能展示测试服务预置的后续集问答。第一次发送才新建本集陪聊，返回时原房间和草稿仍在，再打开能接上本集的问答。

## 读者账户与购买

| 入口 | App 行为 | 数据归属 |
| --- | --- | --- |
| 我的 → 微信登录 | 通过移动应用 OpenSDK 授权，Gin 向微信兑换授权码 | 按 AppID 和 OpenID 识别，已验证的 UnionID 用于关联网页账户 |
| 我的 → 通过 Apple 登录 | 系统授权面板，服务端核对 Apple 签名、受众、有效期和一次性 nonce | Apple subject 绑定读者 UUID |
| 我的 → 邮箱验证码 | 复用网页发码、绑定及读者会话 | 登录凭据保存在设备钥匙串 |
| 首次登录 → 合并或跳过 | 导入本机书架及段落或保留访客记录，登录已有账户可绑定其他方式 | reader_bookmarks、reader_positions |
| 我的 → 会员 | StoreKit 2 拉取当前商店实际价格，可购买、恢复、重试未完成交易、查看 App Store 购买记录 | Gin 验证 Apple JWS 和 appAccountToken 后更新 PostgreSQL，H5 读取同一会员期和积分 |
| 发现 → 作品知识库 | 查询已收录的作品，打开已发布的作品世界 | 线上知识库 |
| 章节 → 进入剧情 | 展示 H5 已提供的互动分支及选项，在本机记住选择 | 沿用对应故事的剧本 |

### 微信移动应用

用微信开放平台为正式 Bundle ID `com.kmszz.starWiki` 登记的移动应用。将 `WECHAT_IOS_APP_ID` 和 `WECHAT_IOS_APP_SECRET` 写入广州 Gin 的私有读者环境文件。iOS 签名构建只需要公开配置，写入被 Git 忽略的 `apps/ios/Config/WeChat.local.xcconfig`。正式配置为 `wxcf77aeaebb6754e5` 和 `https://www.codeiy.com/`，已经写入发布构建的默认值。后台若改为专用目录，App 和 Reader API 要同步更新。

~~~xcconfig
WECHAT_IOS_APP_ID = wx应用标识
WECHAT_IOS_LINK_HOST = 已登记域名
WECHAT_IOS_UNIVERSAL_LINK = https:/$()/已登记域名/已登记路径/
~~~

在 Reader API 环境中设置同一个 `WECHAT_IOS_UNIVERSAL_LINK` 和正式签名的 `FOLIO_APPLE_TEAM_ID`。通过入口实测相同主机的 `/.well-known/apple-app-site-association` 返回 200 JSON、无跳转，并且包含正式 App。当前登记的是站点根路径，关联文件会将普通站点页面和隐私政策排除在外。使用签名的 AnimeApp-Prod 或 TestFlight 在已安装微信的 iPhone 上分别验收授权登录、取消、从微信返回、登录后绑定原账户以及未安装微信时不会出现入口。原网页读者可先用已有登录方式进入并绑定微信，延续书架和会员。

### App Store 月度订阅

App Store Connect 的同一个订阅组提供 Plus 和 Pro 月度自动续期商品。商品 ID 以 App Store Connect 中的实际登记值为准。成交价格和币种以 StoreKit 为准，Web 支付宝会员保留原有周期。

| App Store Connect 商品 ID | 周期 | 本期积分 |
| --- | --- | --- |
| anime.codeiy.com.plus.monthly | 1 个月 | 2000 |
| anime.codeiy.com.pro.monthly | 1 个月 | 10000 |

正式构建和广州验单使用表中两个 ID。Dev 方案自带本地 StoreKit 测试商品。Sandbox/TestFlight 使用正式登记的商品 ID，由沙盒账户和沙盒 Gin 处理验单。

公开隐私政策地址使用 `https://www.codeiy.com/privacy-policy`。在发布之前核对网页正文、账号与第三方处理说明及 App Store Connect 中的链接。将新 App 版本、首个订阅群组和 Plus/Pro 两个商品加入同一送审草稿。

使用 App Store Server Notifications V2。生产通知投递到正式站的 `/ios-account/native/store/notifications`，沙盒通知投递到独立沙盒域名的同一路径。`deploy/compose.ios-sandbox.yaml` 启动独立的 Reader API、Gin 和 PostgreSQL。配置独立数据库密码和测试邮件，把沙盒 HTTPS 入口的 `/ios-account/` 转发到本机端口 14420。TestFlight 和 `AnimeApp-Sandbox` 使用独立账户服务和钥匙串，目录与图像继续读取正式内容站。

### TestFlight 角色对话的上线检查

正式站目录里有剧集，不代表沙盒账户服务能打开这一幕。沙盒 Compose 须单独配置以下值，凭证仅存于部署环境。

- `IOS_SANDBOX_ROLEPLAY_CONTENT_API_URL` 指向获准只读的内容服务源站，不带路径和查询参数。也可由 `IOS_SANDBOX_CONTENT_API_URL` 提供默认源站。配置专用的 `IOS_SANDBOX_CONTENT_ROLEPLAY_TOKEN`。若设置了 `IOS_SANDBOX_ROLEPLAY_PILOT_EPISODES`，核对目标作品和章节在名单里。
- `IOS_SANDBOX_EXPLORATION_MODEL_BASE_URL` 与 `IOS_SANDBOX_EXPLORATION_MODEL_MODEL` 指定沙盒模型服务与模型。按网关要求配置 `IOS_SANDBOX_EXPLORATION_MODEL_API`、`IOS_SANDBOX_EXPLORATION_MODEL_PROTOCOL`、`IOS_SANDBOX_EXPLORATION_MODEL_API_KEY` 和 `IOS_SANDBOX_EXPLORATION_MODEL_ACCOUNT`。勿复用正式读者数据库、登录凭证或支付环境。

验收时从正式站 `/ios-data/v1/latest-updates` 取样，在沙盒域名匿名 GET `/ios-account/roleplay/{work}/{chapter}/status`。应返回 200、aired、相同集号和当前修订。带 `?character={slug}` 时仅额外返回角色是否可用，不能泄露场景。404 时检查内容源、读取凭证、开关、试点名单和地区播出状态。禁止将账户请求切到正式站绕过故障。

在授权的测试账号上用 TestFlight 冷启动和热启动分别打开分享链接。确认前检查无剧情泄露，确认后核对角色和场景，手动发一句并验证回复。另测游客登录后恢复同一房间、离线重试一次只产生一轮。只通过公开状态探测不能放行真实对话。

服务端校验 Apple 签名、环境、商品类型、读者与原始交易 ID 的绑定。每笔初购与续费按 Apple 签名的购买时间和到期时间发放当期额度。恢复和通知重放沿用同一交易 ID，退款和撤销退款按签名事件顺序处理。测试两档时用两个独立测试账户，以免订阅组的升降档时点影响单档结果。

### 删除读者账户

登录后在「我的」页面底部选择「删除账户」，阅读确认提示后选择「永久删除」。接口仅允许当前会话删除自己的账户。服务清除登录标识、会话、书架、进度和作品对话，保留退款、订阅核验及不可改写的结算记录关联。删除完成后，App 清理当前账户的本机缓存并返回未登录状态。

删除 Folio 账户不会取消 Apple 的自动续订，确认弹窗可打开「管理 App Store 订阅」。当前 Apple 登录只校验身份令牌，服务没有可用于 Apple 撤销接口的账号授权令牌。删除 Apple 绑定的读者账户后，App 提示前往 Apple 账户管理并撤销对 Folio 的授权。系统通知授权撤销时，已登录的 Apple 绑定账户退出本机。

部署 iOS 删除功能前，先在独立读者数据库应用 097 迁移，再部署 Gin 和 Reader API。用临时账户验证取消确认、删除、旧会话失效以及原登录方式重新创建新账户。

### 本地验收范围

通过 Xcode 在真机运行 `AnimeApp-Sandbox` 时，可在运行方案的环境变量中设置 `FOLIO_SANDBOX_ACCOUNT_URL`，指向已部署的 HTTPS 沙盒账户服务。沙盒方案使用正式 Bundle ID 和独立的账户钥匙串。

根目录运行 npm run check，并运行[运维手册中的隔离 PostgreSQL 测试](../../docs/运维手册.md#隔离回归)。测试环境保留数据库连接参数，取消本地 MATCH_AI_PROVIDER 与 TYPESAFE_API_KEY 的覆盖可使匹配测试使用其内置服务。使用 AnimeApp-Dev 连接本机 H5 和 Gin，执行 ⌘U。StoreTests 覆盖两档会员购买，检查交易绑定的读者 UUID。服务端验签、重投、退款和权益期限另有 Go / PostgreSQL 测试。本地 StoreKit 测试收据与 App Store 沙盒签名相互独立。最终真机验收需要在已登记的微信客户端、真实 Apple 账号和已配置商品的 Apple 沙盒中完成。
