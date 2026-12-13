# Ops 上线与旧采集退役

## 上线前核对

1. 逐台记录实际 Compose 项目名、数据卷、现网镜像摘要、来源最后成功时间、运行中的 systemd timer 与 service。保留旧镜像以及仍包含 `apps/sync` 的提交 `fef42b224e651ad7c0497c6e3d06422cb74cac8c`。备份知识库、Ops 库、归档和两站旧订阅库。在隔离环境验证恢复与旧镜像启动。
2. 核对两站的共享内容地址、旧订阅及已授权定稿投递。选择一个在国内公开、可聊且能代表当前版本的分集作为验收样本。记录作品、章节及发布修订，保持作品 UUID、章节地址和归档摘要一致。
3. 核对 Cloudflare Access 的编辑名单。Ops 使用专用显式邮箱组，提前用批准的测试收件地址验证登录、任务深链和投递。没有确认名单时保持邮件关闭。核对所有在播作品的外部 ID，单独列出未绑定作品和积压缺集。

## 部署与验收

先运行 `knowledge migrate`，保留原库项目名和卷。发布独立 `FOLIO_KNOWLEDGE_CONTENT_IMAGE` 后验证两站的旧读路径，再部署 `FOLIO_KNOWLEDGE_OPS_IMAGE`。两站仍需发布包或旧定稿时，可将 `FOLIO_KNOWLEDGE_ADMIN_IMAGE` 指向管理镜像。现有 `FOLIO_KNOWLEDGE_IMAGE` 留给原镜像及回滚。

在 Linux 宿主机通过私有文件配置 `CONTENT_PUBLISH_DATABASE_URL`、`KNOWLEDGE_DISCOVERY_TOKEN` 和 `KNOWLEDGE_EDITOR_TOKEN`。两个高熵令牌必须不同，分别配置到 Ops 服务端。写库账号只授予私有 API 所需的读写权限，迁移角色单独管理。文件路径通过 `KNOWLEDGE_OPS_ENV_FILE` 指定，默认 `.ops.env`。将文件权限设为 0600，限制读取部署环境和容器环境的权限。普通公开内容容器只接收 `CONTENT_DATABASE_URL` 和角色读取令牌。

如需对编辑试演中的提问生成回答，在同一个私有文件配置 `EDITOR_ROLEPLAY_MODEL_BASE_URL`、`EDITOR_ROLEPLAY_MODEL_MODEL` 和对应供应商凭据。未配置模型时仍可查看真实开场、编辑和人工发布。

```sh
docker compose --profile ops up -d ops
curl --fail http://127.0.0.1:4325/healthz
```

容器使用 Linux 宿主机网络，监听地址固定为 `127.0.0.1:4325`。跨主机运行 Ops 时，由部署人员确认只允许 Ops 服务身份访问的私有中继，并从 Ops 设置该地址为 `KNOWLEDGE_OPS_URL`。中继应验证身份，跨主机传输使用 TLS。浏览器和两站公网网关均只接触各自公开接口。

本地 Docker 演练可叠加 `-f compose.yaml -f compose.ops-local.yaml`，将隔离 PostgreSQL 映射到宿主机 `127.0.0.1:15432`。给 Ops 私有环境文件使用相应本机数据库地址。源码运行也支持 Go 进程直接监听本机，运行前迁移隔离库即可。

1. Ops 先设 `OPS_DISCOVERY_MODE=shadow`，让旧采集继续运行。核对报告中的日历前 20 外连载、断集、同日多集、续季、仅有日期、延期、限流和重启。比较外部最新、目录、已发布、可聊和推广状态。首次仅做对账报告，并确认影子运行没有修改来源或发信。
2. 通过指定编辑验证收录、国内播出确认、草稿保存、试演、发布、更正与撤回。试演、草稿、任务状态及推广图需分别验证。装有旧版客户端的两站继续验证原周更接口；国内 API 先发，随后分别灰度 H5 与 iOS。确认撤回时回到上一有效分集，编辑更正维持首次可见顺序。
3. 定时任务正式写入之前约定一个切换窗口。备份当时的来源游标，按下面的人工闸门暂停旧采集并核对在途写入已结束，再启用 `OPS_DISCOVERY_MODE=active`。首批积压使用逐人的汇总，检查重复抓取与重试后每事件每人只有一条通知。
4. 核对在播作品映射覆盖率达到 100%，特殊未绑定作品须在看板显式登记。来源提供可核对播出信息后 1 小时内应出现待办及邮件服务受理回执。发布与撤回后的 5 分钟内，核对刷新后的 H5、iOS 分集、修订和链接。

## 人工退役闸门

兼容新旧采集只用于影子核对。评审批准后，把批准记录编号及验收分集填入下列命令。两个令牌来自本机私有环境。在两个进程所在的宿主机执行，脚本只做读操作。

```sh
python3 apps/admin/ops/verify-handoff.py \
  --approved-change "$APPROVED_CHANGE" \
  --work "$VERIFIED_WORK" --chapter "$VERIFIED_CHAPTER" --revision "$VERIFIED_REVISION"
```

通过校验后，还需核对影子报告、Ops 任务与邮件投递报告、两站快照和备份回执。部署负责人在变更记录确认同意后，在切换窗口主动操作现网。以下旧服务名需按每台机的盘点结果核对。

- 使用保存的旧 Compose 项目及文件逐个停止 `sync`、`legacy-sync`、`sync-media` 中仍运行的采集或制作任务。保留旧项目用于回滚，发布新 Compose 时避免清理孤立容器。保持 PostgreSQL、旧发布包订阅者和公开内容进程继续服务读者。
- 在各自节点暂停 `folio-refresh@inventory.timer`、`folio-refresh@evidence.timer`、`folio-episode-dispatch.timer` 及旧 `folio-episode@research`、`folio-episode@media`，检查计时器触发的在途单元已退出。等 Ops 的生产验收通过后禁用旧计时器，再逐一审核相关 cron、手工脚本及旧供应商中继的使用者。
- 对保留的 `folio-reader-release.timer`，移除已盘点的旧自动授权 drop-in，只交付已明确授权的定稿。其他订阅方继续使用管理镜像的 `knowledge-feed` 和 `reader-release`。留存历史来源、修订、旧任务及投递回执。

## 回退

1. 停止新任务写入，令 Ops 切到 `off`，核对在途任务和邮件回执。记录最后一个来源游标、已发布分集和保存的草稿。已有快照由共享内容进程继续提供。
2. 对需要回退的读者入口，可将国内客户端的最新更新功能按当前发布流程回退，保留旧周更接口。必要时把公开内容镜像切回已验证版本，沿用原只读配置、项目名与归档。若需下线某一公开分集，使用有修订校验的人工撤回，核对两端回落及缓存。
3. 从保存的旧提交与已验证镜像恢复上一套采集进程，确认新端已停止写入。先验收一次隔离复现，再恢复该环境的定时器。保存新增草稿、修订、业务数据与通知账本。确认备份恢复只在隔离环境执行，正式库回退由负责人结合新增写入审批。
