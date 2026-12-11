# 在 Codex 编辑和发布一集

## 四项职责

| 谁在操作 | 可写入的位置 | 谁能看见 |
| --- | --- | --- |
| sync | 来源抓取记录及变化 | 编辑。抓取成功不会发布任何正文 |
| 编辑通过 Codex 调用 `knowledge-content` | 知识库的草稿和发布修订 | 草稿只供编辑取回或试演 |
| 共享内容服务 | 只读。通过独立数据库凭据读取发布数据 | 两站共用公开正文。角色演出材料仅交给带服务令牌的业务 API |
| 国内和海外业务 API | 各自的站内库 | 会话绑定本站读者、作品分集、角色场景和内容修订。账户、订单和对话不跨站 |

## 更新来源

`knowledge-sync -once` 抓取当次资料，常驻模式每 30 分钟执行。可用 `FOLIO_FOLLOW_SUBJECTS` 指定要追踪的 Bangumi subject ID。`knowledge-content changes --after ID` 支持分页，可按 RFC3339 时间或作品过滤。相同内容不重复生成变化，来源冲突分别保留。遇到抓取故障，先查看来源最后成功时间。旧制作任务需要显式使用 `-legacy` 或现有制作专用命令。

如果抓到的作品或新一集尚未进入旧目录，先按[采集条目编辑发行](采集条目编辑发行.md)绑定来源、准备阅读正文，再发第一版。

## 编辑一集

从 `folio-knowledge/apps/api` 运行 `go build -o /tmp/knowledge-content ./cmd/knowledge-content`，也可以使用工程镜像内同名命令。把编辑库连接放在私有环境变量 `CONTENT_PUBLISH_DATABASE_URL`。Codex 只需调用命令，编辑无需再登录网页。以下以《星际牛仔》第一集为例，修订号从命令输出读取。

```sh
tool=/tmp/knowledge-content
work=cowboy-bebop-tv
chapter=asteroid-blues
"$tool" draft-save "$work" "$chapter" 0 ./cmd/knowledge-content/testdata/bebop-episode-1.json
"$tool" draft-show "$work" "$chapter"
"$tool" preview "$work" "$chapter"
"$tool" episode-publish "$work" "$chapter" 1
"$tool" history "$work" "$chapter"
```

换一个 Codex 对话可用 `drafts` 列出稿件，再用 `draft-show` 取回。更正时从当前草稿修订开始保存，调用 `episode-correct WORK CHAPTER BASE DRAFT`。BASE 是当前已发布分集修订，DRAFT 是要发布的草稿修订。需要撤回时调用 `episode-withdraw WORK CHAPTER BASE`。使用旧修订操作发生冲突时，先取回当前内容并展示差异，再根据编辑原意修改。保留同一个章节 slug 和旧发布记录。

## 部署边界

共享内容进程使用独立只读数据库连接 `CONTENT_DATABASE_URL`。两站 Go API 的 `CONTENT_API_URL` 指向这个服务。三处的 `CONTENT_ROLEPLAY_TOKEN` 从私有配置注入。只在服务之间传递，不进入 H5、Worker 公共变量或 App 安装包。部署跨主机时使用受保护的网络和 HTTPS。旧作品链接仍可访问；未发布角色材料的章节保持原有阅读体验。

上线与开发分开。先在隔离库验证抓取、草稿恢复、同一角色连续四轮、跨站隔离、更正及撤回，再决定内容读流量何时切换。已安装的旧工作台和旧制作计时器要在实际切换时另外下线；源码删除不会停止远端进程。

## 复现双站验收

本地安装 Go 和 PostgreSQL 17，将 `initdb`、`pg_ctl`、`createdb` 和 `psql` 加入 PATH。在仓库根目录执行下列命令。脚本创建、关闭并清理自己的临时集群，无需提供线上凭据。它验证匿名周更、两站独立登录态和观看记录、更正后旧会话拒绝生成、撤回后的旧章节链接，以及分集 API 的本机 p95。在两站分别运行 `npm run build:reader-api -w @anime/web` 构建 Node 读者服务后，可追加 `--web` 验证真实 HTML 服务。

```sh
python3 folio-knowledge/tests/episode_workflow.py
```
