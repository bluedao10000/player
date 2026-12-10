# 私人故事分支 API

读者通过现有登录凭据访问 `/api/v1/reader/exploration/{work}/branches`。下表的路径相对于此地址，每个请求都带 `?session=<探索会话 UUID>`。客户端生成的分支和请求 ID 使用 UUID v4。创建根分支时绑定当前已发布作品版本，子分支继承父版本。状态归当前读者、作品版本、会话及分支所有。

| 方法和路径 | 输入 | 响应 |
|---|---|---|
| GET / | 无 | `{branches:[{id,version,revision,parentId?,parentRevision?}]}` |
| POST / | `{id}` 创建根分支，`{id,parentId,parentRevision}` 从不可变检查点分叉 | `{branch,state}`；新分支起始 revision 0 |
| GET /{branch} | 无 | 恢复该分支最新的 `{branch,state}` |
| GET /{branch}/compare | 另带 `other=<分支 UUID>` | `{left,right,differences:[{path,before,after}]}`；两边必须属于同一作品版本和会话 |
| POST /{branch}/rollback | `{id:新分支 UUID,revision:已存在的检查点}` | 从该检查点恢复到新分支，保留两条历史 |
| POST /{branch}/turns | `{id,expectedRevision,question,sourceTurnId}`；来源 ID 是已完成且带证据的探索回合在读者 API 中的 id | 首次入队返回 202 与 `{pending:true,id}`；原请求轮询，完成返回 `{branch,state,turn}` |
| GET /{branch}/turns | 无 | `{turns:[...]}`；含分叉点之前继承的创作和记忆事件，各自保留来源 branchId、revision |
| GET /{branch}/memories | 可选 scope、subject、q | character/session/user 返回当前分支的 `{memories:[...]}`；空 scope 搜索这三种作用域 |
| GET /{branch}/memories | `scope=work&sourceTurnId=...` 或 `scope=raw` | 前者读取该读者实际看到的已发布资料卡（可加 q）。后者返回同作品版本/会话的探索原始问答以及本分支祖先链的创作和记忆日志 |
| POST /{branch}/memories | 带来源锚点的记忆命令，见下文 | 原子写入一次，返回 `{branch,state,turn}` |
| GET /{branch}/memories/{memoryId}/history | 无 | 回溯该分支及其可见祖先上的历次记忆操作，包含原文、来源回合和修订号。遗忘后的记忆仍可按此接口审计 |

同一个提交可以在刷新或断线后用原 ID 和相同参数重接。一个分支同时接收一个待办创作请求；并发修改、错误预期 revision 或重用不同参数的 ID 均返回 409。无法访问的分支或来源回合返回 404。审核或归约失败返回 422。同一轮询键可查看私有 `diagnostic.stage` 和 `diagnostic.issues`；正文、证据和状态均以实际通过时的事务提交为准。HTTP 请求可独立结束，Go worker 从 PostgreSQL 领取带租约的任务，进程重启后可用同一 Agent 请求身份恢复。

## 剧情、记忆与来源

创作请求通过 sourceTurnId 绑定同一所有者、作品版本、会话中已完成的探索回合。Go 只转发其可用的库内资料，外部网页资料留在探索回合。TS 生成并审核场景后的 Finalize Turn 包括下列字段。

| 字段 | 归约与验证 |
|---|---|
| events | 非空事件按场景原文取证 |
| stateChanges | `{subject,key,before,after}`；subject 为角色或 world。before 必须与分支此前状态一致，首次写入用空串 |
| relationshipChanges | `{from,to,key,before,after}` 描述有方向的双方关系。检查角色范围、方向和旧值 |
| memories | 原文锚点、作用域、所有者和相关记忆 ID；新角色须在场景出现或来自已知角色 |
| unresolvedQuestions | 当前仍待解决的问题列表 |
| evidenceReferences | 进入本次生成且有来源的资料卡 ID |

记忆命令包含 `id`、`expectedRevision`、`sourceTurnId` 和 `memory`。memory 含 `id,scope,subject,text,quote,action,related`。支持 memorize、revise、associate、consolidate、forget。associate 至少有一个既有同作用域、同所有者的关联记忆。consolidate 至少有两个。forget 从当前读取投影移除，保留旧检查点和事件。相同请求 ID 可安全重试。

- user 记忆以 `subject:"user"` 和 `originalText` 显式记录读者原话。
- session 记忆以 `subject:"session"` 记录分支中的创作经历。
- character 记忆以角色为 subject。session 与 character 通过 `sourceCardId`，或通过 `anchorBranchId + anchorSceneId` 引用可见祖先的已提交创作正文。后者必须指回相同 sourceTurnId。
- quote 必须是相应原文的连续子串，text 必须出现在 quote 中。自动提取的角色与会话记忆也遵循同一语义检查。分支记忆不能回写共享作品事实。

下例在已有可信探索回合上记录读者创作约定。

```json
{
  "id":"11111111-1111-4111-8111-111111111111",
  "expectedRevision":0,
  "sourceTurnId":"22222222-2222-4222-8222-222222222222",
  "originalText":"我希望这条分支保持轻松。",
  "memory":{"id":"tone","scope":"user","subject":"user","text":"保持轻松","quote":"我希望这条分支保持轻松。","action":"memorize","related":[]}
}
```

PostgreSQL 在同一事务中保留请求原文、已审场景、Finalization、归约后的快照，并推进分支头。严格校验通过的正文与模型失败诊断归不同表；Pi SQLite 持久化模型执行。迁移按顺序应用 077、078 和 079。已提交理解投影随当前版本和祖先检查点保存，内部请求携带前驱，读者响应仅返回剧情状态。[分支与任务](../database/migrations/077_story_branches.sql) · [记忆与回执](../database/migrations/078_story_memory_and_receipts.sql) · [理解检查点](../database/migrations/079_story_understanding_checkpoint.sql) · [Gin 入口](../apps/api/internal/handler/reader/story_branches.go) · [数据库集成测试](../apps/api/internal/handler/reader/story_branches_test.go)
