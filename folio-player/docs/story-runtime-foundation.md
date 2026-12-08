# Story Intelligence Runtime · Phase 1

读者入口支持一个待验收的故事运行时 `foundation-v1`。本地启动 Agent 时设置 `FOLIO_STORY_RUNTIME_VARIANT=foundation-v1`，再从作品探索提交一个新的故事问题即可进入。运行时选择在首次创建 turn 的 Pi 事务内固定。未设置时默认 A；普通资料查询沿用现有探索流程。历史 A–F 和旧协议继续用于恢复和评测对照。[入口](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts) · [Phase 0 审计](story-intelligence-audit/README.md)

## 一轮故事如何执行

| 接口 | 输入、输出与归属 |
| --- | --- |
| 读者请求与 Pi 适配 | Go 绑定读者、版本、阅读位置、历史和工具授权。Node 固定 turn 的请求摘要和首次作品标签、角色名单。Pi adapter 按阶段打开或找回独立 conversation，使用原 requestId 提交生成或复核任务。凭证保留在工具会话。[Pi adapter](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-pi-adapter.ts) |
| PromptCompiler 与 ContextAssembler | 按任务组装理解、规划、创作、修稿和审核所需字段。Foundation 在模型调用前检查任务、角色、作品版本和读者可见证据。写作和审核会话不授予知识写入工具。[编译器](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-prompt-compiler.ts) · [上下文](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-context-assembler.ts) |
| 取证、验证与理解 | retrieval 保存真实工具回执；evidence 检查主证据和分面覆盖，按需补查；understanding 冻结 v2 快照。每条证据保留原文、原作版本、来源名称、链接、原段锚点、断言类型及来源提供的置信度。来源未给出置信度时保存 null。旧 v1 快照按原结构读回。[理解快照](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-understanding-state.ts) · [回执绑定](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-evidence.ts) |
| 推理、规划与成稿 | reasoning、planning、composition 各自拥有阶段输出。规划使用冻结的事件顺序与读者视角。规划被拒后记录原因并返回缺口。状态校验在写检查点前和重放阶段输出时执行。[流水线](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts) · [阶段校验](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-validation.ts) |
| 审核与交付 | 每轮复核绑定实际段落、引用、快照摘要和交付级别。完整或有限正文均要求事实轨及两张叙事票通过；全覆盖和有限交付分开记录。失败原因可从 review 输出的 rounds / failureReasons 复核。Go 再用本回合回执校验引用、角色与 artifact，沿用现有响应契约。[双轨审核](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/story-runtime-review.ts) · [Go 验收](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/handler/reader/exploration_agent.go) |

## 中断、重试和回滚

Foundation 的 Pi 文档键为 `<turnId>/foundation-v1`。v2 检查点绑定任务、输入摘要、重试策略和阶段日志；恢复前核对 SHA-256，逐阶段重新校验。并发写入须扩展相同前缀。旧执行器遇到更新的 v2 日志会停止，随后重接读取最新阶段。最终交付也从已审 journal 重建。同一 turn 修改原问题会触发身份校验。更换工具令牌或刷新显示标签可重接原任务。[阶段契约](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts) · [Pi 文档事务](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pi.ts)

本地撤回候选入口时，移除进程的 `FOLIO_STORY_RUNTIME_VARIANT` 配置并重启即可让后续新回合走 A。已经启动的 foundation 回合依赖支持 v2 的 Agent 继续服务。PG 公开知识、读者协议及迁移均沿用原版本。当前的审核票证明模型及本地校验器对该份草稿的判断；作品理解质量还需同题同资料的真实运行及独立人审。

## 验证入口

在仓库根目录运行以下命令。Agent 测试使用测试模型，覆盖真实 Pi SQLite 的中断、并发重接、重启读回以及读者 HTTP 成功和拒绝路径。最后一条命令只读历史归档，输出逐题兼容结果。

```sh
npm run check --workspace @anime/agent
npm run check:imports
python3 -B -m unittest discover -s evals/story-v2 -p 'test_*.py'
node evals/story-runtime/replay-checkpoints.mjs verify evals/story-runtime/confirmed/D/checkpoints.json.gz
```

2026-12-04 本地验证结果如下。

| 检查 | 实际结果 |
| --- | --- |
| Agent TypeScript 与 Node 测试 | 287 项通过，0 失败、0 跳过。包含新旧回合并发重接、固定配置、输入身份、快照与最终审核绑定、拒稿重放。 |
| PostgreSQL / Go | 临时 PostgreSQL 集群上 8 项定向测试通过，覆盖断言发布、知识范围、读者回合生命周期和同读者多会话。 |
| 离线评测工具 | 11 项单测通过。历史 confirmed/D 的 51 条记录中有 32 条具备可回放的终审检查点，模型调用为 0。 |
| 静态检查 | TypeScript 依赖检查和仓库文档检查通过。 |

质量基准仍以 [Phase 0 的原始回执复算](story-intelligence-audit/evaluation.md) 为准。Phase 1 只交付运行时基础；长期角色记忆、分支事件和场景模拟属于后续阶段。
