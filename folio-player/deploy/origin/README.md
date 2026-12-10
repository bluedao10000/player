# 业务主节点

此目录定义业务服务的 Compose 项目。Nginx 从专用私网访问 Gin、Reader API 和图片库。读者库、制作库和图片卷各自管理。

## 配置与状态

将 [.env.example](.env.example) 复制到私有 /etc/player-origin/settings。准备 reader.env、sync.env、release.env、sender.env、agent.env、image.env，权限 0600；容器仅接收自己的文件。所有数据卷必须按实际名称显式指定为 external。隔离验收使用从备份恢复的独立卷和测试凭据。已有数据卷不可同时交给两个 PostgreSQL、Pi 或 Image 写进程。

| 服务 | 输入、身份与持久状态 |
|---|---|
| postgres:5432 | PG17 专用数据卷；管理密码仅用于初始化。外部卷已有集群时沿用其实际管理员。以整理后的原角色/grants 恢复两个库，各自拥有者负责 DDL |
| api:4311 | PGHOST=postgres，READER_DB、READER_USER 与 reader.env 的 PGPASSWORD。归档 /archive 只读；原微信回调、支付凭据、邮件、StoreKit 环境单独放 reader.env。/healthz 会 ping 数据库 |
| reader-api:4310 | KNOWLEDGE_API_URL=http://api:4311。由 READER_API_TRUSTED_PROXY_IP 指定业务节点 Mesh 连接器的固定网桥地址，透传公开站 Host 和 HTTPS。提供登录、iOS、支付与 sitemap |
| image:14580 | 继承 apps/image 的构建、资源限制、只读根文件系统和健康检查，挂载独立本地 /data；删除继承的宿主机映射。image.env 恢复原签名密钥及管理 token。默认关闭资产库 AI 领取，读、上传、签发和预热仍可用 |
| research-agent:4312 | Pi 的 /state（含 agent.sqlite、model-usage.sqlite 及关联文件）、/media 和参考图。agent.env 选择内容、验图和出图服务。既有安装的 MEDIA、VISION 默认通过同命名空间的 model-egress 访问，沿用各自的网关身份和计量账户 |
| model-egress:18080 | 仅 Pi 回环可访问。UID 1000 读取 MODEL_TLS_DIR 中的 ca.pem、client.pem、client.key，经 MODEL_SOCKET_DIR/model.sock 连接媒体节点，校验 MEDIA_TLS_NAME 并提交客户端证书。证书目录只读；文件系统仅允许专用服务身份读取私钥 |
| sync、sync-media | 与原生产单元相同的 research/media 两条 lane，连接 PRODUCTION_DB、PRODUCTION_USER，密码在 sync.env。各自容器内可监听预算端口 14328，Pi 使用 sync:14328。制作归档、计划和 /media 与读者归档分卷。两条 lane 与 Pi 均在 workers profile |
| release-receiver | 明确授权时临时运行。release.env 内 DATABASE_URL 指向 postgres 上的读者库，专用发布角色具有 receiver.psql 所需权限；接收器写读者归档，使用 IMAGE_API_TOKEN 访问私有图片管理接口 |

业务节点宿主机按服务限制出口，Reader API 只需历史 Folio 通知等既有目标；Gin 保留实际启用的认证/支付供应商；Agent 仅允许国内网关、必要证据源和受控模型中继。禁止业务节点直连境外模型域名。治理端另设内网服务身份；公开 API 不接收治理、模型管理员或制作库凭据。暂不向 image 注入任何境外供应商凭据；若启用图片 AI，应先给它单独的网关身份和同等 mTLS 出口。卷内对象键及 SQLite 目录保留，未来 S3/R2 适配沿用 [图片存储契约](../../apps/image/README.md)。

若此节点已放行 DeepSeek 官方端点和北京方舟端点，在私有 `agent.env` 填入 `DEEPSEEK_API_KEY`、`ARK_API_KEY`，并设置 `CONTENT_AI_MODE=direct`、`CONTENT_AI_PROVIDER=deepseek`、`VISION_AI_PROVIDER=deepseek`、`MEDIA_AI_MODE=ark`。显式填写空的 `VISION_AI_BASE_URL=` 覆盖本站默认的回环中继，同时清空原文本 URL 和旧模型、账户覆盖值，或换成相应的 DeepSeek 配置。原创图可以跟随通用出图模式。私有环境的设置优先于[本站模型默认值](compose.model-defaults)。[模型配置与计量](../../docs/模型用量与计费.md)

## 启动顺序与验收

以下命令从检出目录的 `folio-player/` 运行，先在隔离项目演练。先从同一提交构建并分发 Agent 和知识镜像，在私有设置中指定 `FOLIO_AGENT_IMAGE` 和 `FOLIO_KNOWLEDGE_IMAGE`。

```sh
origin() { docker compose --env-file /etc/player-origin/settings -f deploy/origin/compose.yaml "$@"; }
origin --profile '*' config --quiet
origin build reader-api api image
origin up -d --wait postgres
```

1. 创建专用 Docker 网桥，配置经核实的 subnet 和动态分配范围，**为 ORIGIN_EDGE_BRIDGE_IP 预留动态分配范围以外的地址**。预先建立或还原所有 external 卷。镜像使用宿主机匹配的架构。恢复 PostgreSQL、ACL、签名材料、源图片与读者归档，检查卷属主（Image UID 10001，Go 服务 UID 65534，Agent UID 1000）。归档目录应可被接收器写入。恢复时隔离新库，禁止它发真实通知和启动任务。
2. 对两个数据库分别撤销 PUBLIC CONNECT，单独授予各库运行、迁移、备份、发布身份 CONNECT。禁止运行身份 SUPERUSER、CREATEDB、CREATEROLE 或继承另一库角色。按实际需要授予命名表、序列和函数权限。恢复应用本次版本前的 ACL，并用普通身份实测。在隔离网络中分别使用读者库和制作库的迁移身份。读者库用本次构建的 `api -migrate-only`，制作库用对应知识镜像的 `knowledge migrate`。为每条命令单独注入目标库的 `DATABASE_URL` 和 `KNOWLEDGE_VERIFY_SCHEMA_ONLY=false`。两条命令只做迁移并退出。运行版 API 和 sync 继续用校验模式。确认读者库的 `site_knowledge_heads`、两种海外支付账本所在的实际库，以及制作库的 `knowledge_channel_heads`。用普通角色验证书架、目录、发布和计量查询，确认两个应用角色无法连对方的库。
3. `origin up -d --wait api image reader-api`。检查 Gin /healthz、Reader API /healthz 与图片 /readyz。从网关验证公开路由、读者认证 Origin/Cookie、iOS API 和支付通知。
4. 按[网关手册](../gateway/README.md)导入和核验在用图片原件，随后启用 img.folio.example 与静态站点。
5. **生产单写闸门通过后**，排空旧业务节点和媒体节点的研究、媒体、发布与 refresh 定时器。对每个 Pi 运行、未确认供应商请求、outbox event_id、制作任务 ID 及投递回执建立清单。正常关闭 SQLite 后复制整套检查点和原图；两端有独立 SQLite 时先各自恢复并完成在途和 outbox 对账，选择一个已排空的状态卷启动。禁止拼接 SQLite 或用一端覆盖另一端未完成状态。核实预算地址与账户映射。
6. 启动 `origin --profile workers up -d --wait research-agent model-egress`，在其命名空间验证 mTLS 正反例、授权模型列表和预算配置。再运行 `origin --profile workers up -d sync sync-media`，观察日志、一次批准的研究/媒体运行、计量回执和唯一发布指针；容器 running 本身不能证明正在正确领取。迁移原 refresh 定时器与输入文件。切换期间仅运行一套定时器/每条 lane 的一个领取者。
7. 安装本目录 [接收包装脚本](receive.sh) 为不可由 SSH 登录身份修改的 forced command，固定 /opt/player/folio-player 部署目录与 /etc/player-origin/settings。执行 Docker 的权限等同宿主管理权限，限制为固定命令（专用 restrict 密钥、禁 shell/端口转发，不给通用 Docker socket）。原 receiver 固定查找入口节点容器名和网络，不能直接复制。业务节点沿用[既有 timer](../../../folio-knowledge/apps/sync/ops/reader-release/folio-reader-release.timer)，将配对 service 换成[业务节点发送单元](folio-reader-release.service)。sender.env 只放制作库发布身份 DATABASE_URL 与 READER_PUBLIC_URL；发送容器通过 Docker 网络读制作库及只读原件。PUBLISH_SSH_DIR 内的 ssh_config 以 folio-reader 为别名，HostName 指向仅在私有网桥开放的业务节点接收 sshd，可使用 host.docker.internal 和实际监听端口。指定 /publish 下的 IdentityFile 与 UserKnownHostsFile、IdentitiesOnly yes、StrictHostKeyChecking yes，私钥仅由发送容器 UID 65534 可读。用一次已授权定稿验证段落、iOS、图片 SHA、同定稿重复投递只产生原回执，再启用定时器。
8. 依照[网络矩阵](../../docs/部署架构.md)接入 PostgreSQL 与图片备份。分别还原并核对发布回执、图片 SHA-256、读者订单和用量。

## 从旧 main 升级

旧 `088.sql` 记录会保留。国内站用 092–096 对齐知识发布表、阅读语言、旧海外中继所用的账号与支付表。知识底座用自己的 092 安装通道修订表。两个项目使用独立数据库。升级不重建外部卷，也不改用独立海外站账本。先用两份独立备份复测升级和重复执行，核对升级前后身份、订单、读者用量、发布回执及在途任务。保留旧镜像、发布脚本和 Compose 项目名，用备份在隔离环境演练回退。启用支付的迁移验收使用隔离凭据和端点。

## 作品对话切流

按 [Gate 2 发布顺序](../../docs/二次元陪聊Agent技术架构.md)完成目标库的 085 迁移，核对知识包覆盖和读者账号权限。排空旧回合，再启动新版 API。新回合统一由 Go 执行。回退时选用仍匹配当前发布范围的已验证批次或修复 Go 服务。

API 与制包命令均继承内容模型配置。可用 CONTENT_MODEL_ENV_FILE 为 API、sync 和 Agent 提供同一份 CONTENT_AI_*、MAGPIE_* 或 DeepSeek 配置，也可通过 API 的 READER_ENV_FILE 指定专用 EXPLORATION_MODEL_*。模型地址须从 API 容器可达。启用私网 HTTP 中继时沿用 EXPLORATION_MODEL_ALLOW_PRIVATE_HTTP=1。中继保留 SSE 分帧并关闭代理缓冲。

私网 GET /internal/health/exploration 使用 FOLIO_EXPLORATION_TOKEN，查看执行槽、模型状态、旧回合积压和过期租约。可用 FOLIO_EXPLORATION_SLOTS 调整执行槽，或设 FOLIO_EXPLORATION_STREAM_ENABLED=0 让读者回退到轮询。私人故事场景继续由 research-agent 处理，并沿用双方共享的令牌。

## 入口节点直连公开读取

使用 Docker Compose 2.33.1 或以上和支持动态上游 DNS 的 Nginx 1.27.3 或以上。先确认业务节点宿主网卡的绑定地址和 80 端口占用。业务节点安全组仅须允许入口节点公网地址的 `/32` 访问 TCP 80。此端口上的连接使用 TLS，证书 SAN 对应 `PUBLIC_READ_TLS_NAME`。准备只供此用途的证书和私钥，分别保存为 `fullchain.pem` 和 `privkey.pem`，并将可验证该证书的 CA 交给入口节点。证书轮换时先在入口节点信任新证书链，再重载业务节点 Nginx 并验证。设置 [.env.example](.env.example) 中的直连变量。

```sh
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml config --quiet
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml up -d
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml exec -T nginx nginx -t
```

入口只接受入口节点发起的匿名 GET/HEAD，经专用网桥访问公开页面与 Gin 读 API。入口节点切换前，以证书的名称建立 TLS，核对首页和目录返回 200，账户与工作台路径返回 404，并确认其他来源受拒绝。入口节点设置与恢复步骤见[网关手册](../gateway/README.md#业务节点公开读取直连)。

生产宿主机还通过 `folio-public-read-firewall.service` 在 Docker 端口转换前限制来源。规则位于 `/etc/player-origin/public-read/ingress.nft`。检查公网网卡、目标 IPv4、入口节点源 IPv4 和 TCP 80 后再更新规则。用 `nft list table inet folio_public_read` 查看实际生效规则与拒绝计数。
