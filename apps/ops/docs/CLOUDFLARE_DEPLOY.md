# Folio Ops · Cloudflare Containers 上线手册

使用一台装有 Node 24.13+（24.x）、npm 11、Go（版本见仓库根目录 go.mod）、Python 3、Docker、psql 的发布机。准备启用 Containers 的 Cloudflare 账户、托管在该账户的域名、能从 Hyperdrive 连接的托管 PostgreSQL 17，以及具备部署权限的身份。先在独立测试库和桶演练。以下命令使用 Bash，所有真值由本地输入或密钥管理器提供。

## 1. 安装并验证

在仓库根目录运行，后续命令都在应用目录执行。

```bash
npm run install:ops
cd apps/ops
npm run verify
docker build --platform linux/amd64 -t folio-ops:check .
docker run --rm --platform linux/amd64 --entrypoint sh folio-ops:check -ec '
  test "$(id -u)" -ne 0
  test -s server.js && test -d .next/static && test -s .pi/skills/folio-campaign/SKILL.md
  chromium --version
  fc-match "Noto Sans CJK SC:lang=zh-cn"
  fc-match "Noto Serif CJK SC:lang=zh-cn"
  node -e "require(\"sharp\").versions"
'
npx wrangler login
npx wrangler whoami
```

`verify` 会检查 Dockerfile 两阶段结构、模拟镜像文件布局，启动 standalone，测试身份校验、Pi、截图和 SSE。内含的 Wrangler dry-run 跳过容器发布，Docker 实构建单独执行。容器监听 0.0.0.0:3000，运行用户为 node。不要对外额外映射容器端口。当前按方案 A 使用 @cloudflare/containers 的 Container、默认调度和十分钟休眠。Wrangler 会提示该调度策略已弃用。[Cloudflare 迁移说明](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/)要求改用原生 Durable Object 容器 API 并新建应用，不能只改调度字段。

## 2. 私有 R2 与数据库

```bash
npx wrangler r2 bucket create folio-ops-media
read -rsp '迁移身份的 PostgreSQL URL ' MIGRATION_DATABASE_URL && echo
DATABASE_URL="$MIGRATION_DATABASE_URL" npm run migrate
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -c '\dt growth.*'
```

在 R2 创建只限该桶的 Object Read & Write S3 凭据，保留账户 ID、Access Key ID 和 Secret Access Key。不要启用公开域名。若改桶名，同时修改下面生成配置中的 MEDIA_BUCKET 和 R2_BUCKET_NAME。写入和读取的键统一为 `media/<uuid>.png`，对象不可变，边缘鉴权后直接按 UUID 读取，私有缓存 60 秒。

**旧版升级须在迁移前停写并备份数据库和图片目录。** 迁移在同一事务内回填作品名、保留素材引用和漏斗数据、为旧包保留会话标识，移除废弃的流程表和字段。核对 growth 中的投递、会话、参考图和底图表，以及新增的 discovery 表。旧磁盘对话原文不会自动导入，可打开旧包续作。仅新版本的每轮 JSONL 写入 PostgreSQL。旧版在本机保存的原图需从原 OPS_DATA_DIR/objects 导入空桶，核对文件数及内容后再切流。

```bash
# 仅迁移旧版时执行。先将 OLD_OBJECT_DIR 指向原 objects 目录
(
  set -eu
  : "${OLD_OBJECT_DIR:?先指定源目录}"
  for file in "$OLD_OBJECT_DIR"/*.png; do
    name=$(basename "$file")
    [[ "$name" =~ ^[0-9a-fA-F-]{36}\.png$ ]] || exit 1
    npx wrangler r2 object put "folio-ops-media/media/$name" --remote --file "$file" --content-type image/png
  done
)
```

在数据库控制台单独创建运行用户（以下用 folio_ops_runtime），启用 TLS 和备份。迁移用户拥有表，运行用户只负责工作台读写。

```bash
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
GRANT USAGE ON SCHEMA growth TO folio_ops_runtime;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA growth TO folio_ops_runtime;
GRANT USAGE ON SCHEMA discovery TO folio_ops_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA discovery TO folio_ops_runtime;
SQL
unset MIGRATION_DATABASE_URL
read -rsp '运行身份的 PostgreSQL URL ' RUNTIME_DATABASE_URL && echo
npx wrangler hyperdrive create folio-ops-db --connection-string="$RUNTIME_DATABASE_URL" --caching-disabled
unset RUNTIME_DATABASE_URL
npx wrangler hyperdrive list
```

记录 Hyperdrive ID。禁用查询缓存以保持会话租约和版本读写一致。[Hyperdrive 连接串](https://developers.cloudflare.com/workers/wrangler/api/) 只能在 workerd 内使用。容器通过 [出站拦截](https://developers.cloudflare.com/containers/configuration/outbound-traffic/) 将虚拟主机 folio-db.internal 上的受限数据操作交给 Worker。Worker 在单次调用内完成事务并关闭连接池，连接池上限 5，空闲超时 10 秒。不要为该虚拟主机创建 DNS、公开路由，也不要将运行库 URL 写入容器。容器的临时目录只供当轮 Pi 使用。

## 3. 配置域名与身份

在 Zero Trust 创建 Self-hosted 应用，保护运营域名及全部路径，只允许编辑团队。记录团队域名（形如 team.cloudflareaccess.com）和应用 AUD。先配置 Access，再部署路由。Worker 和 Next 分别对 Cf-Access-Jwt-Assertion 做 RS256 验签，校验签发者、受众和有效期，从已验证载荷重建操作人邮箱。不要信任客户端传入的邮箱头。

- 机器推送只需为精确的 `/api/metrics` 路径设置单独 Access 规则允许机器通过，业务层仍要求 METRICS_TOKEN。未启用推送时保持整站受保护。
- Cron 通过内部绑定向容器发 POST，无需在公网放行 `/api/internal/cron` 或 `/api/internal/discovery/run`。两个接口仅接受 CRON_SECRET。不要与 METRICS_TOKEN 共用。
- 独立 Basic 模式需同时省略两个 CF_ACCESS 变量，配置强随机 OPS_ACCESS_TOKEN，用户名为 ops。启用 Access 时不会回落到 Basic。OPS_ORIGIN 必须为外部 HTTPS 源站，不带末尾斜线。

```bash
umask 077
mkdir -p .local
read -rp '运营域名（不含协议） ' OPS_HOST
read -rp 'Hyperdrive ID ' HYPERDRIVE_ID
export OPS_HOST HYPERDRIVE_ID
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
const { OPS_HOST: host, HYPERDRIVE_ID: id } = process.env
if (!/^[a-z0-9.-]+\.[a-z]+$/i.test(host) || !/^[a-f0-9]{32}$/i.test(id)) throw Error('请检查域名和 ID')
config.hyperdrive[0].id = id
config.routes = [{ pattern: host, custom_domain: true }]
config.vars.OPS_ORIGIN = 'https://' + host
writeFileSync('wrangler.local.jsonc', JSON.stringify(config, null, 2))
JS
```

生产配置默认关闭 workers.dev 和预览 URL。只将非敏感变量写入本机 wrangler.local.jsonc 的 vars。可按账号支持范围设置 OPS_GEMINI_MODEL、OPS_GEMINI_IMAGE_MODEL、OPS_OPENAI_MODEL、OPS_OPENAI_IMAGE_MODEL。

## 4. 注入密钥并部署

由本机密码管理器填充下列文件，保持文件权限 0600。脚本仅首次创建模板，避免无意中重置现有令牌。根据 [联调手册](INTEGRATIONS.md) 设置内容源、读者站与角色试演桥接。统一模式在 wrangler.local.jsonc 的 vars 中设置 `FOLIO_OPS_READ_MODE=api`，填写 `KNOWLEDGE_OPS_URL` 和 `KNOWLEDGE_EDITOR_TOKEN`，删除 `CONTENT_ROLEPLAY_TOKEN`。仅旧模式可选配只读内容库连接 `CONTENT_RELEASE_DATABASE_URL`。云端使用 FOLIO_PREVIEW_URL，不依赖本地 CLI。

```bash
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const keys = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY',
  'CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'CONTENT_API_URL', 'CONTENT_ROLEPLAY_TOKEN',
  'FOLIO_AGENT_OPS_URL', 'FOLIO_AGENT_OPS_TOKEN',
  'KNOWLEDGE_OPS_URL', 'KNOWLEDGE_EDITOR_TOKEN', 'KNOWLEDGE_DISCOVERY_TOKEN',
  'KNOWLEDGE_OPS_CF_CLIENT_ID', 'KNOWLEDGE_OPS_CF_CLIENT_SECRET',
  'PLAYER_ORIGIN', 'FOLIO_PREVIEW_URL', 'FOLIO_PREVIEW_TOKEN', 'GEMINI_API_KEY', 'OPENAI_API_KEY']
const values = Object.fromEntries(keys.map(k => [k, '']))
for (const key of ['METRICS_TOKEN', 'CRON_SECRET']) values[key] = randomBytes(32).toString('hex')
writeFileSync('.local/worker-secrets.json', JSON.stringify(values, null, 2), { mode: 0o600, flag: 'wx' })
JS
"${EDITOR:-vi}" .local/worker-secrets.json
npx wrangler deploy --config wrangler.local.jsonc --dry-run --containers-rollout=none
npx wrangler deploy --config wrangler.local.jsonc --secrets-file .local/worker-secrets.json
npx wrangler deployments list --config wrangler.local.jsonc
```

填入实际值，删除不用的可选键。使用[私网 Agent](AGENT_GATEWAY.md)时先验证容器网络可达性，移除供应商密钥和直连 Magpie 配置。绝不把密钥文件提交到 Git 或复制进镜像。Worker 只向容器传递白名单配置。若要每五分钟拉取读者站累计值，另配 PLAYER_METRICS_URL、PLAYER_METRICS_TOKEN。按[接管手册](DISCOVERY_HANDOFF.md) 单独设置追更。指标拉取和追更均未启用时 Cron 跳过唤醒。任一开启时每五分钟访问第一个实例，通常会使它持续运行。低频团队可只使用站点推送。访问按编辑邮箱稳定分配到最多三个容器，Basic 使用第一个。

## 5. 切流验收与回退

1. 未登录访问工作台和图片应被拦截。使用已允许的邮箱登录，打开简报。Network 中确认 /api/chat 返回 text/event-stream，逐条显示步骤，/api/media/{id} 为私有 PNG。
2. 选择已开通的模型，小量试制双图，检查清晰度、中文字体、ZIP 和深链。用另一个实例打开原包并改图，核对 pi_sessions 的 updated_at 和 R2 对象。进程异常终止时最迟等待六分钟租约过期后重试。
3. 从测试渠道提交一条带包 ID 的指标快照或等待一轮拉取，进图库确认开聊率。读者站必须保留 utm_content。切勿把运营凭据传给读者浏览器。
4. 出现异常先阻止新写入，检查部署记录、容器与 Worker 日志。用已验证的同版本配置和镜像重新部署前一份兼容提交。跨数据库版本回退时，在隔离库恢复迁移前备份并验证原图，切换 Hyperdrive 后再开放流量。Worker 回退不会恢复数据库或 R2。
