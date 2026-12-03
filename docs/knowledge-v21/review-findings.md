# Folio 2.1 独立评审发现

Sol-7 从 `origin/main` 的实际祖先 `72149ad` 核对 2.1 差异与未跟踪实现，沿 H5/iOS、Gin、Pi、PostgreSQL 以及取证和发布读模型检查结果。用户原有的媒体与部署配置编辑不属于本次差异。以下分别记录工程复现和产品复核状态。产品状态以原题真实回执及独立语义评分为准。

## P1 叙事遗漏能越过核验或变成整题拒答

- 触发与根因。旧路径只要保留句引用了主卡就能返回。核验报告无效、遗漏项未修复或修订未改善时，有根据的已知动作可能仍被漏掉。2.1 阻止直接返回无效或遗漏的报告，但旧版来源选择一度要求全数命中才保留任何答案，导致真实回合从可用证据退化到通用缺口。[Pi 复核与重选来源](../../apps/agent/src/exploration.ts#L704)
- 复现与影响。历史怀表样本已回调结尾动作，讲述漏写“走出一格”。Final1 的 `naruto-awareness`（`a4d97991-c465-493e-aed6-82d5ac6bce76`）取得 `/assertion/13/as/naruto`，卡片明确说只听到规则、没听到结果，答复仍只称无法确认。因果和便当呼应两题也分别取得断言 16 和 17 后拒答。Final1 七道原始验收题中，A3 保留旧账和录像，仍漏掉带弹药赴约；A7 已回调开场但完全拒答。[图探针原回执](../../evals/story-fixture/graph-probe/after/tidepost-watch.json) · [Final1 黄金回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final1/golden.zip) · [Final1 验收回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final1/acceptance.zip)
- 修复与回归。提纲列出可证动作，审稿按原卡与摘句检查覆盖。修订不充分时由独立来源选择恢复有证据的动作或明确指出缺口。必须原样复跑怀表、归因、角色认知和故事讲述，旁测凭空添加因果、改写世界规则、暗泄剧情的负例。归档怀表保真单测通过，Final1 产品复核保留阻断。[保真回归](../../apps/agent/test/story-fidelity.test.mjs#L34)

## P1 混合引用关闭了 Gin 人物核验

- 触发与根因。2.1 将已发布的段落加入故事证据，原先 Gin 在任意最终卡片不是断言时跳过整个作品人物校验。即使旁边一个段落完全有效，已有断言中擅加的人物也会被带进答案和卡片。[发布段落转换](../../apps/agent/src/story-reasoning.ts#L40) · [Gin 人物核验](../../apps/api/internal/handler/reader/story_render.go#L17)
- 复现与影响。用《潮汐邮局》实际发行版的人物名建立三个条目，包含纯段落、引用顺序为段落再断言且擅加守塔人、同样混合引用但出处确实出现船长。旧代码原样返回“守塔人看见阿澪手里的怀表走出一格”。该句会进入 H5 答案卡与 iOS 答案正文。[隔离 PostgreSQL 回归](../../apps/api/internal/handler/reader/story_render_test.go#L22) · [H5 阅读答复](../../apps/web/src/features/worlds/answer-research.tsx#L90) · [iOS 回合解码](../../apps/ios/Folio/Exploration.swift#L67)
- 修复与状态。Gin 逐项核对含断言的答案，每项只使用本项引用的断言和章节段落，错配时从该项第一张断言取用已审核句。纯段落条目和已有出处的人物陈述继续正常显示。用同一测试复现修复前失败，修复后新旧人物测试和十条黄金数据库查询全部通过。纯段落答案的语义仍由独立审稿核验。

```sh
go -C apps/api test ./internal/handler/reader -run 'Test(Rendition|MixedStoryRendition|ExplorationGoldenKnowledge)' -count=1 -v
```

## P1 图检索在 Pi 讲述路径没有触发

- 触发与根因。通用 `get_context` 只有收到查询关键词才展开可见边。初版 2.1 专用路径只传空查询，而收集模型只能调用领域工具，回合中的 `related` 关联卡因此不会来自 Gin 的通用检索。[Gin 查询条件](../../apps/api/internal/service/exploration/knowledge.go#L142) · [Pi 的补查](../../apps/agent/src/exploration.ts#L613)
- 复现与影响。历史火影便当探针仅返回原段和场景，库中已有关系却没有作为关系卡回调。新探针验证一般检索可以召回相关边，旧调用形式仍只取同章资料，无法证明真实读者路径使用了关联。[原便当探针](../../evals/story-fixture/graph-probe/after/naruto-lunch.json) · [图探针数据库验证](../../evals/story-fixture/graph-probe/probe_test.go)
- 修复与状态。Pi 将收集选定的关键词传给 Gin，处理可见边的回调后再交给提纲和讲述。数据库以指定发行版、阅读范围、原文摘要、发布快照和两端可见性约束边。Final1 便当呼应的专用工具已返回正确断言但未形成答案；真实作答仍需与 R04 逐题复核。[领域快照](../../apps/api/internal/repository/queries/story/assertions.queries#L59) · [边两端核验](../../apps/api/internal/service/exploration/story.go#L141)

## P1 复合问的小问被整句包含检查丢弃

- 触发与根因。句号问号切出的大句包含收集模型返回的所有更小字面短语。早期集合把包含关系当成重复，导致同一句的获取、使用和后果被当作一个请求。[小问解析](../../apps/agent/src/story-reasoning.ts#L4) · [Pi 使用实际小问](../../apps/agent/src/exploration.ts#L681)
- 复现与影响。固定 R03“药瓶是如何取得、后来如何使用？”两部分都在同一句。只保留整个问题会降低分别选择行动、用途和缺口证据的能力。Final1 A3 虽非 R03，也出现已回答部分和整问缺口混用的后果。[固定题集](../../evals/story-v2/regression-v21.json)
- 修复与状态。按有效问句边界切分，并接收互不覆盖、确实来自同一原句的子问；角色认知小问仍绑定原视角。集成测试覆盖同一句多问和未经授权的建议短语。仍以原始药瓶回执和补充复杂问对照验证最终作答。[小问回归](../../apps/agent/test/exploration.test.mjs#L806)

## P1 新读者措辞覆盖显式起点

- 触发与根因。旧的新人讲述识别把含“新读者”的请求都限为本章开头两段，忽略“从木桩和便当开始”已经表明所要的故事段。[讲述范围识别](../../apps/api/internal/service/exploration/intent.go#L114) · [开场段落上限](../../apps/api/internal/service/exploration/story_time.go#L106)
- 复现与影响。基线 `naruto-tell` 最终只引用 episode-1/2 并停在禁止喂食，关键的 episode-3 分便当片段因范围拦截未进入。修复后 Final1 真实回调包含断言 19（禁止和分享），答案仍只提木桩并跳到收尾，说明取证已改善而讲述未达标。[基线回执](../../evals/story-v21/baseline/golden.zip) · [Final1 黄金回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final1/golden.zip)
- 修复与状态。分别识别明确开场、未指定起点的新人讲述、明确起点的讲述；前两类仍受开场和读者位置限制。隔离数据库探针同时验证明确木桩起点和 R08 开场边界。原始讲述题的语义与风格仍阻断发布。[隔离回归](../../apps/api/internal/service/exploration/story_test.go#L97)

## P1 跨语言回合可生成 Gin 拒绝的引用集合

- 触发与根因。Pi 允许最多六个原始段落，每项最多六个引用；核验后合并已批准片段和恢复片段又可能增大正文。此前最终回复将所有引用合并发送。Gin 的接收上限是 16 张和 6000 个 Unicode 码点，超过时整轮失败。[段落结构验证](../../apps/agent/src/story-intelligence.ts#L169) · [Gin 结果上限](../../apps/api/internal/handler/reader/exploration_agent.go#L268)
- 复现与影响。相邻测试构造六项、每项六张且互不重复的已审核结构，原始机器可接受 36 张，Gin 入口拒绝。在 v2.1 的多领域、篇章取证和双视角路径中更易逼近此限。最终回执未显示真实题因此失败；复现是确定性的合成输入。
- 修复与状态。选卡预算优先保留主证据，并让小问、角色视角和章节段落共享剩余名额。最后按完整已审核段落校验引用、正文码点及缺口后缀，对旧 checkpoint 不改变提示输入。独立模块四项测试通过。主分支已将预算接到提纲之前，并在回执组装时应用相同上限。单独复核已完成的旧回合与新模式回合。[预算源代码](../../apps/agent/src/story-evidence.ts#L4) · [相邻回归](../../apps/agent/test/story-evidence.test.mjs)

```sh
node --test apps/agent/test/story-evidence.test.mjs
```

## 产品发布判定

Final1 七道原始验收题的回执门 5/7，语义联合 0/7，A4 和 A7 已取证但无引用；A1、A2、A3、A5、A6 都至少漏掉一项原问或混入证据不能支撑的扩展。火影十一道黄金题独立语义六题通过，一题部分通过，四题未通过。尤其需要看有充分回调却回答失败的角色认知、因果、便当呼应，以及两部作品的故事讲述。工程通过项和引用有效性不足以关闭原始产品问题。[独立评分规则](evaluation-method.md) · [回执复现与范围](audit-report.md)

## Final2 复核追加

- 七道用户验收题回执门 4/7，联合通过 0/7。A3 补齐实际带弹药赴约及反事实例子，又把“其他可能”整体列为未知。A4 补齐星际殖民地与赏金行动，用单次追捕推断“能自行认定”的权限。A6 可用沉默与闪回说明本集的孤独感，其余维度仍缺明确边界。[Final2 验收回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final2/acceptance.zip)
- 火影独立语义 8/11 通过，三题部分通过。Naruto-awareness 有角色视角的回答，没答完整宣布的规则。Naruto-payoff 已讲清局部呼应，漏答远期伏笔。Naruto-tell 已保留禁令与分便当，加入固定原段未写的开场铃声，仍不能关闭讲述问题。[Final2 黄金回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final2/golden.zip)
- P1 有效内容因超出单条目帽而整项丢失。Final2 A5 的提纲为同一有效小问提交七项合法候选，该上限为四的校验丢弃整项。A5 和 A7 的来源重选各提交六个真实句子索引，同样触发整项丢弃，两个回合拿到材料却没有公开答案。部分附加遗漏又把出处原词放进要求“题目中原词”的字段，连带影响已通过逐句证据的输出。修复方向是明确限制并保留合格的前缀，忽略无法绑定原问的附加建议，仍严格验证必要动作和逐字出处。用真实返回的七项提纲、六个索引和错放原词的组合做负例。尚待下一轮真实回执复核。[提纲校验](../../apps/agent/src/story-fidelity.ts#L55) · [来源重选校验](../../apps/agent/src/story-intelligence.ts#L228)

## Final3 独立复核

| 原始验收题 | 最新主线基线 | Final1 | Final2 | Final3 | 末轮判据 |
| --- | --- | --- | --- | --- | --- |
| A1 斯派克性格 | 部分 | 部分 | 失败 | 通过 | 回避说明、找安妮与旧账各有具体出处，性格分析标为有据解读。 |
| A2 与杰特的搭档关系 | 通过 | 部分 | 部分 | 部分 | 共同工作和争执直接回答；长期同住的原因或证据边界仍未说明。 |
| A3 赴约及其他选择 | 失败 | 部分 | 部分 | 部分 | 实际带弹药赴约、旧账和录像先后均有依据；末轮没有给出明确假设的另一方案。 |
| A4 星间社会与赏金 | 部分 | 失败 | 部分 | 通过 | 以殖民地和追捕为例，明确执照、报酬及普遍结构缺证。 |
| A5 教堂之前的铺垫 | 失败 | 部分 | 失败 | 通过 | 指明悬赏是陷阱，录像让斯派克得知菲被卷入并前去赴约。 |
| A6 孤独、自由与荒诞 | 部分 | 部分 | 部分 | 部分 | 沉默和闪回的局部证据已用上，将三个观感合并为未知，未解释其中有依据的关联。 |
| A7 为新读者讲述 | 部分 | 失败 | 失败 | 部分 | 追捕与药的冲突形成悬念，随后重复原段并把时间倒回酒吧交易。 |

末轮七题回执门 7/7，联合 3/7。火影十一题回执门 11/11，联合 7/11。后者真正补上便当呼应的远期限制和原始讲述中的便当动作，仍有已答时间线被附上整题部分缺口、选择题错置往事和错误前提题借旁支规则充数的问题。未在所评七问和火影题见作品身份、发行版或可读位置越界，故事时间混用是单独的事实错误。[Final3 黄金回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final3/golden.zip) · [Final3 验收回执](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final3/acceptance.zip)

### P1 额外证明可以给未引用的动作报覆盖

- 触发与影响。独立审稿批准项可以为一个被引用的动作和一个未被引用的动作一起提交逐字出处。逐句校验忽略不在本句引用内的出处，覆盖计算却保留整个证明数组，因此能用旁边的真实卡片给答案没有讲出的必要动作申报覆盖。修订和缺口提示随之被跳过。[核验与覆盖实现](../../apps/agent/src/story-fidelity.ts#L169)
- 复现。从根目录执行 `node --input-type=module`，以两张已审核卡调用 `checkNarrativeFidelity`。A 为“怀表起初只是轻轻一颤”，B 为“结尾指针终于走出一格”。待审句“怀表最初轻颤。”仅引用 A。将 A 和 B 的逐字证明都放入第一句的批准项，然后将要求 B 的提纲动作标为由第一句覆盖。在 `29f6dfa` 得到 `{"kept":[{"type":"fact","text":"怀表最初轻颤。","cardIds":["A"]}],"missing":[],"omitted":[],"valid":true}`。期望保留 A，继续报告 B 遗漏。
- 独立复核要求。在计算覆盖前只保留本句最终引用实际对应的精确证明；若来源恢复因整段照录检查失败，仅保留的已审核句也需要重算遗漏。复用原始怀表回执并添加“同一审批项混入未引用 B”的负例。Final3 是修复前版本的产品证据，需区别后续单测和真实回执。

### P1 读到过的早期认知被塞进较晚抉择

Final3 `naruto-choice` 回合 `550fd532-ac92-41e7-bb2e-4fe8ab1ac5ca` 先说卡卡西已宣布三人不通过以及不得喂食的复考禁令，随即以早一章的断言 13 说“此时鸣人听到的还只是抢铃铛的规则”，没有听到结果。该卡的确曾发生在 `survival-test/episode-3` 两铃场景，不能作为 `kakashis-decision/episode-2` 开始的复考阶段状态。此题虽答对体力与队友两项动机，仍因时点矛盾判部分。邻近负例应禁止旧场景认知冒充本场视角；正例应保留在原场景能够回答的 `naruto-awareness`，并允许显式标明早晚变化的跨章回顾。[证据的时间和位置入口](../../apps/api/internal/service/exploration/story.go#L141) · [回合验证和问答结果](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-v21/final3/golden.zip)

## 最终候选确认轮

- 同样的额外证据复现重跑于 `41428cf`。A 仍保留，B 现在出现在 `omitted[0]`，独立保真和引用预算测试共 15 项通过。新的 `naruto-choice`（`b98fef3c-cb22-4161-b654-7cd6e4c3a03c`）只用复考当章材料，同时答出体力与队友理由。早期鸣人认知进入晚时点的原题不再出现；紧邻的 `naruto-awareness` 仍能用原视角确认尚无结果，但没讲全公布的规则。[覆盖负例](../../apps/agent/test/story-fidelity.test.mjs) · [确认轮黄金回执](../../evals/story-v21/verification/golden.zip)
- 七道原始验收题回执 7/7，语义联合 3/7。A1、A3、A5 通过，A3 首次同时保留带弹药实际赴约和明确标记的不赴约假设。A2 说二人“一同驾驶”而原卡只说共同目标。A4 用紧跟猎人姓名的“两人”承接酒吧卖药行为，出售尝试属于阿西莫夫和卡特琳娜。A6 将观众已知的陷阱说成斯派克已经发现。A7 有逃亡和突围，却用原句拼接，最后没有时间转换便回到开场出发。人物归属和独立讲述维持发布阻断。[确认轮验收回执](../../evals/story-v21/verification/acceptance.zip)
- 火影十一题独立语义六题通过、五题部分通过。便当选择的角色时点修复、虚假影分身契约的克制拒绝与读者开场保留关键动作均得到证实；禁止喂食与通过之间的局部呼应已明确，远期伏笔的边界本轮又丢失。原题照旧保留评分和回执。[确认轮黄金回执](../../evals/story-v21/verification/golden.zip)

### P1 逐句正确的原文摘录仍能改变主语和叙述时序

- 样本一。确认轮 A4（`fe4d06cc-4b3c-4b23-8a04-a646cf2fbaef`）的 `/story/render` 把“斯派克和杰特”放在“两人走进酒吧打算把阿西莫夫身边那批偷来的药卖给酒保”之前。酒吧原段的“两人”本来承接阿西莫夫和卡特琳娜。原句可以核对，当前答案的代词却换了先行词。Gin 逐项核对明确姓名只兜住一部分混合引用情况，纯段落项的代词跨段指向仍须由讲述、审稿和回执验收检查。[Gin 人物核验](../../apps/api/internal/handler/reader/story_render.go#L39) · [确认轮验收回执](../../evals/story-v21/verification/acceptance.zip)
- 样本二。确认轮 `naruto-timeline`（`32e2c36c-a085-4c4c-800b-69c4d301b148`）的 `/story/render` 和 `/story/revise` 都将准备处罚放在通过前。来源重选在“宣布通过”的同一项依次选了 episode-4 的通过句和 episode-3 的“此时卡卡西回到场上”句，最终正文直接承接这两个依据，变成通过后才准备处罚。结尾还把已说明的初次失败标为部分缺口。补救方向是在恢复文本组装后独立核对人称承接、场景顺序以及最终正文与缺口，按原时间线、开场题及多人物相邻例复测。当前真实回执仍失败，保留阻断。[来源恢复和最终缺口组装](../../apps/agent/src/exploration.ts#L737) · [确认轮黄金回执](../../evals/story-v21/verification/golden.zip)

## 最终集成状态

在 `41428cf` 的全套确认中，未引用卡片覆盖、前一章知情状态进入复考的两个复现用例已分别通过；之前章节的原位置正例仍可查到当时知道的铃铛规则。最终 `48204f8` 另修复了无 2.1 协议标志的历史回合首次重放会多开来源审稿的故障。对照使用干净 main 和确认轮各一份真实 Pi 数据库备份，102 个升级前后答复全部一致，新增模型提交为 0。A4 的跨句指代、A6 的读者所知与人物所知、火影时间线的摘录倒序等仍是开放的产品 P1。[分项核验](fix-verification.md) · [最终成绩](final-report.md)
