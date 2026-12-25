# 读者业务节点

部署入口为 `deploy/origin/compose.yaml`。按 [.env.example](.env.example) 配置私有环境文件、外部网络及数据卷。
PostgreSQL 使用已有的读者库。先用管理账号执行迁移，API 只校验架构。
将邮箱、微信、支付宝、StoreKit 与会话凭证放入 READER_ENV_FILE。
CONTENT_MODEL_ENV_FILE 提供 Go 进程内的模型配置。CONTENT_ROLEPLAY_TOKEN 应与内容服务一致。
Reader API 与图片服务通过独立边缘网桥提供服务。仅信任 ORIGIN_EDGE_BRIDGE_IP 传入的代理头。
发布包发送和接收使用 release profile，恢复数据前请核对归档及读者数据库备份。

私网 `GET /internal/health/exploration` 使用 FOLIO_EXPLORATION_TOKEN。FOLIO_EXPLORATION_SLOTS 控制并发，FOLIO_EXPLORATION_STREAM_ENABLED=0 切回轮询。

## 入口节点直连公开读取

使用 Docker Compose 2.33.1 或以上和支持动态上游 DNS 的 Nginx 1.27.3 或以上。先确认业务节点宿主网卡的绑定地址和 80 端口占用。业务节点安全组仅须允许入口节点公网地址的 `/32` 访问 TCP 80。此端口上的连接使用 TLS，证书 SAN 对应 `PUBLIC_READ_TLS_NAME`。准备只供此用途的证书和私钥，分别保存为 `fullchain.pem` 和 `privkey.pem`，并将可验证该证书的 CA 交给入口节点。证书轮换时先在入口节点信任新证书链，再重载业务节点 Nginx 并验证。设置 [.env.example](.env.example) 中的直连变量。

```sh
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml config --quiet
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml up -d
docker compose --env-file /etc/player-origin/settings -f deploy/origin/public-read.yaml exec -T nginx nginx -t
```

入口只接受入口节点发起的匿名 GET/HEAD，经专用网桥访问公开页面与 Gin 读 API。入口节点切换前，以证书的名称建立 TLS，核对首页和目录返回 200，账户与工作台路径返回 404，并确认其他来源受拒绝。入口节点设置与恢复步骤见[网关手册](../gateway/README.md#业务节点公开读取直连)。

生产宿主机还通过 `folio-public-read-firewall.service` 在 Docker 端口转换前限制来源。规则位于 `/etc/player-origin/public-read/ingress.nft`。检查公网网卡、目标 IPv4、入口节点源 IPv4 和 TCP 80 后再更新规则。用 `nft list table inet folio_public_read` 查看实际生效规则与拒绝计数。

## 广州节点使用硅谷 Magpie

此配置需要显式启用。默认部署和现有国内模型配置保持原样。广州的 Go 角色聊天、剧情问答和 OpenAI 兼容的作品匹配共用指定路由。Knowledge 的私有试演服务单独选择同一策略。此阶段不改变独立 Ops、制图或其他后台任务。

在私有 settings 中指定 `MAGPIE_ENV_FILE` 的绝对路径。此文件仅供对应业务进程读取，写入以下键，不入库。预览和读者服务可以分别签发令牌。

| 变量 | 要求 |
| --- | --- |
| `MAGPIE_BASE_URL` | 运维确认的硅谷 Magpie HTTPS 地址，包含兼容 API 根路径，通常以 `/v1` 结尾 |
| `MAGPIE_CONTENT_MODEL` | 已开通的完整路由，形式为 `路由名/模型名` |
| `MAGPIE_API_KEY` | 仅有调用 Magpie 权限的独立令牌。ChatGPT 上游凭据仅保留在硅谷 |
| `MAGPIE_ACCOUNT` | 可选的用量归属标识，默认 `magpie` |

从仓库根分别验证配置。第二条用于私有预览服务，需要同时设置 `KNOWLEDGE_OPS_ENV_FILE`。使用 `--quiet` 避免输出凭据。

```sh
docker compose --env-file /etc/player-origin/settings -f folio-player/deploy/origin/compose.yaml -f folio-player/deploy/origin/compose.magpie.yaml config --quiet
docker compose --env-file /etc/folio-knowledge/settings -f folio-knowledge/compose.yaml -f folio-knowledge/compose.magpie.yaml --profile ops config --quiet
```

两份覆盖配置只给目标进程设置 `CONTENT_AI_MODE=magpie-only`。读者节点不再加载旧模型文件，请勿在业务配置中存放供应商凭据。命令行试演需单独注入同样的模式和网关变量。保留原有 `magpie` 模式供本地开发使用。

配置检查仅验证 Compose 解析，Go 在创建客户端时验证地址、模型和令牌。严格模式优先于任务级地址，不追随重定向，网关失败返回错误。上线前对实际出口做域名与来源限制，验证 TLS、SSE 首段、取消和失败时没有直连或重复扣费。恢复时使用上一版通过验证的网关配置及匹配镜像，禁止广州临时直连 ChatGPT。
