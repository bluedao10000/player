# 国际站部署与回退

国际站使用共享 API 镜像，进程启动时固定 `FOLIO_MARKET=global`。`deploy/global/compose.yaml` 是独立的 `folio-global-origin` 项目。默认没有启动项，`global` 只运行 API、身份中继和私有 Agent，`migrate` 单独执行迁移。不要把本文件叠加到国内站 Compose，也不要复用其项目名、外部网络、凭据文件或数据库。

## 准备独立环境

先在隔离环境用国际站备份演练，保留原 Worker、源站、镜像和账本。旧环境中的 `DATABASE_URL`、`PG*`、`FOLIO_GLOBAL_READER` 与国内站的支付和模型变量均不会被自动继承。使用受限的主机文件 `/etc/folio-global/runtime.env`，权限 `0600`，仅列出国际站的 `GLOBAL_*` 设置。不要把文件放进仓库、构建上下文或前端打包目录。Compose 完整渲染结果和容器环境含敏感值，不应归档或写入日志。

| 必需设置 | 用途 |
| --- | --- |
| `GLOBAL_DATABASE_URL` | 国际站专用 PostgreSQL 运行账号，显式指定主机、数据库和角色。只给业务所需权限和读取迁移账本的权限。跨主机连接验证服务端证书。 |
| `GLOBAL_SITE_URL`、`GLOBAL_IMAGE_ORIGIN` | 国际站与图片服务的 HTTPS origin，均不带路径、查询和尾斜杠。图片域名与站点及其 www 别名分开。 |
| `GLOBAL_BRIDGE_SUBNET`、`GLOBAL_BRIDGE_GATEWAY` | Linux 源站专用的空闲 Docker IPv4 网段和网关。宿主机反代连接到中继时的源地址须为该网关。核对实际路由，不要信任整个网段。 |
| `GLOBAL_RELAY_SECRET` | Worker 与国际 Node 中继独享的随机密钥。轮换时先在中继设置 `GLOBAL_RELAY_PREVIOUS_SECRET`，切换 Worker 后清除旧值。 |
| `GLOBAL_AGENT_TOKEN`、`GLOBAL_AGENT_REVISION` | API 和同机 Agent 之间的随机令牌及模型配置版本。令牌为 32–128 个字母、数字、下划线或连字符。版本为 1–64 个上述字符或点号，更换模型路由时更新。 |
| `GLOBAL_MAGPIE_BASE_URL`、`GLOBAL_MAGPIE_API_KEY`、`GLOBAL_MAGPIE_CONTENT_MODEL` | 硅谷 Magpie 的 HTTPS 地址（含实际 API 前缀）、国际站独立密钥和完整 `route/model`。仅注入 Agent。 |

数据库名和主机不能仅凭环境变量名确认。切换前用数据库管理工具比对 `current_database()`、`current_user`、实例标识和权限，确认国际账号无法访问国内读者库，迁移账号与运行账号指向同一国际库。独立归档卷不包含外部数据库。新库还需要导入已审核的国际内容，迁移命令不搬迁历史账号、订单、授权、交易回执或翻译。

## 构建和迁移

在仓库根执行。下列函数使用专用文件并清除继承的业务配置。检查脚本只用合成数据调用 Compose v2，不连接实际服务。

```bash
python3 tools/check-global-compose.py
global_compose() {
  env -i HOME="$HOME" PATH="$PATH" docker compose \
    --env-file /etc/folio-global/runtime.env \
    -f deploy/global/compose.yaml "$@"
}
global_compose --profile global config --quiet
global_compose --profile global build
```

仅当需要迁移时，经备份和数据库身份校验后，在另一个临时受限文件 `/etc/folio-global/migrate.env` 中提供唯一变量 `GLOBAL_MIGRATION_DATABASE_URL`。该凭据只进入一次性进程。运行时 API 只验证 `db/global/migrations` 的版本。迁移失败时暂停切流，不要关闭校验。

```bash
global_compose --env-file /etc/folio-global/migrate.env --profile migrate \
  run --rm --build --no-deps migrate
```

停用迁移凭据，确认运行账号权限完整后启动。切流前用本机端口检查，修改端口时同步替换探针和宿主机反代配置。

```bash
global_compose --profile global up -d --wait
global_compose --profile global ps
curl -fsS http://127.0.0.1:4322/healthz
curl -fsS http://127.0.0.1:4330/healthz
test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:4330/reader-auth/methods)" = 404
```

## Worker 和回源

用同一提交构建静态资源和 Worker。先设置下列命令引用的公开域名变量，避免在构建机加载含密钥的运行文件。钱包未开启时 `GLOBAL_WALLET_CHAIN_ID` 留空。

```bash
npm ci
VITE_FOLIO_SITE_ORIGIN="${GLOBAL_SITE_URL:?}" \
VITE_FOLIO_IMAGE_ORIGIN="${GLOBAL_IMAGE_ORIGIN:?}" \
WALLET_CHAIN_ID="${GLOBAL_WALLET_CHAIN_ID:-}" \
FOLIO_WORKER_FULL_SITE=true FOLIO_LOCALE_ROUTING=true npm run build:global
```

以 `deploy/global/wrangler.jsonc` 为模板，替换示例域名及钱包链配置，使用独立的 Worker、域名和资产绑定。`SITE_URL`、`GLOBAL_IMAGE_ORIGIN` 必须与构建参数相同，`KNOWLEDGE_API_URL` 指向国际专属 HTTPS 源站，与站点及其 www 别名分开。默认省略 `GLOBAL_CONTENT_API_URL`，从该源站读取国际版本的作品和翻译。Worker 使用 `FOLIO_WORKER_FULL_SITE=true`、`FOLIO_LOCALE_ROUTING=true`，将 `FOLIO_WORKER_WECHAT`、`FOLIO_GLOBAL_PUBLIC_ONLY`、`FOLIO_GLOBAL_READER`、`GLOBAL_TEST_PAYMENT_ENABLED` 设为 `false`。翻译覆盖仅在已绑定独立 `TRANSLATIONS_KV` 并校验发布版本后开启。通过 Worker 的秘密变量配置同一 `GLOBAL_RELAY_SECRET`，禁止注入数据库、支付私钥、Google 客户端密钥和模型凭据。

宿主机 TLS 反代只接受经过验证的 Worker 回源，例如专属 mTLS 或私有隧道。禁止为整个域名配置任意路径转发。

| HTTPS 回源路径 | 宿主机目标 |
| --- | --- |
| `/reader-auth/*` | `127.0.0.1:4330`（`GLOBAL_RELAY_PORT`），Node 校验 `X-Global-Relay-Secret` 后访问国际 API 的 `/api/v1/global-reader/*`。 |
| 公开知识查询 | `127.0.0.1:4322`（`GLOBAL_API_PORT`），只允许 GET/HEAD 访问 `/api/v1/knowledge/` 下的 discovery、weekly-updates、sitemap-entries、works、worlds 及其公开详情。 |
| 其他路径 | 默认拒绝，尤其禁止从公网访问业务 API 原始身份接口、admin、internal 和 4326。 |

保留请求路径、查询串、Cookie、Origin、PayPal 原始请求体和签名头。反代覆盖 Host、X-Forwarded-Host 为回源域名，X-Forwarded-Proto 为 https，并根据已认证的对端重建 X-Forwarded-For。禁止记录授权头、Cookie、完整回调查询串及请求体，禁止缓存身份请求或缓冲 SSE。不要在反代自动补充中继密钥。Worker 负责将浏览器的公开回调转成中继路径。

## 功能开关与验收

- **模型与内容**。广州 API 固定 `CONTENT_AI_MODE=agent`，通过共享网络命名空间内的 `127.0.0.1:4326` 调用 Agent。Agent 固定 `magpie-only`，出口策略只允许已核准的硅谷 Magpie 提供模型服务。`GLOBAL_OVERSEAS_PROXY_URL` 仅供国际 API 的海外业务访问，不能替代 Magpie。`GLOBAL_EXPLORATION_ENABLED=true` 才开放探索。按业务策略配置 `GLOBAL_READER_AI_QUOTA=enabled`，测试 SSE、断开取消、用量和网关故障，确认无直连或二次付费请求。
- **追番与角色扮演**。设置独立只读发布投影 `GLOBAL_CONTENT_DATABASE_URL` 可开启内嵌读取。未设置时，旧链路可分别设置 `GLOBAL_WEEKLY_CONTENT_API_URL` 和 `GLOBAL_ROLEPLAY_CONTENT_API_URL` 指向专用 HTTPS 发布服务。角色扮演还需 `GLOBAL_CONTENT_ROLEPLAY_TOKEN`。未接通前可将 `GLOBAL_WEEKLY_ENABLED`、`GLOBAL_ROLEPLAY_ENABLED` 设为 `false`。旧场景生成另需支持 `/internal/story/scene` 的私有国际节点，只有已核实该节点使用硅谷 Magpie 时才设置 `GLOBAL_SCENE_AGENT_HOST`（主机或主机加端口，自动使用 HTTPS）、`GLOBAL_SCENE_AGENT_TOKEN` 和 `GLOBAL_EXPLORATION_TOKEN`。两项授权分别生成，不得与推理令牌共用。
- **账号**。邮件使用 `GLOBAL_AUTH_RESEND_API_KEY` 和 `GLOBAL_AUTH_EMAIL_FROM`。Google 需要 `GLOBAL_GOOGLE_CLIENT_ID`、`GLOBAL_GOOGLE_CLIENT_SECRET` 和明确的 `GLOBAL_GOOGLE_REDIRECT_URI`。在 Google 注册国际站 HTTPS 的 `/api/auth/google/callback`，将同一客户端 ID 和回调地址写入 Worker 的 `GOOGLE_CLIENT_ID`、`GOOGLE_REDIRECT_URI`。核验登录、绑定、拒绝授权、Cookie 范围和登出。
- **PayPal**。默认关闭。隔离沙盒中配置 `GLOBAL_PAYPAL_ENV=sandbox`、对应环境的 `GLOBAL_PAYPAL_API_ORIGIN`、`GLOBAL_PAYPAL_CLIENT_ID`、`GLOBAL_PAYPAL_CLIENT_SECRET`、`GLOBAL_PAYPAL_WEBHOOK_ID`、`GLOBAL_PAYPAL_PLUS_USD_MINOR` 和 `GLOBAL_PAYPAL_PRO_USD_MINOR`，再显式设置 `GLOBAL_PAYPAL_ENABLED=true`。Webhook 注册公开站点的 `/api/billing/paypal/webhook`。核验下单、捕获、签名、重复投递和退款。正式环境单独审批和配置 `live`，使用独立账本与凭据。
- **Base USDC**。默认关闭。仅在独立演练环境使用 `GLOBAL_WALLET_CHAIN_ID=84532` 和 `GLOBAL_WEB3_MEMBERSHIP_MODE=sepolia-sandbox`。设置 `GLOBAL_WALLET_RPC_URL`、可选 `GLOBAL_WALLET_RPC_FALLBACK_URL`、`GLOBAL_TREASURY_ADDRESS`、`GLOBAL_PAYMENT_CONFIRMATIONS`、`GLOBAL_PAYMENT_ORDER_TTL`、`GLOBAL_WEB3_PLUS_USD_MINOR`、`GLOBAL_WEB3_PRO_USD_MINOR`，再启用 `GLOBAL_WEB3_PAYMENT_ENABLED=true`。公开站点走 `/reader-auth/payment-orders`，验证错链、错金额、待确认恢复和权益发放。正式 Base 为 `8453`，清除沙盒模式，同时更新构建和 Worker 的 `WALLET_CHAIN_ID`。归档 `/test-payment-orders` 不在此栈启用，历史测试订单继续由原独立环境核销。

## 切换与回退

核对国际站内容、语言、账号、订单、支付回执、权益和 webhook 事件，冻结旧写入后再切流，避免新旧实例并行处理同一账本。关闭新销售后，已配置 RPC 的 USDC 验证器仍可能处理历史交易。切换链时按需保留 `GLOBAL_WEB3_BASE_MAINNET_RPC_URL`、`GLOBAL_WEB3_BASE_SEPOLIA_RPC_URL` 及对应 `_FALLBACK` 设置。

回退前暂停新写入并核对新增交易。先停止新身份中继、Agent 和 API，再按确认过的数据库兼容性恢复原服务和匹配的 Worker。保留数据库、归档卷和对账记录。重建 API 时一并重建共享其回环的 Agent。

```bash
global_compose --profile global stop reader-api inference api
```
