# Folio 2.1 独立评审发现

Sol-7 从 `origin/main` 的实际祖先 `72149ad` 核对 2.1 差异与未跟踪实现，沿 H5/iOS、Gin、Pi、PostgreSQL 以及取证和发布读模型检查结果。用户原有的媒体与部署配置编辑不属于本次差异。以下分别记录工程复现和产品复核状态。产品状态以原题真实回执及独立语义评分为准。

## P1 叙事遗漏能越过核验或变成整题拒答

- 触发与根因。旧路径只要保留句引用了主卡就能返回。核验报告无效、遗漏项未修复或修订未改善时，有根据的已知动作可能仍被漏掉。2.1 阻止直接返回无效或遗漏的报告，但旧版来源选择一度要求全数命中才保留任何答案，导致真实回合从可用证据退化到通用缺口。[Pi 复核与重选来源](../../apps/agent/src/exploration.ts#L704)
- 复现与影响。历史怀表样本已回调结尾动作，讲述漏写“走出一格”。Final1 的 `naruto-awareness`（`a4d97991-c465-493e-aed6-82d5ac6bce76`）取得 `/assertion/13/as/naruto`，卡片明确说只听到规则、没听到结果，答复仍只称无法确认。因果和便当呼应两题也分别取得断言 16 和 17 后拒答。Final1 七道原始验收题中，A3 保留旧账和录像，仍漏掉带弹药赴约；A7 已回调开场但完全拒答。[图探针原回执](../../evals/story-fixture/graph-probe/after/tidepost-watch.json) · [Final1 黄金回执](../../evals/story-v21/final1/golden.zip) · [Final1 验收回执](../../evals/story-v21/final1/acceptance.zip)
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
- 复现与影响。基线 `naruto-tell` 最终只引用 episode-1/2 并停在禁止喂食，关键的 episode-3 分便当片段因范围拦截未进入。修复后 Final1 真实回调包含断言 19（禁止和分享），答案仍只提木桩并跳到收尾，说明取证已改善而讲述未达标。[基线回执](../../evals/story-v21/baseline/golden.zip) · [Final1 黄金回执](../../evals/story-v21/final1/golden.zip)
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

- 七道用户验收题回执门 4/7，联合通过 0/7。A3 补齐实际带弹药赴约及反事实例子，又把“其他可能”整体列为未知。A4 补齐星际殖民地与赏金行动，用单次追捕推断“能自行认定”的权限。A6 可用沉默与闪回说明本集的孤独感，其余维度仍缺明确边界。[Final2 验收回执](../../evals/story-v21/final2/acceptance.zip)
- 火影独立语义 8/11 通过，三题部分通过。Naruto-awareness 有角色视角的回答，没答完整宣布的规则。Naruto-payoff 已讲清局部呼应，漏答远期伏笔。Naruto-tell 已保留禁令与分便当，加入固定原段未写的开场铃声，仍不能关闭讲述问题。[Final2 黄金回执](../../evals/story-v21/final2/golden.zip)
- P1 有效内容因超出单条目帽而整项丢失。Final2 A5 的提纲为同一有效小问提交七项合法候选，该上限为四的校验丢弃整项。A5 和 A7 的来源重选各提交六个真实句子索引，同样触发整项丢弃，两个回合拿到材料却没有公开答案。部分附加遗漏又把出处原词放进要求“题目中原词”的字段，连带影响已通过逐句证据的输出。修复方向是明确限制并保留合格的前缀，忽略无法绑定原问的附加建议，仍严格验证必要动作和逐字出处。用真实返回的七项提纲、六个索引和错放原词的组合做负例。尚待下一轮真实回执复核。[提纲校验](../../apps/agent/src/story-fidelity.ts#L55) · [来源重选校验](../../apps/agent/src/story-intelligence.ts#L228)
