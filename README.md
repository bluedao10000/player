# Folio

Folio 是具体作品的解读搭子。读者可以从正在看的章节、一个角色或一幕戏发起对话，请 Agent 拆解伏笔和叙事结构、聊人物关系与剧情走向，或在明确标注的同人演绎中和角色对话。回答以已发布资料和读者选择的剧透范围为依据。

编辑在 Codex 中把最新分集资料整理为剧情走向、点评和角色场景，通过共享内容服务向两站发布。国内和海外各自管理读者账户、订单、会员及会话。已有站点的内容发布副本仍用于站内证据和历史关联，在完成切换验收前保留。底座和两站按需升级各自的 Agent 实例。

| 子项目 | 职责 |
| --- | --- |
| [folio-player](folio-player/README.md) | 国内站，以 App 为主。 |
| [folio-global-reader](folio-global-reader/README.md) | 海外读者站，提供 H5、Reader API、Cloudflare Worker 与多语言内容。 |
| [folio-knowledge](folio-knowledge/README.md) | 采集新番变化，保存分集草稿，向两站发布同一修订。 |
| [folio-agent](folio-agent/README.md) | 维护共享 Agent 代码与发行版本。 |

每个子项目的 README 有独立构建与运行命令。首次联调从知识底座 README 的《潮汐邮局》示例开始。

日常在改动的子项目执行本地检查。需要 GitHub 运行环境时，可手动触发 `folio-player.yml`（`application`、`gateway`、`all`）、`folio-global-reader.yml`，或 `folio-core.yml`（`agent`、`knowledge`、`all`）。

[重构架构图](folio-global-reader/docs/diagrams/story-refactor/index.html) · [Gemini Carbon 设计交接](folio-global-reader/docs/diagrams/story-refactor/gemini-carbon-prompt.md)
