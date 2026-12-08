# 工作台联调记录

> 此文档保留纯 H5 改造前的记录。已移除组件的路径用于定位改造前的提交，当前运行方式见技术架构和运维手册。

2026-11-25 至 26 日的联调清单记录了简报、知识缺口和成本统计从前端临时计算迁移到服务端的过程。当前接口与字段见工作台接口契约（原路径 `docs/api-contract.md`），范围型缺口和展示文案可从 Gin 契约测试（原路径 `apps/api/internal/handler/workbench/api_test.go`）复核。

原始请求、当时的展示缺口、目录计数和备选方案见[历史联调清单](https://github.com/bluedao10000/player/blob/404a751b8e1fcbcd599e95d25a458d63c2a63926/docs/backend-requests.md)。
