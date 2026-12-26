# 广州单机 Ops 工作台部署与回退

适用于已有 [业务源站](../deploy/origin/README.md) 和同机私网 Agent 的环境。使用 Docker Compose 2.33.1 或更新版本。此覆盖模板会启用内容库内嵌读写，切换前需暂停原发布写入口和定时任务。独立旧服务保留到回退演练完成。

## 入口与权限

API、推理服务和工作台各运行一份镜像，共享 API 容器的网络。工作台用回环端口 4311 读取公开内容、调用试演和指标，通过 4325 操作私有编辑接口，通过 4326 调用 Agent。工作台只连接自己的 PostgreSQL 数据库和私有 R2 桶。

在宿主机已授权的 HTTPS 反向代理中，将专用工作台域名指向 `http://127.0.0.1:4327`。可通过 `FOLIO_OPS_PROXY_PORT` 更换本机端口。端口映射配置在网络命名空间所属的 `api` 服务上，目标是 Next 的 3000 端口。保留 Host、Origin、授权头和 HTTPS 转发信息，启用流式转发并关闭响应缓冲。使用 Access 时仅信任受控入口签发的 JWT，Basic 模式须保留 Authorization。按最长图片任务设置代理读取超时。

宿主机只发布回环地址。Next 仍在共享容器网络监听，需限制同网容器来源并保留工作台自身认证。禁止在公开读者网关和工作台代理上转发 `/internal/`、`/api/internal/`、4325 或 4326。不要把此模板的回环地址复制到独立主机或 Cloudflare 容器。

## 私有配置

沿用 `/etc/player-origin/settings` 的项目名、外部卷和网络配置，以下文件均使用绝对路径，置于仓库外并限制为部署账号可读。模型流量经广州 Agent 使用 HTTPS 访问硅谷 Magpie。详见[模型网关手册](../apps/ops/docs/AGENT_GATEWAY.md)。

| settings 项 | 文件内容或取值 | 使用方 |
| --- | --- | --- |
| `READER_ENV_FILE` | 读者库与原有业务配置 | API |
| `FOLIO_CONTENT_DB_FILE` | `CONTENT_DATABASE_URL` 和 `CONTENT_PUBLISH_DATABASE_URL`，使用独立只读及发布账号 | API |
| `FOLIO_AGENT_AUTH_FILE` | `FOLIO_AGENT_TOKEN` 和 `FOLIO_AGENT_REVISION` | API、Agent |
| `MAGPIE_ENV_FILE` | `MAGPIE_BASE_URL`、`MAGPIE_CONTENT_MODEL`、`MAGPIE_API_KEY` | Agent |
| `MAGPIE_IMAGE_MODEL` | 已验收的完整图片路由 | Agent |
| `FOLIO_AGENT_OPS_AUTH_FILE` | 仅放 `FOLIO_AGENT_OPS_TOKEN`，随机 32 至 128 位字母数字、下划线或连字符 | Ops、Agent |
| `FOLIO_OPS_ENV_FILE` | 工作台专用 `DATABASE_URL`、R2 访问参数、`PLAYER_ORIGIN` 与身份验证配置 | Ops |
| `OPS_ORIGIN` | 工作台 HTTPS 源，含非标准端口，不带路径或尾斜杠 | Ops |
| `KNOWLEDGE_DISCOVERY_TOKEN`、`KNOWLEDGE_EDITOR_TOKEN` | 分别用于采集和编辑 | Ops、API |
| `FOLIO_PREVIEW_TOKEN`、`PLAYER_METRICS_TOKEN` | 分别用于已发布试演和指标 | Ops、API |

所有令牌分别生成。工作台使用 `CF_ACCESS_TEAM_DOMAIN` 和 `CF_ACCESS_AUD`，或使用 `OPS_ACCESS_TOKEN` 与 `OPS_BASIC_EDITOR_EMAIL`。R2 使用 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` 和 `R2_BUCKET_NAME`，仅授予目标桶所需权限。不要向工作台提供读者令牌、内容库 DSN、模型密钥或旧的直传适配器配置。旧版 newsroom 仅可使用其原有独立执行环境。配置校验使用 `--quiet`，不要打印完整环境。

## 部署和验证

1. 备份读者、内容和工作台数据库及媒体，保存已验收镜像摘要和原配置。核对[内容读写权限](folio-refactor.md)及读者迁移 103，发布账号需要写入试演的用量回执。升级已有工作台前先停写，按[工作台数据库步骤](../apps/ops/docs/CLOUDFLARE_DEPLOY.md)使用单独的迁移身份升级并核对对象引用，迁移凭据不进入运行容器。
2. 从仓库根执行下方命令校验并构建。工作台保留独立锁文件，构建上下文为 `apps/ops`。

```bash
origin=(docker compose --env-file /etc/player-origin/settings -f deploy/origin/compose.yaml)
agent=("${origin[@]}" -f deploy/origin/compose.agent.yaml)
workbench=("${agent[@]}" -f deploy/origin/compose.ops.yaml)
"${workbench[@]}" config --quiet
"${workbench[@]}" build api inference ops
```

3. 暂停新对话、生产发布和所有旧定时写入，排空会话、预留和在途付费请求，核对未完成发布回执。确认旧写入口已停止后，使用同一 Bash 会话启动三个容器。

```bash
"${workbench[@]}" up -d --wait api inference ops
"${workbench[@]}" ps api inference ops
"${workbench[@]}" port api 3000
```

4. 核对端口只绑定到宿主机回环。未授权访问工作台应返回 401 或 403。健康检查同时验证编辑入口及 Agent 固定模型目录，不发起付费推理。再通过受控域名登录，验证当日发布列表、角色素材、草稿、试演、指标及上传对象权限。在预发布环境单独验证流式工具续轮、制图与编辑、取消和费用归属。
5. 此模板强制关闭批处理、自动追更、自动发布和通知。不要用真实任务测试接管。若要恢复调度，先确认旧执行器完全退出，再通过私有覆盖文件仅向选定执行器注入独立 `CRON_SECRET` 和所需开关。注入该密钥后，工作台进程会开始领取批处理任务。

## 回退

先关闭新入口，停止接收任务、等待在途请求完成并核对回执。准备好旧读者配置，核对原有内容读取地址和访问权限，保留原有卷及项目名。先保留当前 settings，用原三份清单停止并移除共享网络的两个附属容器，再停止 API，防止同时开放两个写入口。以下示例假定旧版私有设置已备份到 `/etc/player-origin/settings.before-ops`。

```bash
"${workbench[@]}" stop ops inference
"${workbench[@]}" rm -f ops inference
"${workbench[@]}" stop api
agent=(docker compose --env-file /etc/player-origin/settings.before-ops -f deploy/origin/compose.yaml -f deploy/origin/compose.agent.yaml)
"${agent[@]}" config --quiet
"${agent[@]}" up -d --wait api inference
```

按原服务的部署手册恢复独立内容写入口、工作台和反向代理。核对发布幂等键、已扣费用和媒体引用后，最后恢复唯一一套定时任务。保留数据卷和迁移历史。若需回退到进程内 Magpie 方案或更早镜像，按[业务节点回退步骤](../deploy/origin/README.md#广州独立推理进程)执行。

## 仅同步推广指标和核对线上角色

在 Ops 专用环境文件中配置独立随机值 OPS_METRICS_CRON_SECRET。每五分钟从工作台容器向回环地址的 POST /api/internal/cron 发送该值作为 Bearer 凭据。配置后该路由只接受专用凭据。CRON_SECRET 保持为空，批处理和追更保持原设置。首次拉取前确认读者迁移 105 和工作台迁移 009 已应用。回退前暂停该定时任务。

当 H5 角色包由外部流程维护时，设置 COMPANION_COVERAGE_MANIFEST_URL 为媒体站 HTTPS 源下的 /published/v1/companions/manifest.json。工作台仅用公开清单中的角色身份核对入口，本库发布指针不随之修改。工作台还需要迁移 008 创建本地角色表。
