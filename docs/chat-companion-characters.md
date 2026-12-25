# 国内 H5 聊天伴随角色 · 新增角色指南与覆盖表

> **当前状态：单角色已接入，双角色待验。**
> 生产注册表仅启用经过完整校准的 `apothecary-diaries-s3-2026/maomao`（猫猫 24 帧）。第二角色（如 `apothecary-diaries-s3-2026/jinshi` 壬氏）目前缺少公开已发布分集角色入口与真实图集素材，禁止在正式注册表中启用模拟包或换色替身；多角色通用播放与乱序隔离已通过本地 10 帧测试模拟包（`apps/web/test/fixtures/companion-mock-pack`）验证。

---

## 一、新增一个角色的操作步骤（零聊天组件/调度器改动）

新增第三个及后续角色只需准备素材包并在注册表加一行动态导入，**无需修改 `episode-roleplay.tsx`、`scene-stage.tsx`、`work-chat.tsx`、调度器或对话模型**：

1. **确认线上已发布角色身份**
   - 核对目标作品 `workSlug` 与 `world.characters` 中的标准 `canonicalCharacterSlug`（Ops 发布的 `cast-<sha256[:12]>` 会通过 `roleplay-cast.ts` 自动映射回标准 slug）。
   - 素材键固定为 `<workSlug>/<canonicalCharacterSlug>`（不同作品同名角色彼此隔离）。
2. **放入角色素材包目录**
   - 创建 `apps/web/src/features/worlds/companion/packs/<workSlug>/<canonicalCharacterSlug>/`，放入 4 个文件：
     - `atlas.png`：8-bit RGBA 透明精灵图集（禁止放进 `apps/web/public`，禁止使用 `/characters/...` 绝对路径）。
     - `atlas.json`：Aseprite JSON（`frames[]`、`meta.size`、`meta.frameTags[]`）。
     - `fallback.png`：8-bit RGBA 透明静态备用图（用于图集失败、软键盘收起与降级显示）。
     - `character.json`：配置 `schemaVersion: 1`、`workId`、`characterId`、`assetVersion`、`baseFacing`、`defaultAction`、`display`（含 `standingHeightPx` 与 `footPadPx`）、`actions`、`intentMap`、`moodMap`、`fallback`。新包**只强制要求有效的 `defaultAction`**，支持任意动作名、帧数、无眨眼待机、无行走原地出场。
   - 新增同目录入口 `index.ts`：静态导入 `character.json` / `atlas.json`，并用 Vite `?url` 导入 `atlas.png?url` 与 `fallback.png?url`（确保构建后以扁平带哈希的 `/assets/*.png` 产物输出，兼容 `deploy/activate-site.sh`）。
3. **注册懒加载入口**
   - 在 `apps/web/src/features/worlds/companion/registry.ts` 的 `PRODUCTION_PACK_LOADERS` 增加一行：
     ```ts
     '<workSlug>/<canonicalCharacterSlug>': () =>
       import('./packs/<workSlug>/<canonicalCharacterSlug>/index.ts').then(mod => mod.default),
     ```
4. **校验与测试**
   - 运行 `node apps/web/scripts/validate-companion-packs.mjs` 校验全部正式包（尺寸、透明边、帧矩形、时长与标签）。
   - 运行 `npm run check:node` 与 `node apps/web/test/chat-companion-browser.mjs` 验证生产构建打包与加载隔离。
5. **按白名单灰度开启**
   - 构建时显式配置 `VITE_CHAT_COMPANION_ENABLED=true` 与 `VITE_CHAT_COMPANION_ALLOWLIST=<workSlug>/<canonicalCharacterSlug>,...`。

---

## 二、角色覆盖表（2026-12-25 基线核对）

| 作品 Slug | 角色 | 标准 Slug / Ops 别名 | 线上公开角色入口 | 正式素材包 | 当前状态与缺口 |
| --- | --- | --- | --- | --- | --- |
| `apothecary-diaries-s3-2026` | 猫猫 | `maomao` / `cast-941326814856` | 已发布（第 9 集 `maomao`；第 10/11/12 集 `cast-941326814856`） | 已注册（24 帧 `idle/walk/shy/roll`，`2026.12.25-v1`） | **已接入**（默认关闭，白名单可控） |
| `apothecary-diaries-s3-2026` | 壬氏 | `jinshi` / `cast-a2bb4d05cccf` | **未发布**（第 9–12 集公开 status 均未返回壬氏） | **缺失**（无真实图集与静态备用图） | **待补入口与真实素材**（仅本地测试夹具验证通用播放器，未写入正式注册表） |
| `apothecary-diaries-s3-2026` | 赵迂 | `chou-u` / `cast-551cd3a18668` | 未发布 | 无包（保留作为第三种降级对照） | 自动维持原聊天头像与布局，不占空白条 |

---

## 三、开关、用户偏好与回退办法

- **默认状态**：功能默认关闭（`VITE_CHAT_COMPANION_ENABLED` 未设置或为 `false`）。关闭时不下载任何角色包 chunk 或 PNG、不启动 `requestAnimationFrame` 时钟、不占布局高度。
- **正式环境开关（构建时开关，需重新构建并发布）**：
  - `VITE_CHAT_COMPANION_ENABLED=true`：开启国内站伴随角色功能。
  - `VITE_CHAT_COMPANION_ALLOWLIST=apothecary-diaries-s3-2026/maomao`：按 `workSlug/canonicalCharacterSlug`（或 `workSlug/*`）白名单放量。
  - **注意**：当前国内静态站点没有服务端运行时总开关，线上开启或关闭均**需要重新执行 `npm run build:web`（及配套 `build:reader-api`）并发布**，不能承诺免发布即时关停。
- **本地 / 预览临时开关**：仅限本机回环域名（`127.0.0.1` / `localhost`）支持 URL 参数 `?companion=1`（或 `?companion=0`）与 `?companionAllow=...`，正式域名上不生效。
- **用户级隐藏偏好**：点击伴随区「隐藏」按钮后写入 `localStorage['folio.chat-companion.hidden'] = '1'`，立即停止动画时钟并记忆偏好；点击「显示小人」恢复。
- **测试/预发布回退步骤**：
  1. **静态包回退**：在回退到未开启版本时，恢复上一版本的 `index.html` 与 `folio-assets.html`（已发布的带哈希 `/assets/*` 保留兼容旧标签页），或以默认 `VITE_CHAT_COMPANION_ENABLED=false` 重新构建 `apps/web/dist/site` 与 `apps/web/dist/reader-api` 并成套切换。
  2. **确认无残留**：核对目标页无 `/assets/maomao-*.js`、`/assets/atlas-*.png` 请求且 `data-companion-stage` 不存在。
