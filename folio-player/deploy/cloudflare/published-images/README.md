# 公开作品图片

发布器在提交读者库事务前写入已验收的原图，并生成 240、360、480、640、800、1200、1280、1600 宽度档位的 WebP。编码沿用图片服务，质量为 82，实际宽度以原图为上限。每个对象使用 `published/v1/<sha256>-w<width>.webp`。上传冲突时核对已有对象的内容摘要，重复投递不会替换内容不同的对象。

Cloudflare Worker 将 `img.folio.example/i/*` 上符合尺寸参数的公开请求映射到私有 R2 桶。桶绑定名为 `PUBLISHED`。已有原图链接照常走图片服务。变体缺失时先请求源站的对应尺寸，转换失败时回退到原图。源站原图回退响应禁止缓存。带签名、认证或范围头的请求直达源站。

在同一图片域名配置精确 Worker 路由 `img.folio.example/pdf/folio-app.pdf`，将 R2 对象 `published/v1/pdf/folio-app.pdf` 提供给浏览器预览。该入口支持 GET、HEAD 和单段字节范围。桶继续保持私有，其他对象仍按原有图片路由访问。

## 回填与验证

从读者库的发布投影导出图片引用，使用 H5 的图片映射将归档引用解析成原图 SHA-256。输入每行一个 SHA-256，先用少量图片核对原图摘要、WebP 格式、宽高和线上响应，然后按批执行。

```sh
reader-release backfill-images < "$PUBLISHED_DIGESTS"
node --test deploy/cloudflare/published-images/worker.test.mjs
```

回填和接收器共用 `R2_IMAGE_ENDPOINT`、`R2_IMAGE_BUCKET`、`R2_IMAGE_ACCESS_KEY_ID`、`R2_IMAGE_SECRET_ACCESS_KEY`。密钥使用仅限图片桶的对象读写凭据，放入部署环境的受限文件。回填可使用现有 `IMAGE_ADMIN_URL` 私网入口，默认从 `https://img.folio.example` 读取。回填每完成一张图输出一行摘要，遇到失败退出。保存批次输入和完成日志可核对覆盖率并重跑。

比对 R2 对象清单与预期 SHA-256、宽度档位的笛卡尔积，确认对象大小均大于零。公网抽查原图下载的 SHA-256，再检查对应 WebP 的 `Content-Type` 和 `X-Folio-Image`，首访应为 `r2-MISS` 或已有缓存的 `r2-HIT`。网页核对 `currentSrc` 和实际显示宽度。Reader API 的 `FOLIO_R2_IMAGES=1` 让 iOS 5.0 按列表、详情和正文插画取图，正文接口同时返回原图链接以便发布验收。

需要回退时，关闭 Reader API 的 `FOLIO_R2_IMAGES`，停用本 Worker 的图片路由。若对象服务故障阻塞新发布，可从接收器移除 R2 凭据配置后重新投递，恢复后补跑相关摘要。回退保留已上传对象与既有原图。
