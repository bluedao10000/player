# ADR · 带证据的作品理解

Astra 在 `8d81cdf` 审阅 [缺口矩阵](audit-report.md) 后冻结以下边界。沿用 PostgreSQL、Go/Gin、Pi Durable。作品身份、正文、出场和图片继续由原服务维护。新层读当前发布正文，登记小粒度、有类型的断言和证据，再由独立编辑审核。增量以版本和稳定断言键寻址。

| 边界 | 输入 | 输出与门槛 |
| --- | --- | --- |
| Understand / Go | 已发布作品版本、受限阅读位置、领域及可选角色 | 带事实类型、来源、时间和回跳的卡片。来源变化、错版或未审核则不可见 |
| Reason / Pi | 本回合检索到的角色、行动、规则、关系及关联证据 | 明确事实、已审核解读、可选解释和资料缺口。假设留在当前会话 |
| Narrate / Pi | 通过核验的材料和问题对应的表达模式 | 人物分析、剧情分析、世界导览、场景解读或故事讲述。每项回答保留本轮出处 |
| Memory | 既有 reader/session/turn + SQLite | 同一读者与阅读范围内恢复；旧会话不能充当证据 |

内部回调继承 `POST /internal/exploration/tools` 的单回合凭证。模型提供 tool、query 和必要的角色 slug；作品、版本、章节、场景、段落都由 Gin 解析。新增 get_work_profile、get_character_profile、get_character_state、get_relationship、get_world_knowledge、get_story_events、get_event_causes、get_character_decision、get_narrative_links、get_style_profile；保留原有 search_evidence 和 get_timeline。新卡兼容既有 id/kind/title/text/href/source，可附 assertionType、predicate 和 evidenceIds。私有对话与正式知识没有写入通路。

迁移由单一负责人维护，075 追加，升级时历史记录保持可读，不伪造历史断言。数据服务的候选/审核/发布在隔离库演练。回滚先回退应用到 074 代码并保留新增数据；恢复时重新运行同分支。需要物理撤销时，从变更前备份恢复到新实例并核验原发布指针。发布、在线迁移、权限和作品身份变更均需独立审查。
