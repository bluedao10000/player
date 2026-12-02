# ADR · 带证据的作品理解

Astra 在 `8d81cdf` 审阅 [缺口矩阵](audit-report.md) 后冻结以下边界。沿用 PostgreSQL、Go/Gin、Pi Durable。作品身份、正文、出场和图片继续由原服务维护。新层读当前发布正文，登记小粒度、有类型的断言和证据，再由独立编辑审核。增量以版本和稳定断言键寻址。

| 边界 | 输入 | 输出与门槛 |
| --- | --- | --- |
| Understand / Go | 已发布作品版本、受限阅读位置、领域及可选角色 | 带事实类型、来源、时间和回跳的卡片。来源变化、错版或未审核则不可见 |
| Reason / Pi | 本回合检索到的角色、行动、规则、关系及关联证据 | 明确事实、已审核解读、可选解释和资料缺口。假设留在当前会话 |
| Narrate / Pi | 通过核验的材料和问题对应的表达模式 | 人物分析、剧情分析、世界导览、场景解读或故事讲述。每项回答保留本轮出处 |
| Memory | 既有 reader/session/turn + SQLite | 同一读者与阅读范围内恢复；旧会话不能充当证据 |

内部回调继承 `POST /internal/exploration/tools` 的单回合凭证。模型提供 tool、query 和必要的角色 slug；作品、版本、章节、场景、段落都由 Gin 解析。新增 get_work_profile、get_character_profile、get_character_state、get_relationship、get_world_knowledge、get_story_events、get_event_causes、get_character_decision、get_narrative_links、get_style_profile；保留原有 search_evidence 和 get_timeline。新卡兼容既有 id/kind/title/text/href/source，可附 assertionType、predicate 和 evidenceIds。私有对话与正式知识没有写入通路。

此外，`get_story_timeline` 读取断言的故事时间、叙事顺序与发行顺序。显式关联返回 `links[].kind`、`targetId` 和 `evidenceId`；读端将两端所需的可见段落归入同一个证据集合。[工具注册](../../apps/agent/src/story-intelligence.ts) · [Gin 生成证据卡](../../apps/api/internal/service/exploration/story.go)

迁移由单一负责人维护，075 追加，升级时历史记录保持可读，不伪造历史断言。数据服务的候选/审核/发布在隔离库演练。回滚先回退应用到 074 代码并保留新增数据；恢复时重新运行同分支。需要物理撤销时，从变更前备份恢复到新实例并核验原发布指针。发布、在线迁移、权限和作品身份变更均需独立审查。

## 服务入口与结果

读者经 `POST /api/v1/reader/exploration/:work` 进入既有私有会话。领域回调接受 `{turnId,tool,query,perspective?,storyAt?}`。Gin 从数据库回合取得真实问题、版本、章节/场景/锚点和知识快照。未授权回调拒绝、错版返回 404、合法范围无资料返回空卡。读写隔离依赖 Gin 的正式只读事务与数据服务的独立生产入口。模型没有业务数据库凭据。

返回 `{cards:[{id,kind,title,text,href,source,assertionType,predicate,domain,subject,object?,evidenceIds,confidence,storyFrom?,storyTo?,narrativeOrder?,releaseOrder?,perspective?,knowledgeScope?,links?}]}`。角色视角与旁观者判断各有独立卡 ID。受控领域每次至多 12 条。每个陈述及其关联端点重新接受可见性检查；来源摘要变化即收紧。可提交卡回跳的 UI 显示“剧情事实”或“作品解读”。

当前查询按版本/领域选取稳定键的可见修订，在 Go 中组合证据、实体与时间条件。代表作规模的结果见评测；大规模全库的延迟与索引选择仍需真实分布来验证。结构化知识从目标读库的已发布段落提议/复核/发布。分库部署已有的 episode-release 包搬运正文与媒体，目标库需根据本地版本与真实证据绑定新断言。两库 version_id 各自分配。

## 三轮真实问答后的架构复评

第二、三轮各有 16/34 道同时满足引用与语义门槛。回调通过从 22/34 提升到 26/34，但新增可用的卡片没有带来同等数量的完整答案。第三轮针对《星际牛仔》的赴约问题，原文记载了行动，Pi 却将这一部分判成未知。《潮汐邮局》的开放问题通过模型审稿后，引入了现有文本无法支持的免贴邮票规则。这两类错误分别发生在证据整理与讲述两个环节。[逐题判定](../../evals/story-v2/round-3-review.json) · [七道原题判定](../../evals/story-v2/acceptance-round-3-review.json)

下一版的首个可验证改动应当是让推理阶段输出分项证据。以人物抉择为例，分别列出已知行动、可证目标、推断动机和反事实的证据及缺口。已有行动截取可见原文核对，悬而未决的动机只影响同一分项。涉及伏笔时分别核对早期线索、后续变化及显式连接，保留允许讲述的局部观察。讲述阶段可调整节奏与顺序，问句中关于规则、身份及因果的前提也要逐项核验。

在三部样板的其他公开章节保留未参与开发的读者题，分别评阅分项覆盖、是否改写事实，以及听完是否愿意继续读。章节量继续增长前，优先检查资料明明存在而答不出来的题。作品级风格、完整角色成长与跨章剧情弧需要独立编辑选择并审核跨章依据。此次工程验收和产品签署分别见[总报告](final-report.md)。
