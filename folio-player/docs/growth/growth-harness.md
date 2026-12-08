# Phase 4 · 增长任务运行手册

2026-11-29，首批三部作品已在本机通过同一个 Agent 完成演练。审核人可以打开回执，按作品查看 `packet.body`（正文）、`reference`、`analysis`、剧透提示、来源、分发链接和完整 SHA-256。三份演练回执的审核与分发记录均为空。正式读者观测尚待采集。[本轮完整稿件与回执](rehearsal-20261129.json)

## 复核与改动范围

媒体任务已在 Agent 的长驻 Harness 注册，通过根会话事务创建任务，SQLite 持久化后由 `resume()` 恢复。分集取证与配置另有专用输入、模型账本及发布条件。增长准备接入长驻 Harness，用独立的任务类型、检查点和按运行身份分开的文档保存稿件、尝试、审核和复盘。原有运营中心心跳读取同一 `/internal/status`，其 `executions.growth` 字段给出正在执行的增长准备任务数；等待人工审核的稿件可按运行编号查阅。正式读者事件仍由 PostgreSQL 持有。本次改动集中在 Agent、可选审核凭据和只读复盘查询。[Agent 入口](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/server.ts) · [增长状态机](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/growth.ts) · [运营中心心跳](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/sync/internal/service/scheduler/heartbeat.go)

| 职责 | 实际执行与产物 |
| --- | --- |
| 选题与计划 | 沿用 Phase 2 已筛选的三个问题、需求证据和分数，按优先级逐部处理。机会是“已有读者讨论且能回到原段的问题”。每部登记一个渠道、一条落点与待验证行为。新问题先更新选题依据，再登记作品与渠道。 |
| 研究 | 并行读取该版本的公开章节与场景，校验场景所属章节、章节反向链接和原段锚点。保存事实文本、两条接口 URL、采集时间、既有需求与官方参考链接。外站讨论与评分沿用上轮取证，本次新采的是站内公开数据。搜索量为未知。 |
| 起草与分发准备 | 用快照事实、编辑预写的解读和渠道模板组合稿件，同时输出 Original、Reference、Analysis、权利复核说明和 CTA。社交渠道链接使用 Phase 1 已支持的 UTM，百度自然落地保留无标记的原段地址。当前用确定性模板，模型调用、token 和模型费用均为零；人工时长未知。 |
| 人工审批与分发 | 正式流程将操作绑定到持有人凭据和完整稿件摘要。审核通过后，由负责人手动发布，再登记实际链接；退稿留存决定，修订开新运行。读者邀请另按 Phase 3 招募稿逐次审核。 |
| 数据复盘 | 对每部作品记录窗口、来源、去重到达会话、随后有效阅读会话、比率与结论。演练只接受内置夹具。正式流程需已有分发回执，再由持有人导入生产只读查询返回的汇总。 |

[选题与编辑证据](priority-works.md) · [内容与渠道实现](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/growth-content.ts) · [首批读者与邀请稿](first-readers-program.md)

## 演练结果

运行 `first-readers-20261129` 使用独立目录下的 `rehearsal.sqlite`，2026-11-29 北京时间 11:26 完成。重启 Agent 并重放同一命令后，任务 ID、稿件摘要、复盘记录均一致。

| 顺序与任务 ID | 送审稿件 | 渠道与落点 | SHA-256 前 12 位 |
| --- | --- | --- | --- |
| 1 · 8 | 章鱼哔终章为何回到文具店 | 百度自然搜索／Folio 章节文案，终章文具店原段 | f0f1496e1c62 |
| 2 · 10 | 卡卡西给三个学生两个铃铛，留下什么难题 | 小红书三张文字卡，第 4 集铃铛原段 | f8f7e03ec25b |
| 3 · 12 | 斯派克在教堂坠落时为何插入闪回 | 知乎回答，第 5 集彩窗原段 | 9bc3db8a00e3 |

**实验结果。** 每部夹具各有 2 个到达会话，1 个随后有效阅读，演算得 50%。重复打开计一次。这只验证计数与结论能生成，三个相同比率均不能用来调整作品排序。正式读者数与渠道转化率未知。本轮发出邀请 0 次、对外发布 0 次。下一轮若有真实到达却少见有效阅读，先比较查询意图和章节首段，再决定是否改稿。百度自然搜索尤其需要结合站长平台的查询和展示判断。

## 运行与恢复

已有本地 Agent 可直接运行第二段命令。独立演练可在仓库根目录另起现有 Agent，并将状态放到专用目录。

```sh
state_dir=$(mktemp -d)
AGENT_DB_PATH="$state_dir/rehearsal.sqlite" AGENT_PORT=48178 node apps/agent/src/server.ts
```

另一个终端运行以下命令。每行输出一部作品的完整回执；相同运行编号可在进程中断后继续。保留状态目录以便恢复。

```sh
node apps/agent/src/growth-rehearsal.ts first-readers-20261129 48178
```

私网接口为 `POST /internal/growth`。所有操作共用 JSON 字段 `mode`、`run`、`work`、`action`。运行身份由模式、运行编号和作品 slug 组成。准备完成时 `state=completed` 表示 Pi 任务已有产物，`workflow=awaiting_review` 表示等待负责人。草稿、证据与成本见 `packet`，历次执行时间、失败原因见 `history`。查找示例如下。

```sh
curl -fsS http://127.0.0.1:48178/internal/growth -H 'Content-Type: application/json' \
  -d '{"mode":"rehearsal","run":"first-readers-20261129","work":"naruto-tv-2002","action":"status"}'
```

| 操作 | 前置条件和追加字段 | 结果 |
| --- | --- | --- |
| prepare / status | 有效作品与运行身份 | prepare 幂等创建或返回已有任务；status 只查已有运行 |
| retry | 最近一轮失败或中止，传数字 taskId | 新尝试沿用运行身份；相同旧 ID 的重复请求返回现有尝试。临时网络错可重试，锚点缺失先修复证据 |
| review | 正式模式，传 digest、reviewer、decision（approved 或 rejected） | 固定该版审核决定和时间；同一决定可重放 |
| distributed | 正式模式，审核已通过，传 digest 和人工发布后的 HTTPS url | 登记回执与时间；同一版本只登记一次 |
| measure | 演练模式只传身份与操作；正式模式使用下述查询输出 | 保存分子、分母、结论和数据来源；空分母输出 null |

**需要负责人配置的项目。** 本机演练不需要账号、DNS 或模型凭据。正式操作需在受保护的 Agent 环境设置 `FOLIO_GROWTH_REVIEW_TOKEN`，只交给负责人，内网客户端使用 Bearer 认证。持有人另需目标渠道的发布权限，以及已有读者库的只读汇总权限。服务端只保存审核人署名；签名归属依赖该凭据的独占保管。保持接口在现有私网。正式上线、发稿与邀请由负责人决定。[配置模板](../../deploy/.env-example)

## 正式复盘与验收

在已登记人工发布的时点之后选一个完整窗口，使用 UTC 毫秒 ISO 时间。用持有人明确选择的生产只读连接执行下列查询，审阅输出的工作、窗口与汇总，再用相同私网接口导入。连接参数由本机 PostgreSQL service 配置管理。查询与 Agent 均无需传递读者标识。演练命令不读取这个连接。

```sh
psql 'service=folio_growth_readonly' -XAt -v ON_ERROR_STOP=1 \
  -v run="$run_id" -v work="$work_slug" -v start="$start_utc" -v end="$end_utc" \
  -f docs/growth/measure-channel.sql > measurement.json
```

分母是同一渠道、作品、目标章节在半开窗口内出现 `chapter_view` 的去重会话。分子要求同一会话同一范围内随后出现 `reading_start`。生产视图只含 `production/reader`；社交渠道还限定 `first-readers` 活动。观察受到同意率及来源可见性影响。多个实验若共享渠道和落点，请错开窗口；百度自然访问和共享 UTM 均不能区分同一窗口内的不同帖子。缺少回执或未能查询写「待观察」，已查询且分母为零的比率写「暂无可计算比例」。汇总导入依赖持有人核对数据库连接和来源，保留原始导出以便复核。[只读查询](measure-channel.sql) · [Phase 1 统计口径](analytics-foundation.md)

本轮通过仓库根检查。专门回归覆盖并发幂等、网络失败、重复重试、SQLite 重开、稿件摘要绑定、审批前分发被拒、冲突审核、演练与正式数据隔离、空分母和复盘重放。隔离 PostgreSQL 17 夹具加入重复浏览、阅读早于到达、仅阅读、其他活动、test 和 agent 流量，查询得到 2 个到达与 1 个随后有效阅读。该 SQL 验收未连接生产读者库。当前等待 Phase 4 验收。[回归测试](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/test/growth.test.mjs)
