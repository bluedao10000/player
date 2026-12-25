# Folio Ops v2

以 3:4 海报为主，配一张角色试聊截图、短标题和一至四句引子。本轮文本与图片模型分别固定，工具续调用沿用相同选择。创作室开放五个业务工具，显式命令保留原有用途。`/assets` 和 `/gallery` 都打开图库。四种构图、短文案和投递包结构见 `src/contracts/ops-types.ts`。

## 请求边界

- `GET /api/models` 通过编辑身份校验后返回文本和图片选项及默认值。服务端缓存 60 秒，`?refresh=1` 主动刷新。聊天框随请求提交 `models.text` 与 `models.image`，服务端在创建会话前按类型校验两条路由。
- `GET /api/brief` 返回 Brief，`POST /api/chat` 接受 ChatRequest，按 session、tool / text_delta / artifact、error（如有）、done 顺序发送 SSE。自由输入交给 Pi 选择工具。新草稿可立即导出。改图或同题重出派生新包，保留原稿和原有追踪统计。
- `POST /api/packs` 接受 `{changes: PackChange[]}`，返回 `{packs: Pack[]}`。用户直接点击定稿或登记链接，Pi 的建议只生成 pack_action，点击后才提交。事务按 ID 排序锁行并检查版本。草稿可直接变为 APPROVED、PUBLISHED 或 ARCHIVED。登记发布需要外站链接，不代发。
- `GET /api/media/{uuid}` 返回 PNG。容器通过 aws4fetch 访问 R2 私有桶，边缘经同一身份校验后按 `media/{uuid}.png` 从绑定读取。仅隔离演示可使用本地对象文件。
- `GET /api/discovery` 返回运营简报和指定的追更待办，POST 按动作、任务版本及当前登录身份核对权限。采集、编辑及公开读取使用不同接口。详见[接管与回滚手册](DISCOVERY_HANDOFF.md)。
- `POST /api/metrics` 使用 METRICS_TOKEN。内部指标和追更触发器 `/api/internal/cron`、`/api/internal/discovery/run` 使用独立的 CRON_SECRET。所有运营页面和接口由 Cloudflare Access JWT 或独立配置的 HTTP Basic 保护。

## 进程与持久化

Node 24、Next.js standalone、Pi SDK 1.10、Chromium 与中文字体运行于 Cloudflare Containers。Worker 持有 Hyperdrive，容器只经虚拟主机 `http://folio-db.internal` 的出站拦截访问有类型的存储操作。每次操作在 Worker 请求内使用绑定连接串并完成完整事务，不暴露公共 SQL 路由。本机可直接使用 DATABASE_URL。R2 与 PostgreSQL 是全部持久状态。每五分钟独立检查指标和追更开关。

PostgreSQL 17 的 growth 保存投递、追踪、视觉参考和会话。独立 schema discovery 保存采集计划、快照、任务、操作记录和邮件投递，影子任务使用独立模式键。store.acquireSession 默认获取六分钟数据库租约，每轮最长五分钟。启用 Magpie 时，图片请求最长十五分钟，OpenAI 对话每轮最长十七分钟，数据库租约延长至十八分钟，以覆盖跨机回传、渲染和保存。锁值兼作栅栏，finishSession 只接受仍有效且完全匹配的租约。在一次性临时目录中恢复和导出 Pi JSONL，持久化完成后才结束 SSE。异常退出的租约到期后允许重试。生产凭据只由部署环境注入。
