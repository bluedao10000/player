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

## 角色对话与作品伴读 v0.2.0

国内和海外 API 固定使用 v0.2.0 的源码发行副本。站点在一个冻结的知识版本内选取章节、段落和对话历史。章节提问使用截至当前章节的已发布资料。作品总览可使用全部已发布章节的普通情节，核心谜底仍按当前章节与追问范围单独控制。引用编号只绑定当前轮的已发布段落。历史只帮助理解当前提问，追问会过滤同一会话里已问过的问题。

知识仍由 folio-knowledge 发布并导入各站读库。读者会话、权益和计费仍由各站管理。角色对话在站点 Go API 内运行，编辑试聊调用同一 Go 模块。npm 包 0.2.0 移除了旧工作台专属接口。旧作品伴读继续提供；角色模式单独绑定人物、场景和已看的分集。详见[多轮盲测](evals/role-dialogue/README.md)。
