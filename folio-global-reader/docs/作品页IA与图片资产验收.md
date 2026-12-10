# Folio 作品页与图片资产验收记录

本轮以《星际牛仔》1998 年 TV 版第一集「Asteroid Blues」为主样板，以《蓦然回首》2024 剧场版交叉检查作品类型。三项工作分别由作品概览、对话与出处、图片制作负责人交付，验收人另走读者路径并复查原图。

## 两份交付

| 交付件 | 检查标准 |
| --- | --- |
| [Folio 作品页 IA 重构方案](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/Folio%20%E4%BD%9C%E5%93%81%E9%A1%B5%20IA%20%E9%87%8D%E6%9E%84%E6%96%B9%E6%A1%88.md) | 读者能认出版本和可读范围，从人物或场景进入正文，带着当前阅读位置提问，核对回答所用的资料 |
| [二次元图片资产 Prompt 规范](二次元图片资产%20Prompt%20规范.md) | 每张图有版面用途、人物参考、出处和阅读边界。交图时要核对画中动作，再用真实尺寸查看人物与文字留白 |

## 作品页走查

| 读者操作 | 实际观察 |
| --- | --- |
| 访客直接打开作品页 | 首屏有作品名、版本、发行集数与收录范围。可从本话或本幕进入阅读；当前场景列出阿西莫夫和卡特琳娜。电影样板不会显示 TV 集数范围 |
| 点酒吧场景图，再选「回到章节」 | 实际地址落在第一集的 `#passage-bar-visit`。屏蔽图片请求后，文字入口也能抵达该段；关闭 JavaScript 后通过服务端阅读页仍能走通 |
| 从本幕角色进入人物页，再回章节 | 浏览器能抵达本作人物和已发布的章节。已有酒吧段落阅读进度时，「继续阅读」指向同一段 |
| 首次展开图集 | 初访时后续章节的图片未加载。页面脚本尚未就绪时，原生展开也能一次打开，图片条目保留真实阅读链接 |
| 从「问这一幕」提问或选择快捷问题 | 可以进入当前章、幕的对话。键盘发送后由 Gin 和 Pi 返回回答；在已有两轮对话中逐轮打开出处，作品段落和联网资料分别对应各自的问题 |
| 在手机查出处再关闭 | 面板只展示所选回答的资料。键盘关闭后焦点回到触发按钮。用 390px 宽的 WebKit 检查了阅读路径，并用 iOS 模拟器的 Safari 查看实际布局 |

首次桌面走查发现作品横幅截去了角色眼睛。调整后在桌面复查人物面部，并在手机上把标题与人物面部分开。图集曾在脚本接管前吞掉第一次点击，修正后以延迟脚本的方式复验。

跨标签页复测还发现一次会话错写。旧构建在新会话创建后可能重读同一用户最近访问的会话，导致地址栏与问句的实际去向不同。按相同顺序在旧构建复现后，修正路由与对话组件传递会话 ID 的方式。新构建通过六轮交错请求；验收人另开两个标签页，同时向真实 Pi 发送不同的问题，各自连续刷新三次，逐一检查网络请求中的会话 ID、恢复的问题和回答。再从酒吧场景单独提问，查出处、关闭、刷新与手机键盘焦点均通过。

[桌面概览截图](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E6%A1%8C%E9%9D%A2%E6%A6%82%E8%A7%88.webp) · [手机 Safari 截图](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E6%89%8B%E6%9C%BA%E6%A6%82%E8%A7%88.webp) · [展开联网答案的出处](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E5%9B%9E%E7%AD%94%E5%87%BA%E5%A4%84.webp)

## 逐张验图

酒吧段落给了一个可以判定正误的动作：两个人从入口走向柜台。因此远景要交代入口和柜台的位置，场景切片要能读出两人还在移动。头像另按方形原件和 52px 圆形展示检查。

| 用途 | 实际审阅与处理 |
| --- | --- |
| 章节主视觉 | 一稿通过。远景有两位人物、酒保与柜台之间的空间。检查桌面、手机裁切和集名区域。[查看章节样板](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E7%AB%A0%E8%8A%82%E4%B8%BB%E8%A7%86%E8%A7%89.webp) |
| 双人场景切片 | 首稿中两人已靠在柜台，自动审图通过后仍被人工退回。重绘后，步幅、两人错开的前后位置和到柜台的距离能一起说明动作。[首稿](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E9%85%92%E5%90%A7%E5%88%87%E7%89%87-%E9%A6%96%E8%BD%AE.webp) · [重绘](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E9%85%92%E5%90%A7%E5%88%87%E7%89%87-%E9%87%8D%E7%BB%98.webp) |
| 角色头像 | 首稿把圆盘画进了方形原件。重绘后背景延伸至四角，页面裁出的 52px 圆形仍能辨认发型、墨镜和衣领。[方形与圆形对照](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/%E9%AA%8C%E6%94%B6%E6%88%AA%E5%9B%BE/%E4%BD%9C%E5%93%81%E9%A1%B5IA/%E5%A4%B4%E5%83%8F%E8%A3%81%E5%88%87.webp) |

八类资产槽位经过模板与裁切规则检查；上表三类实际调用了图片模型，合计五张候选。登记端另测了跨版本、错章段、引文被替换、第二位角色换图等情况。三张通过的图片保存在本地候选包。读者页使用当前发布指针指向的插图。

## 复核入口与覆盖范围

- 工程检查运行根目录 `npm run check`。静态阅读页有独立回归用例，覆盖首幕、后续图片的可见性和无章节作品。[静态页测试](../apps/web/test/world-static-opening.test.mjs)
- 图片核验可执行 `node --test apps/agent/test/art-direction.test.mjs apps/agent/test/media-prompts.test.mjs apps/agent/test/episode-configuration.test.mjs`。知识服务运行 `go -C apps/api test ./internal/service/knowledge -count=1 -run '^TestScopeConfiguredSceneArt$'`。[制作端测试](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/test/art-direction.test.mjs) · [登记端测试](../apps/api/internal/testsupport/knowledge/episode_art_evidence_test.go)
- 此次记录包括本地开发服务、生产构建的本地预览、浏览器自动化与模拟器目检。样板以外作品的逐部素材审阅、其他五类素材的逐类实图审阅，以及首次用户的独立试读仍待后续执行。
