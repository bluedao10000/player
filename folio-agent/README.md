# folio-agent · 共享 Agent

国内站、海外站和知识底座分别运行自己的实例。此仓库维护 TypeScript 运行时和不依赖数据库的 Go 探索编排。作品检索、读者记忆、授权和消费回执由调用站点注入。

## 构建和验证

使用 Node 24.13+ 的 24.x 版本、Go 1.25 和 Docker。macOS 已安装 libvips 时可以设置 `SHARP_IGNORE_GLOBAL_LIBVIPS=1` 使用 sharp 的预编译二进制。

```sh
npm ci
npm run check
go -C go test ./...
docker build -f apps/agent/Dockerfile -t folio-agent:0.1.0 .
```

`FOLIO_AGENT_PROFILE=reader` 提供读者故事场景、健康检查、状态与模型用量接口。`producer` 在知识底座网络内运行旧分集制作及媒体任务。为每个实例分配单独的 `AGENT_DB_PATH`、模型凭据、读者调用令牌及预算。采集新番的 sync 独立运行。

## 向站点发版

站点的 Compose 通过 `FOLIO_AGENT_IMAGE` 选择镜像。本站 Go API 编译时使用项目内的 `apps/api/third_party/folio-agent`，开发脚本和离线评测使用 `vendor/` 中固定的 npm 包。它们都是此仓库的发行副本。

```sh
npm run release -- /path/to/station/vendor
./tools/release-go.sh /path/to/station/apps/api/third_party/folio-agent
```

升级时为包与镜像分配新版本，在所选站点更新 package.json、package-lock.json、Go 依赖版本和镜像标签。其他站点可以继续使用之前的版本。

## 角色对话与作品伴读

国内和海外 API 各自使用站内固定的 Go 源码副本。站点在一个冻结的知识版本内选取章节、段落和对话历史。章节提问使用截至当前章节的已发布资料。作品总览可使用全部已发布章节的普通情节，核心谜底仍按当前章节与追问范围单独控制。引用编号只绑定当前轮的已发布段落。历史只帮助理解当前提问，追问会过滤同一会话里已问过的问题。

知识仍由 folio-knowledge 发布并导入各站读库。读者会话、权益和计费仍由各站管理。角色对话在站点 Go API 内运行，编辑试聊调用同一 Go 模块。npm 包 0.2.0 移除了旧工作台专属接口。旧作品伴读继续提供；角色模式单独绑定人物、场景和已看的分集。详见[多轮盲测](evals/role-dialogue/README.md)。

## 对话记忆

参考 Anthropic 的 [The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory)，保留原始记录，每轮从当前可见的记录中选取少量原话。所有检索都在进程内完成，无额外模型调用或持久化副本。重新打开同一会话可继续使用原记录。新会话不会继承其他会话的对白。

| 场景 | 历史来源 | 送入模型的内容 |
| --- | --- | --- |
| 角色对话 | 当前场景已接受的发言，重抽时只读目标之前的记录 | 最近最多 24 个完整来回，双方正文合计最多 6,000 字。可额外带上最近一次明确的称呼要求和至多两句相关读者原话 |
| 作品伴读 | 两站各自查询同一读者、作品、会话、版本和资料包内最近 32 条符合进度与剧透条件的已完成记录，再按本轮可见性筛选 | 最近 4 轮及至多 2 条相关旧问题，历史正文合计最多 2,560 字。旧问题不能授权揭谜、发起外搜或提供引用 |
| 私有同人 | 站点提供的当前分支快照，保留原文锚点、来源轮次及证据编号 | 用户、会话、角色分别默认最多 8 条、8 KiB。人物决策只读本人记忆。直接命中可带出同一归属的一层关联，跳过缺失和越界链接 |

角色与伴读对较早的原话按相邻中日韩字符、完整单词匹配。相同分数优先较新的内容，按原顺序展示。单句超过 160 个字符时整句跳过，避免把更正截成相反的意思。称呼识别限于明确的短句。换种说法、隐含指代或更复杂的纠正可能漏召回。

例如读者先说「船票夹在蓝色的书里」，隔了 24 轮又问「船票放哪儿了」。模型可以看到这句原话，不能把当时角色即兴编的回答当作原作证据。相关测试在 `go/roleplay/memory_test.go`、`go/exploration/memory_test.go`、`go/internal/recall/reader_test.go` 和 `apps/agent/test/original-scene.test.mjs`，检查实际请求内容与隔离边界。回复质量仍需用真实模型评估。
