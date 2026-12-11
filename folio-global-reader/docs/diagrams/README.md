# H5 架构与历史图集

三张主图以 2026-12-11 的 `main`（`7ed5c727` 及本地变更）为准。其他图保留各自记录的时间和状态。

| 问题 | 图 | 依据 |
| --- | --- | --- |
| 生产环境现在如何运行？ | [生产运维架构](production-ops.html) | 2026-12-05 杭州、广州、Cloudflare 和公网只读核查 |
| 一集现在怎样走到读者？ | [当前分集生产链](current.html) | sync、Go 知识库服务与 Agent 的现有入口 |
| 采集要改成什么样？ | [目标采集架构](target-collection.html) | [业务节点定时采集评审](../架构评审-业务节点定时采集.md) §4（待建设） |
| 哪些路径能跨信任边界？ | [部署与信任边界](deployment-boundaries.html) | [部署架构](../部署架构.md)、`deploy/origin`、`deploy/gateway`（目标拓扑，现网未核对） |
| 单一官方来源为什么能通过？ | [分集来源证据策略](source-evidence.html) | `source_evidence.go` 与四个 Go、一个 TS 入口 |

## Mermaid 图源

| 图源 | 视图 | 状态 |
| --- | --- | --- |
| [../architecture.mmd](../architecture.mmd) | 技术架构 | 当前代码与隔离验收 |
| [deployment.mmd](deployment.mmd) | 部署架构 | 已记录的杭州／广州路径、海外部署配置和待切换路径 |
| [production-ops.mmd](production-ops.mmd) · [production-ops-release.mmd](production-ops-release.mmd) | 生产请求路径与内容发布 | 2026-12-05 现网快照 |
| [target-deployment.mmd](target-deployment.mmd) | 目标部署（合并到业务节点） | 目标 |
| [media-platform.mmd](media-platform.mmd) | 目标图片架构 | 目标 |
| [business.mmd](business.mmd) | 知识库构建流程 | 历史快照 |
| [product.mmd](product.mmd) | 产品架构 | 当前产品能力 |
| [features.mmd](features.mmd) | 功能地图 | 基线 |
| [backlog.mmd](backlog.mmd) | 待开发功能 | 计划 |
| [delivery-2026-11.mmd](delivery-2026-11.mmd) | 2026-11 交付 | 历史 |

两站的公开内容可切换到同一只读快照服务，业务数据库继续分开管理。部署图的虚线标出隔离验收过的可选路径。线上边缘缓存、翻译 KV 的作品标识与修订，以及图片回源留待切换前验证。

每个节点用一行 `%% 节点ID | 职责或验收含义 | 仓库相对源码路径` 记录证据。CI 使用[离线检查](../check.py)检查链接及源码路径。需要用 Mermaid 逐图核对实际节点时，在本地使用下方渲染环境运行 `node docs/diagrams/render.cjs --check`。

## 重绘 Mermaid

在 `folio-global-reader/` 下使用临时工具目录。运行应用和阅读文档都不需要这些依赖。

```sh
diagram_tools=$(mktemp -d)
npm install --prefix "$diagram_tools" mermaid@11.17.2 playwright@1.62.1
NODE_PATH="$diagram_tools/node_modules" CHROME_CHANNEL=chrome node docs/diagrams/render.cjs --architecture
```

以上命令生成三张 Mermaid 图的 SVG 和离线交互图集 `docs/architecture.html`。加上 `--check` 可只验证这三张图。渲染文件由本地生成。

只重绘单个视图时，在命令末尾加 `backlog`、`delivery` 或 `product-progress`。

## 校验 HTML 图

在窄屏和桌面尺寸打开改过的 HTML 图，检查文字是否越框、标签或连线是否遮挡节点，以及窄屏能否横向浏览。
