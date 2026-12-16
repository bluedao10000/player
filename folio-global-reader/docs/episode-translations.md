# 新番自动翻译

Ops 在新番发布完成后写入摘要。macOS 登录用户的 LaunchAgent 每五分钟读取摘要和公开目录，任一变化即抓取当前网站的公开内容。每小时另做一次全量检查，覆盖只改了正文或场景的情况。睡眠、退出登录或断网期间会延迟，恢复后按当前内容补齐。机器需要可用的 SSH 身份和 Wrangler 授权。

同一作品内复用审核通过的同文译文。集数按语言格式化，保留已有的原名、引文和出处标记。其余新文案和命中的公开术语经 SSH 交给 Ops 的 Magpie，翻译后另发一次复核请求。每批最多尝试三次，已通过的批次缓存在本机。失败时下轮重试。密钥留在 Ops 容器内。

发布前检查全目录成员、语言、逐字段覆盖、原文摘要和审核摘要。持有共用发布锁期间，先上传版本对象并逐一回读，再核对变化页、目录、发布信号及当前线上版本，最后更新 tr/v1/current。切换后核查三语目录及变化页。若边缘节点尚未更新，状态标记 unverified，后续再验。清单缩减或外部切换版本会停止自动提升，需要人工核对。

## 安装与维护

私有目录默认为 ~/.local/share/folio/auto-translations。config.json 的 root 指向该目录，host 为 Ops SSH 主机，origin 为公开站点的 HTTPS 源，seed 和 seedRelease 对应已核验的初始审核目录与版本摘要。namespace、wrangler、wranglerConfig、lockDir 分别指定 KV 命名空间、Wrangler 可执行文件、配置文件与所有发布者共用的锁目录。使用绝对路径。首次安装需要目录下的 Node 24 可执行文件 node 和与线上一致的 state.json，初始只需 release 字段。配置和凭证不入库。

安装器复制当前工具到 runtime，后续 Git 切换不会改变运行版本。升级前检查任务空闲，再执行卸载和安装。首次安装跳过 bootout。

```sh
a="$HOME/.local/share/folio/auto-translations"
job="gui/$(id -u)/com.folio.episode-translations"
launchctl print "$job" | grep -E 'state =|last exit code|runs ='
launchctl bootout "$job"
python3 tools/install-translation-agent.py "$a/config.json"
```

无变化时静默退出。查看 errors.log、publisher.log、state.json 和 versions/<摘要>/report.json。版本对应的审核文件保存在 reviews，初始版本保存在 seed。自动发布不写 Git 工作区。离线验证可用仓库中的测试。

```sh
(cd apps/web && node --test test/*.test.mjs)
```

回滚前先暂停空闲任务并备份 state.json。使用 report.json 的 previous 和同一套发布配置执行 tools/translations.mjs rollback，传入 --release、--namespace-id、--promotion-lock-dir、--wrangler 和 --config。工具会验证目标清单及全部对象后再切换。核对线上结果、原文和本地审核文件后再将 state.json 对齐目标版本，排除触发故障的原因后重新安装任务。
