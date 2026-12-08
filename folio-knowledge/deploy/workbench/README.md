# 内网运营工作台

使用值班文档记录的局域网 HTTPS 入口登录。浏览器须信任该环境的局域网 CA。登录有效期为 12 小时，侧栏支持退出。会话保存在工作台进程内，工作台重启后需要重新登录。

工作台部署在备份机 K3s 的 `folio-workbench` 命名空间。Pod 只在指定的私有 IPv4 地址监听 HTTPS，应用检查来源网段和 Host。页面、静态资源和工作台 API 共用运营认证。部署不创建 Kubernetes Service、Ingress 或 Cloudflare 公网路由。

工作台经既有 PostgreSQL Mesh socket 访问制作库，专用数据库账号的权限覆盖工作台查询、审批和会话记录。AI 请求通过独立 Mesh 规则，只允许备份节点连接业务节点的 Agent 中继。代理只接受工作台 Agent 的 POST 路由，保留 SSE 流式传输。

## 首次配置

1. 以 [.env.example](.env.example) 为参考，将实际位置和账号保存在受限的 `.local/workbench/` 或目标主机上。由管理员向运营人员分发密码和 CA。
2. 在生产制作库以管理员运行 [source-grants.psql](source-grants.psql)，从环境传入 `FOLIO_WORKBENCH_DB_ROLE` 和 `FOLIO_WORKBENCH_DB_PASSWORD`。脚本以当前连接数据库为授权目标。
3. 将 [mesh.yaml](mesh.yaml) 和 [agent-nginx.conf.template](agent-nginx.conf.template) 放在目标主机的同一目录。在业务节点启用 `guangzhou` profile，在备份节点启用 `backup` profile，使用 `docker compose --env-file <私有配置路径>` 传入参数。先在备份机准备 `/var/lib/folio-mesh/workbench-socket`，属主和组均为 70，权限 0700。Cloudflare Gateway 的 L4 规则允许备份节点访问业务节点的 Agent Mesh 地址和端口，排在默认拒绝规则之前。
4. 在 K3s 创建 `folio-workbench` 命名空间和 `workbench-settings` ConfigMap。配置 `WORKBENCH_LISTEN`（私有 IPv4，端口 5199）与 `WORKBENCH_LAN`，并使来源网段包含监听地址。
5. 在同一命名空间创建两个 Secret。`workbench-runtime` 提供 `WORKBENCH_OPERATOR`、`WORKBENCH_PASSWORD_HASH`（运营密码的 bcrypt 摘要）和 `DATABASE_URL`（Unix socket `/production-db`，包含实际库名、角色和密码）。`workbench-tls` 提供带内网入口 IP SAN 的 TLS 证书和私钥。私有 CA 签发密钥由管理员保管。
6. 构建镜像并导入备份机 K3s。将节点上校验过的 socat 镜像标记为 [k3s.yaml](k3s.yaml) 指定的 `localhost/folio/workbench-relay:local` 后一起导入。

## 构建与更新

从仓库根目录运行，在备份机构建 linux/amd64 镜像。静态目录和二进制可在开发机编译后传输。

```sh
workbench_build=$(mktemp -d)
VITE_API_MODE=real VITE_WORKBENCH_SESSION=1 npm run build:workbench
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go -C apps/api build -trimpath -o "$workbench_build/workbench" ./cmd/workbench
cp -R apps/workbench/dist "$workbench_build/site"
cp deploy/workbench/Dockerfile "$workbench_build/"
```

将构建目录传到备份机。在备份机运行以下命令，`workbench_build` 指向传入的目录。

首次从内嵌生产参数的部署清单升级时，先按上文创建 `workbench-settings`、补齐 `workbench-runtime` 中的运营账号，并导入重新标记的 socat 镜像，再应用新的部署清单。

```sh
sudo docker build --pull=false -t localhost/folio/workbench:local "$workbench_build"
sudo docker save localhost/folio/workbench:local | sudo k3s ctr images import -
sudo k3s kubectl apply -f deploy/workbench/k3s.yaml
sudo k3s kubectl -n folio-workbench rollout restart deployment/workbench
sudo k3s kubectl -n folio-workbench rollout status deployment/workbench
```

配置更新、密码轮换或换证后重新启动 Deployment。Mesh 容器若重建，在两端重新创建对应 profile 的转发容器。

## 验收

- 从局域网使用 CA 校验 HTTPS，未登录时首页应跳转到登录页，工作台 API 应返回 401。登录后查看简报、作品和执行记录，再退出并确认会话失效。
- 验证跨站请求和非局域网来源返回 403。公网阅读站点的后台和运营 API 路径继续返回 404。
- 检查两侧 Mesh 转发容器和 socket。可向 Agent 发送经设计会被参数校验拒绝的空请求，响应 400 表示通道和路由已接通。
