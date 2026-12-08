# Folio

知识在底座验收后，按国内和海外两个渠道发布。两站独立导入、上线和回退，各自管理用户与支付。底座和两站按需升级各自的 Agent 实例。

| 子项目 | 职责 |
| --- | --- |
| [folio-player](folio-player/README.md) | 国内站，以 App 为主。 |
| [folio-writer](folio-writer/README.md) | 海外站，以 H5 为主，负责翻译与审校。 |
| [folio-knowledge](folio-knowledge/README.md) | 生产、验收、归档和发布知识。 |
| [folio-agent](folio-agent/README.md) | 维护共享 Agent 代码与发行版本。 |

每个子项目的 README 有独立构建与运行命令。首次联调从知识底座 README 的《潮汐邮局》示例开始。

[重构架构图](folio-writer/docs/diagrams/story-refactor/index.html) · [Gemini Carbon 设计交接](folio-writer/docs/diagrams/story-refactor/gemini-carbon-prompt.md)
