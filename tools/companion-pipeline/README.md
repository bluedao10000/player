# Folio Chat Companion 批量制图与 Ops CDN 分发流水线

将「线上作品/角色目录 → Q 版参考图与多动作精灵图生成 → 自动抠图对齐与硬门禁质检 → Ops 审核入库 → R2 CDN 独立分发 → H5/多端零发版上线」串成一条幂等、可断点续跑的流水线。

## 目录分工

| 脚本 | 职责 |
| :--- | :--- |
| `sync_catalog.py` | 拉取线上（或本地快照）作品与角色目录、下载官方立绘并生成每角色 `spec.json` 与 `roster.json` |
| `generate_batch.py` | 带上限控制（`--max-images`）和回执幂等的批量生图器，支持 `prompt-pack` / `gemini` / `openai`（Magpie）/ `ark` |
| `normalize_pack.py` | 通用角色无关的抠图去紫边/去绿边、跨动作等比缩放、躯干居中、脚底对齐、`atlas.png/json` + `fallback.png` + `character.json` 编译及 QA 接触表生成 |
| `run_batch.py` | 统一入口：串联 `sync` / `generate` / `normalize` / `review`（生成可视化动画验收页 `review.html`）/ `stage-ops` |

## 标准操作流程

```bash
# 1. 同步线上作品目录与角色立绘到本地工作区（幂等，已存在资产不会覆盖）
python3 tools/companion-pipeline/run_batch.py sync \
  --workspace .local/companion-batch \
  --api-origin https://www.example.org \
  --image-origin https://img.example.org \
  --preset full

# 2a. 零费用导出 Prompt 包（交给 Nano Banana 3 子代理或人工生图）
python3 tools/companion-pipeline/run_batch.py generate \
  --workspace .local/companion-batch \
  --provider prompt-pack \
  --character apothecary-diaries-s3-2026/jinshi

# 2b. 或直接调用生图 API（强制带上限，支持 --dry-run 预览）
python3 tools/companion-pipeline/run_batch.py generate \
  --workspace .local/companion-batch \
  --provider gemini \
  --character apothecary-diaries-s3-2026/jinshi \
  --max-images 5 --dry-run

# 3. 批量抠图、脚底对齐、导出标准角色包并过 Node 校验门禁
python3 tools/companion-pipeline/run_batch.py normalize \
  --workspace .local/companion-batch

# 4. 生成可视化验收面板并浏览器肉眼复核
python3 tools/companion-pipeline/run_batch.py review \
  --workspace .local/companion-batch

# 5. 提交到 Folio Ops 审核并发布到公共 R2 CDN（无需重新构建前端！）
python3 tools/companion-pipeline/run_batch.py stage-ops \
  --workspace .local/companion-batch \
  --ops-origin http://127.0.0.1:3000 \
  --character apothecary-diaries-s3-2026/jinshi
```

也可以直接使用 Ops CLI 直接完成入库、审核与 CDN 发布（包括迁移现有猫猫包到 CDN）：

```bash
npm --prefix apps/ops run companion:publish -- \
  --pack-dir apps/web/src/features/worlds/companion/packs/apothecary-diaries-s3-2026/maomao \
  --approve --publish --enable-global
```
