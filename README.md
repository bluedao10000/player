# Folio

Folio 是具体作品的解读搭子。读者可以从正在看的章节、一个角色或一幕戏发起对话，请 Agent 拆解伏笔和叙事结构、聊人物关系与剧情走向，或在明确标注的同人演绎中和角色对话。回答以已发布资料和读者选择的剧透范围为依据。

知识在底座验收后，按国内和海外两个渠道发布。两站独立导入、上线和回退，各自管理用户与支付。底座和两站按需升级各自的 Agent 实例。

| 子项目 | 职责 |
| --- | --- |
| [folio-player](folio-player/README.md) | 国内站，以 App 为主。 |
| [folio-global-reader](folio-global-reader/README.md) | 海外读者站，提供 H5、Reader API、Cloudflare Worker 与多语言内容。 |
| [folio-knowledge](folio-knowledge/README.md) | 生产、验收、归档和发布知识。 |
| [folio-agent](folio-agent/README.md) | 维护共享 Agent 代码与发行版本。 |

每个子项目的 README 有独立构建与运行命令。首次联调从知识底座 README 的《潮汐邮局》示例开始。

[重构架构图](folio-global-reader/docs/diagrams/story-refactor/index.html) · [Gemini Carbon 设计交接](folio-global-reader/docs/diagrams/story-refactor/gemini-carbon-prompt.md)
