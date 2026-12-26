# Folio：以用户结果为中心的测试

依据：[Evgenii Matsiuk, Unit Tests Are Dead. And That's Fine](https://x.com/e_matsyuk/status/2135801619799572710)（2026-12-23；[可读取的原文镜像](https://www.xitter.cf/e_matsyuk/article/2135801619799572710)）。采用其用户旅程、重要模块输入输出契约、确定性检查与可回退发布的方向。文中“AI 几乎不会写错逻辑”是作者的经验判断，不作为删除 Folio 风险测试的依据。

## 四类证据分别回答什么

| 层 | 问题 | 入口 | 可以证明的边界 |
| --- | --- | --- | --- |
| Static | 能构建，类型、SQL 绑定、模块边界和 Go 静态检查是否正确？ | `npm run check:static` | 架构与构建约束，不计作用户旅程 |
| Contract | 权限、隔离、配额、幂等、迁移和发布撤回是否成立？ | `npm run test:contracts` | 真实模块/HTTP/PostgreSQL；外部模型采用固定响应 |
| Journey | 用户实际操作是否完成，失败后能否继续？ | `npm run test:journeys` | 生产 Web 构建的浏览器契约，加真实 Reader API/数据库浏览器旅程 |
| Quality | 角色是否更共情、有趣，证据使用是否可信？ | [Agent staging 评测](../apps/agent/evals/harness/README.md#真实-staging-评测与不可变-artifact) | 使用真实测试模型的 A/B、独立 holdout 与人工抽看；独立于普通 PR |

`npm run check` 依次执行前三层。它不调用生产模型，也不声称角色语义质量已经通过。`npm run test:regression` 保留原完整 Node/Go 回归；迁移期 CI 继续运行，逐项有替代证据后再收敛，不批量删除测试。

## 本地准备与运行

需要 Node 24.13–24.x、Go 1.25+、Python 3、可启动的 Chromium 和**专用测试 PostgreSQL**。数据库测试会创建并清理隔离 schema；不要给它生产数据库 URL。

```sh
npm ci
# 指向已有的专用本地测试数据库和真正的浏览器可执行文件。
export KNOWLEDGE_TEST_DATABASE_URL='postgres://postgres:local-test-only@127.0.0.1:5432/postgres?sslmode=disable'
export CHROME_BIN='/path/to/chromium'
npm run check
```

`check:static` 会先构建 Web 和 Reader relay，供后续旅程使用。只定位一类问题时：

```sh
node tools/quality/go-contracts.mjs --help
node tools/quality/go-contracts.mjs --list
node tools/quality/go-contracts.mjs --dry-run
npm run test:journey:web
npm run test:journey:reader
```

Go 契约入口显式覆盖外部 `-skip` 过滤条件，按 `replies.json` 逐名核对送达子用例的启动和通过事件，拒绝空清单和重复名称。它解析 `go test -json -count=1`。缺数据库、假 Go 命令、不可用浏览器、缺构建、零匹配、跳过、失败或超时都会返回非零状态。`--list` / `--dry-run` 仅展示计划，不是验收结果。新根入口不再把默认 `go test ./...` 的退出码直接视作完整验收。严格拒绝空跑的自动判定覆盖 Go 清单和新增 Web 场景；历史 Node 回归仍使用 Node runner，评审需查看实际执行计数，skip 不计为通过。

## 场景与运行边界

| 场景 | 可观察结果 | 证据与边界 |
| --- | --- | --- |
| WEB-01 | 首页打开进入对应详情，选择本集角色后直接开始聊天 | [Web 浏览器契约](journeys/web/README.md)，真实 production bundle，API 是严格本地 fixture |
| WEB-02 | 剧集状态查询接口 503 后可重试，不误记已看 | 同上，不证明后端真实数据库事务 |
| WEB-03 | 已发布版本变更后恢复到同一集，不掉回首页 | 同上 |
| WEB-04 | 提交前 503 保留输入，重试使用原会话、合法 UUIDv4 和完整原文 | 浏览器比对两次完整写入请求 |
| WEB-05 | 提交后网关 504，重试只展示一条回答，模拟服务只保留一轮 | Go 会话契约另用固定模型和真实数据库验证调用与扣费各一次 |
| Reader 会话与计费 | 看过确认、私有会话、重复请求只扣一次、改版/撤回生效 | 真实 Go 路由、Agent、PostgreSQL；模型与内容源 HTTP fixture |
| Reader 浏览器 | 游客额度/登录恢复、章节恢复、流式回复/回退、已发布媒体展示 | 现有 Go browser tests，真实 API/数据库/Vite 页面；外部执行器固定回复 |
| 发布与撤回 | 发布可读、未登录发布被拒绝且状态不变、修订冲突、撤回后不可读 | [Ops handoff](../apps/ops/tests/README.md)，真实 Ops/Go/BFF/PostgreSQL；两个 API 模式 |
| 国际站/iOS | 多语言 Reader、国际站浏览器与 iOS StoreTests | 保留各自现有 CI；Ops 的 iOS 数据契约不冒充原生 UI 测试 |

Ops 全链路需要其独立依赖和构建：

```sh
npm run install:ops
npm run build:ops
npm run build:reader-api -w @anime/web
npm run test:journey:ops
```

Ops 自建临时 PostgreSQL，邮件、排期和第三方身份服务用本地 fixture。H5 在该场景中验证真实 BFF HTML；iOS 只验证接口数据。不得把它称为全平台真实用户端到端验收。完整慢回归仍可执行 `npm run check:all`。

## 失败证据与评审

CI 即使失败也上传 `.local/quality/`、`.local/test-results/web-journeys/` 和 `apps/ops/.local/journeys/`，保留 7 天。报告包含实际场景和结果；浏览器失败附截图/trace。使用合成账号与临时凭据，不上传生产数据。

评审至少回答：改动对应哪个用户结果；哪条可执行场景能发现回归；用了哪些外部 fixture；哪些环境没验证。不要把更多测试行数、AI 互相认可、静态渲染截图或离线合成质量分数当作额外的发布把握。

## 发布与回退

本次不新增线上开关，不修改发布权限。继续复用实际已有的能力，例如流式回复开关与轮询回退、内容修订/撤回、Harness 候选灰度/回滚。涉及这些行为的变更需要验证关闭/撤回路径。发布时关注失败率、首个可见回复耗时、重复扣费和发布后进站试聊完成情况；这里列的是应观察的指标，不表示所有线上告警已配置。

角色质量评测使用 staging 配置和固定 holdout；不要用生产密钥跑普通 PR，不为了让评测通过改动坏例，亦不要把语义评分接入当前回复拦截。一次离线契约通过仅表示流程守约。
