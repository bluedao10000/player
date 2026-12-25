# 公开作品图片和 PDF

将仅包含公开对象的 R2 桶绑定到 `media.folio.example`，允许站点跨域 GET、HEAD 和 Range。域名会暴露整个桶中的已知对象路径。签名原件、运营草稿、用户文档使用独立的私有存储。

- 图片使用 `/published/v1/<sha256>-w<width>.webp`，宽度为 240、360、480、640、800、1200、1280、1600。
- PDF 使用 `/published/v1/pdf/folio-app.pdf`。保留正确的 Content-Type，并用 Range 请求验证 206。
- H5 直接引用公开清单。旧版 iOS 使用原有的图片域名和路径，网关将匹配的匿名尺寸请求和旧 PDF 链接重定向至 R2。原图、未发布图片、签名、Cookie 和图片 Range 请求保留原来的服务路径。

## 发布与回填

接收器和回填共用仅限公开桶的 R2 对象读写凭据。运行 `reader-release backfill-images < "$PUBLISHED_DIGESTS"`，输入每行一个已验收的原图 SHA-256。逐一核对八个尺寸的对象均存在、非空且为 WebP，再将摘要加入 `apps/web/src/lib/published-images.json`。重新构建 H5、渲染网关并检查跳转和跨域响应。回退时从清单移除受影响的摘要并重新发布，保留既有对象供旧页面使用。
