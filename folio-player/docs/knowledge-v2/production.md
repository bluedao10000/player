# 断言生产、审核与回溯

Go 解析当前版本已发布的章节，为每段返回 `work`、`version`、`chapter`、`key`、`text`、`source`、`href` 和 `digest`。同一套查询可处理原创基础段落和有审核来源的扩展章节。指纹为小写十六进制 SHA-256，输入依次是 UTF-8 段落、一个零字节、UTF-8 来源。每个引用须完整复制章节、键与摘要。[来源解析](../../apps/api/internal/service/story/sources.go)

在已配置的本地库导出段落；将结果交给已有内容模型执行器；保存输出供重试。下例的输入是潮汐邮局第一章；输出是一项提议，审核人需要逐条打开依据，判断是否确有记载。命令在仓库根目录执行，两个 JSON 文件放在操作者私有工作目录。

```sh
go -C apps/admin run ./cmd/knowledge story-sources tidepost night-courier > /tmp/folio-story-sources.json
node apps/agent/src/story-extract-cli.ts character mio decision.action mio-letter < /tmp/folio-story-sources.json > /tmp/folio-story-candidate.json
go -C apps/admin run ./cmd/knowledge story-propose < /tmp/folio-story-candidate.json
```

提取时使用既有的内容模型配置和 `AGENT_DB_PATH` 目录，实际调用按原有模型用量 outbox 记录。提取器以模型名称、提示版本、目标和段落指纹对应的输入生成固定 Pi requestId，同输入恢复同一步。新集与来源变化生成新的提取输入。跨章提取可传入由同一作品版本的来源数组合并而成的 JSON。模型仅选择输入段落的编号。Go 在提议、核验和发布时检查正式库的当前资料。来源不足时不生成候选。编辑也可以按同一契约编写候选。[Pi 提取入口](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-extract-cli.ts) · [类型和入参](../../apps/api/internal/service/story/assertion.go)

提议成功返回数值 ID。人工审核前读取该版本的 `story_revision_details.payload` 及提议人、审核记录，按引用对照原段落。检查角色获知与观众揭晓、显式因果、关系触发事件、作品级风格是否有足够多的独立场景。使用独立的操作系统账户运行 `story-verify ID '理由'`。同一操作账户提交与审核会被拒绝。授权发布人运行 `story-publish ID`。编辑可通过 `story-reject ID '理由'` 退回候选。CLI 只面向有对应数据服务权限的操作人员。运行环境须给提议与审核人员配置不同的账户，保留可追溯的身份。[CLI](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/sync/cmd/knowledge/story.go)

| 情况 | 行为 |
| --- | --- |
| 同版本、稳定键与内容指纹相同 | 提议重试返回原 ID。已退回的原样输入需要调整 |
| 同一键有冲突候选 | 提示先审核或退回原候选。并行写入按键在事务内串行 |
| 修改已发布条目 | 新候选显式提供当前 ID 的 `supersedes`，保持领域、主体、谓词与客体身份一致 |
| 风格与资料范围 | 章节用章节 slug，场景用有依据的场景 slug，角色语言习惯用该角色 slug 及 `speech` 或 `speech.*`。以作品 slug 或 `work` 标记整体风格时至少要有两个章节的代表性证据，再由审核人判断代表性 |
| 输入边界 | 一项陈述最多 1,200 个字符、8 个支持段落、24 项人物认知；导入 JSON 上限 64 KiB |
| 角色何时获知 | `awareness[角色]` 锚定能证实角色获知的公开段落，`awarenessStoryFrom[角色]` 可额外给出故事时间坐标。没有该角色获知引文时提交时间会被拒绝；未知时间留空 |
| 已审核的叙事边 | `links` 中每项含 `kind`、目标断言稳定 `key` 与修订 `id`、本断言支持该边的 `evidence`。允许 cause、effect、setup、payoff、trigger；指向同版已发布的事件或叙事条目。一条断言最多 8 条边。目标修订失效、其引用发生变化或揭晓位置超出阅读范围时，读端隐藏依赖该边的陈述 |
| 假设、读者理论、AI 创作 | 独立标记的候选不允许核验或发布；读者私有对话没有生产写入接口 |
| 提交后原证据变化 | 核验或发布拦截失效的证据、观众揭晓、角色认知定位。读端也会重新核对 |
| 已发布条目被替换 | 保留两个修订、全部引用及提议/审核/发布时间。新回合用其 PostgreSQL 快照选取当时可见的修订 |

数据库迁移追加 075。旧探索回合的快照为空，新回合在入库时固定快照。已发布作品和查询入口没有数据回填；同一作品版本可以继续累积新集。[迁移](../../database/migrations/075_story_assertions.sql) · [生产事务](../../apps/api/internal/service/story/pipeline.go) · [隔离库回归](../../apps/api/internal/service/story/pipeline_test.go)
