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

以下命令从仓库根目录运行，先在隔离项目演练。

```sh
origin() { docker compose --env-file /etc/player-origin/settings -f deploy/origin/compose.yaml "$@"; }
origin --profile '*' config --quiet
origin build reader-api api image research-agent sync sync-media release-sender release-receiver
origin up -d --wait postgres
```

1. 创建专用 Docker 网桥，配置经核实的 subnet 和动态分配范围，**为 ORIGIN_EDGE_BRIDGE_IP 预留动态分配范围以外的地址**。预先建立或还原所有 external 卷。镜像使用宿主机匹配的架构。恢复 PostgreSQL、ACL、签名材料、源图片与读者归档，检查卷属主（Image UID 10001，Go 服务 UID 65534，Agent UID 1000）。归档目录应可被接收器写入。恢复时隔离新库，禁止它发真实通知和启动任务。
2. 对两个数据库分别撤销 PUBLIC CONNECT，单独授予各库运行、迁移、备份、发布身份 CONNECT。禁止运行身份 SUPERUSER、CREATEDB、CREATEROLE 或继承另一库角色。按实际需要授予命名表、序列和函数权限。恢复应用本次版本前的 ACL，并用普通身份实测。专用迁移身份在隔离网络运行同镜像 api，设置 PGHOST、目标 PGDATABASE、DDL 用户和 KNOWLEDGE_VERIFY_SCHEMA_ONLY=false；/healthz 成功即退出该临时进程，再以另一个库的迁移身份重复。运行版 api/sync 固定 verify-only。分别查 knowledge_migrations，与构建版本比对；用两个应用账号互连对方库须拒绝。
3. `origin up -d --wait api image reader-api`。检查 Gin /healthz、Reader API /healthz 与图片 /readyz。从网关验证公开路由、读者认证 Origin/Cookie、iOS API 和支付通知。
4. 按[网关手册](../gateway/README.md)导入和核验在用图片原件，随后启用 img.folio.example 与静态站点。
5. **生产单写闸门通过后**，排空旧业务节点和媒体节点的研究、媒体、发布与 refresh 定时器。对每个 Pi 运行、未确认供应商请求、outbox event_id、制作任务 ID 及投递回执建立清单。正常关闭 SQLite 后复制整套检查点和原图；两端有独立 SQLite 时先各自恢复并完成在途和 outbox 对账，选择一个已排空的状态卷启动。禁止拼接 SQLite 或用一端覆盖另一端未完成状态。核实预算地址与账户映射。
6. 启动 `origin --profile workers up -d --wait research-agent model-egress`，在其命名空间验证 mTLS 正反例、授权模型列表和预算配置。再运行 `origin --profile workers up -d sync sync-media`，观察日志、一次批准的研究/媒体运行、计量回执和唯一发布指针；容器 running 本身不能证明正在正确领取。迁移原 refresh 定时器与输入文件。切换期间仅运行一套定时器/每条 lane 的一个领取者。
7. 安装本目录 [接收包装脚本](receive.sh) 为不可由 SSH 登录身份修改的 forced command，固定 /opt/player 检出与 /etc/player-origin/settings。执行 Docker 的权限等同宿主管理权限，限制为固定命令（专用 restrict 密钥、禁 shell/端口转发，不给通用 Docker socket）。原 receiver 固定查找入口节点容器名和网络，不能直接复制。业务节点沿用[既有 timer](../../apps/sync/ops/reader-release/folio-reader-release.timer)，将配对 service 换成[业务节点发送单元](folio-reader-release.service)。sender.env 只放制作库发布身份 DATABASE_URL 与 READER_PUBLIC_URL；发送容器通过 Docker 网络读制作库及只读原件。PUBLISH_SSH_DIR 内的 ssh_config 以 folio-reader 为别名，HostName 指向仅在私有网桥开放的业务节点接收 sshd，可使用 host.docker.internal 和实际监听端口。指定 /publish 下的 IdentityFile 与 UserKnownHostsFile、IdentitiesOnly yes、StrictHostKeyChecking yes，私钥仅由发送容器 UID 65534 可读。用一次已授权定稿验证段落、iOS、图片 SHA、同定稿重复投递只产生原回执，再启用定时器。
8. 依照[网络矩阵](../../docs/部署架构.md)接入 PostgreSQL 与图片备份。分别还原并核对发布回执、图片 SHA-256、读者订单和用量。

## Go 剧情探索灰度

在私有 `settings` 配置以下参数。部署时先按上面的流程迁移读者库至 `082`，并确认所有 API 实例均支持按引擎领取和 SSE 重放，再调整流量比例。

| 参数 | 默认值与用途 |
|---|---|
| `FOLIO_EXPLORATION_GO_PERCENT` | `0`。取值 `0`–`100`，按读者稳定分桶，只决定新回合的引擎。 |
| `FOLIO_EXPLORATION_STREAM_ENABLED` | `1`。设为 `0` 后关闭 Go 回合的 SSE 入口，读者端回退到轮询。 |
| `FOLIO_EXPLORATION_SLOTS` | `4`。每个 API 实例可同时执行的 Go 回合数。 |
| `FOLIO_LEGACY_EXPLORATION_URL` | 默认由 `research-agent` 执行旧回合。部署独立旧执行器时填写其 URL。 |
| `FOLIO_LEGACY_EXPLORATION_ENABLED` | `1`。设为 `0` 或 `false` 后，`research-agent` 的 `/healthz` 仍为健康，并报告 `exploration: disabled`。 |

Go 模型连接和凭据由 API 的私有 `reader.env` 提供。将下列变量写入 `READER_ENV_FILE` 指向的文件。联网检索所需的 `OVERSEAS_PROXY_URL` 也在此文件中配置。

| 参数 | 默认值与用途 |
|---|---|
| `EXPLORATION_MODEL_BASE_URL`、`EXPLORATION_MODEL_MODEL` | 两项均留空时停用 Go 模型。启用时同时填写 API 容器可达的模型版本根路径和模型标识。 |
| `EXPLORATION_MODEL_API_KEY`、`EXPLORATION_MODEL_ACCOUNT` | 私有网关凭据及计量账户。留空时发送无认证请求，计量账户使用 `default`。 |
| `EXPLORATION_MODEL_API` | `responses`，也可指定 `chat_completions`。 |
| `EXPLORATION_MODEL_REASONING_EFFORT` | Responses 默认 `low`，支持 `none`、`minimal`、`low`、`medium`、`high`。设为空或 `default` 省略该字段。 |
| `EXPLORATION_MODEL_TEMPERATURE` | 可选，默认省略。仅在所选模型支持时设置，范围为 `0`–`2`。 |
| `EXPLORATION_MODEL_ALLOW_PRIVATE_HTTP` | `0`。启用 `1` 后可用 RFC1918、链路本地 IPv4、CGNAT 或 IPv6 ULA 字面地址访问 HTTP 中继。云实例元数据地址禁止作为中继。 |

优先使用 API 容器可达的 HTTPS 模型网关。若宿主机隧道只监听回环地址，在 `exploration-model` 网桥的宿主侧配置专用流式转发，并在防火墙仅允许 API 容器来源。将该私网监听地址和模型 API 根路径写入私有 `reader.env`，启用私网 HTTP 开关。中继保留标准 SSE 分帧并关闭代理缓冲。`model-egress` 继续由研究容器使用。

放量前，持读者 API 私有 `FOLIO_EXPLORATION_TOKEN`，从 API 私网以 Bearer 认证调用 `GET /internal/health/exploration`。它只读取 PostgreSQL 和本机调度状态，返回灰度比例、执行槽、本机活跃数、模型配置状态及 Go 和旧引擎的运行计数。`runningGoTurns` 包含排队回合，`expiredGoTurns` 只统计已过期的租约。数据库查询失败，或 Go 比例大于零且未配置模型时，接口返回 `503 degraded`。常规 `/healthz` 继续检查数据库。

在隔离环境用部署身份从 API 容器直连配置的 `/responses` 或 `/chat/completions`，请求 `stream: true`。确认终态前能收到多段正文分片，并分别记录 Responses 省略推理参数和设置 `low` 时的首个正文分片时间。用私有凭据文件注入认证，日志仅留协议、采样配置及时延。

旧回合排空后可关闭研究容器上的旧探索入口。若需单独保留旧在线执行器，启用 `legacy-exploration` profile，在 `LEGACY_EXPLORATION_ENV_FILE` 配置相同的探索令牌及独立容器可达的模型路由，指定已准备的专用 `LEGACY_EXPLORATION_VOLUME`，并将 `FOLIO_LEGACY_EXPLORATION_URL` 指向 `http://legacy-exploration:4312`。同一 SQLite 卷始终由一个容器持有。

### 陪聊黄金评测与放量

PR CI 在仓库根目录运行离线门禁，使用提交的网页回执、SSE 帧、最终快照与五维评分夹具。只需 Python 3.9 或以上。

```sh
python3 -m unittest discover -s evals/companion -p 'test_*.py' -v
python3 evals/companion/run.py --mode replay --all --judge --gate
```

改动提示词、模型或编排后，在放量前用隔离环境的候选版本实跑。隔离库须发布与 [已提交的阅读快照](../../evals/story-fixture/public-responses.zip) 一致的三个作品、段落和素材，确保本地图、公开资料检索与 Go SSE 均可用。隔离环境设 Go 比例为 `100`，使用有至少 31 次对话额度的专用测试读者。评测会建立新会话并更新该账号的阅读进度。

在私有环境载入 `EVAL_API_BASE`、`EVAL_READER_TOKEN`（读者登录令牌），以及独立裁判的 `EVAL_JUDGE_BASE_URL`、`EVAL_JUDGE_MODEL`、`EVAL_JUDGE_API_KEY` 和 `EVAL_JUDGE_API`（`responses` 或 `chat_completions`）。裁判 URL 包含兼容 API 的版本路径。生成报告时在评测进程提供候选部署实际使用的 `EXPLORATION_MODEL_MODEL`、`EXPLORATION_MODEL_API`、`EXPLORATION_MODEL_TEMPERATURE` 和 `EXPLORATION_MODEL_REASONING_EFFORT`。

```sh
python3 evals/companion/run.py --mode live --all --judge --gate --check-latency --out "$EVAL_REPORT_PATH"
```

1. 保存报告到私有位置，核对 30 题、零越界、零套话、五维达标和至少 85% 的本地图覆盖率。普通路径从提交到收到可显示的首个已校验正文分片 p95 不超过 2 秒，完成 p95 不超过 8 秒。联网回退完成 p95 不超过 15 秒。
2. 门禁通过后按 `1% → 5% → 25% → 50% → 100%` 逐档放量。每档核对探索健康回执、Go 与旧引擎积压、模型用量，以及测试读者的本地回答、联网回退、停止和断线恢复。达到本档质量与时延门槛后再调整 `FOLIO_EXPLORATION_GO_PERCENT`。
3. 需要回切时，在私有 `settings` 恢复 `FOLIO_LEGACY_EXPLORATION_ENABLED=1` 并确认旧执行器健康，随即应用 `FOLIO_EXPLORATION_GO_PERCENT=0` 与 `FOLIO_EXPLORATION_STREAM_ENABLED=0`，重建对应服务使配置生效。检查新回合由旧引擎处理，在途 Go 回合可按原归属继续并由读者端轮询，记录回切时间、触发项和健康回执。

## 入口节点直连公开读取

使用 Docker Compose 2.33.1 或以上和支持动态上游 DNS 的 Nginx 1.27.3 或以上。先确认业务节点宿主网卡的绑定地址和 80 端口占用。业务节点安全组仅须允许入口节点公网地址的 `/32` 访问 TCP 80。此端口上的连接使用 TLS，证书 SAN 对应 `PUBLIC_READ_TLS_NAME`。准备只供此用途的证书和私钥，分别保存为 `fullchain.pem` 和 `privkey.pem`，并将可验证该证书的 CA 交给入口节点。证书轮换时先在入口节点信任新证书链，再重载业务节点 Nginx 并验证。设置 [.env.example](.env.example) 中的直连变量。

```sh
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml config --quiet
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml up -d
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml exec -T nginx nginx -t
```

入口只接受入口节点发起的匿名 GET/HEAD，经专用网桥访问公开页面与 Gin 读 API。入口节点切换前，以证书的名称建立 TLS，核对首页和目录返回 200，账户与工作台路径返回 404，并确认其他来源受拒绝。入口节点设置与恢复步骤见[网关手册](../gateway/README.md#业务节点公开读取直连)。

生产宿主机还通过 `folio-public-read-firewall.service` 在 Docker 端口转换前限制来源。规则位于 `/etc/player-origin/public-read/ingress.nft`。检查公网网卡、目标 IPv4、入口节点源 IPv4 和 TCP 80 后再更新规则。用 `nft list table inet folio_public_read` 查看实际生效规则与拒绝计数。
