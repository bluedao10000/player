# Folio 时光 · 视觉运营工作台

从当集人物冲突出发，创作一张 3:4 主海报和一张角色试聊图。附上短文案和专属深链，在视觉图库比较每版海报带来的开聊率。

## 来源与依赖

从 [bluedao10000/folio-ops 的 main 快照](https://github.com/bluedao10000/folio-ops/tree/0aad3142275affc3dc4d80919aab3e8832ba8089) 迁入应用、启动器和使用说明，保留 [MIT 许可](../../LICENSE) 和 [Beautiful UI 许可](docs/beautiful-ui.LICENSE)。原仓库保留用于回退。迁入版本沿用 Next standalone 和 Pi 1.10.0，使用 apps/ops 自己的 package-lock.json 与 node_modules，避免改变 Agent 和 Web 的依赖。

## 追更与站内发布

[接管与回滚手册](docs/DISCOVERY_HANDOFF.md) 说明如何开启追更。Ops 定时对账已收录作品的正片、发现热门候选并通知显式白名单。编辑从邮件进入简报，核实来源、领取草稿、预览后确认发布，H5 和 iOS 共用最新可聊列表。手动编辑可独立完成。发布后按需继续做推广，已收录、站内发布和外站投递各自记录。

## Harness 灰度与回滚

自动回滚的 HTTP 请求和 `harness-release.ts auto-rollback` 的观测文件必须带 `expectedVersion`。采样时读取 `/api/harness/release/status` 对应任务指针的 `version`，用同一版本上报和重试。缺失版本返回 400，版本过期返回 409。过期后丢弃旧数据，重新采样。内置控制器会传入对应版本，外接监控需同步更新。

切换候选时，工作台保存上一版本的运行 ID、灰度状态、流量比例和回滚阈值。调整同一运行的比例不会覆盖这份记录。例如，从 A 的 10% 切换到 B 的 25%，再把 B 提到 50%，此时手动或自动回滚都会恢复 A 的 10% 和原阈值。A 继续接受监控，若再次触发回滚便退回基线。回滚动作和实际恢复的比例可在审计记录中核对。监控与快照说明见 [Harness 运维手册](../agent/tools/harness/README.md)。

升级先用迁移账号在 `apps/ops` 运行 `npm run migrate`，再更新工作台和 Harness 控制器。迁移 009 保留正常灰度和全量指针，将旧版仍在放量但已标记为 `rolled_back` 的候选退回基线并记录审计。若回滚时上一版本的流量信息缺失、无效或与运行 ID 不符，系统也会退回基线。用 `node --import tsx --test tests/harness.test.ts` 可在临时 PostgreSQL 上验证这些路径。

## 一键体验

使用 Node 24.13+（24.x）、npm 11 和普通系统用户。在仓库根目录运行

```sh
npm run dev:ops
```

首次启动安装依赖、创建本地 PostgreSQL 17、执行迁移、加载一条昨日样例并启动 Next。打开 [本机工作台](http://127.0.0.1:3000)。Linux x64 自动使用随依赖安装的无头 Chromium。macOS 可直接使用已安装的 Chrome，其他环境用 CHROMIUM_PATH 指向浏览器。渲染环境需要中文字体。演示数据保存在 apps/ops/.local/demo，按 Ctrl+C 关闭。

如果安装 sharp 时提示 `Please add node-addon-api`，在仓库根目录重新运行 `npm run install:ops`。启动器会重新安装未完成的依赖，并优先使用对应平台的预编译包。无需删除演示数据或卸载系统的 libvips。

**演示模式使用真实 Pi 会话、PostgreSQL、浏览器截图和 ZIP 导出。** 推理、海报、剧情、角色回复和历史数据均用本地样例，无需模型密钥。

1. 从简报点选剧集，或在输入框键入 `@猫猫`。在输入框底部分别选择文本模型、图片模型和构图，发送「画一张夜宴海报」，也可用 `/pack`。
2. 点击双图看原图，选中短文案润色，用快捷动作或 `/edit` 精修。用当前模型同题重出，会保留原稿和独立的转化数据。
3. 直接导出双图 ZIP、定稿或登记外站发布链接。工作台不会代发。输入 `/gallery` 或 `/assets` 查看 3:4 海报墙，右上角可切换紧凑列表。
4. 用 `/funnel` 复盘点击、首轮、两轮和注册认领。没有回流数据时不估算转化率。

## 接入统一 API

`CONTENT_API_URL` 指向读者 API，`KNOWLEDGE_OPS_URL` 指向同一 API 进程的独立私有监听。设置 `FOLIO_OPS_READ_MODE=api` 后，工作台从私有接口读取发布记录与已发布的角色稿，无需直接访问内容库。应用数据库、原图与批处理仍归工作台管理。[联调手册](docs/INTEGRATIONS.md) 说明访问权限和回退方式。

## 模型网关

正式工作台可通过[广州私网 Agent](docs/AGENT_GATEWAY.md)访问硅谷 Magpie。工作台只配置 Agent 根地址和独立运营令牌，供应商凭据留在硅谷。依赖 R2 签名直传的旧版编辑部任务单独部署，避免重复调度。

## Cloudflare 上线

按 [Cloudflare Containers 部署手册](docs/CLOUDFLARE_DEPLOY.md) 准备 Access、私有 R2、Hyperdrive 和托管 PostgreSQL，再部署 Worker 与容器。生产容器无持久磁盘依赖。旧版升级请先备份数据，运行迁移并复制原图到私有桶。接入分集、角色试演和读者站指标请看 [联调手册](docs/INTEGRATIONS.md)。

## 验证

完整检查还需要 Python 3 和根目录 `go.mod` 所指定的 Go 工具链。测试会在临时目录中生成离线评测样例，退出时清理。

```sh
npm run install:ops
npm run check:ops
```

依次执行前后端与 Worker 类型检查、Wrangler 试打包、自动化测试、Next 生产构建、镜像文件结构和 standalone 实跑、浏览器联调及 Git 暂存区全量脱敏检查。测试用临时 PostgreSQL，无需线上密钥。浏览器截图保存在本地 apps/ops/.local/browser。Docker 实构建命令见部署手册。

完成上述验证后，在根目录执行以下命令联调采集、编辑、发布和撤回。使用隔离测试库，分别覆盖独立内容服务和统一 API。

```sh
npm ci
npm run build:reader-api -w @anime/web
npm run test:ops-handoff
```

根目录可用 `git config --local core.hooksPath .githooks` 启用提交检查。提交前执行 `python3 tools/check_public_repository.py --index`，提交后执行 `python3 tools/check_public_repository.py --tree HEAD`。凭据、部署地址和真实运营素材只保留在私有环境。

[架构与分工](docs/ARCHITECTURE.md) · [共享类型](src/contracts/ops-types.ts) · [数据库迁移](database/migrations/001_growth_ops.sql) · [Beautiful UI 许可](docs/beautiful-ui.LICENSE)
