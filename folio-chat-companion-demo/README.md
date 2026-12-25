# Folio 时光 · 猫猫 24 帧动作精灵图与独立聊天页 Demo

本目录（`folio-chat-companion-demo/`）是独立可离线运行的 H5 角色陪伴聊天 Demo，用于验证《药屋少女的呢喃》猫猫（`maomao`）单角色、4 组动作共 24 帧的 Q 版精灵图一致性、动作自然度与上下文表演贴合度。

本工程完全独立于 Folio 正式代码库，不修改正式聊天页、后端、根依赖或生产配置；安装依赖后可完全离线运行，用户发消息时不会调用任何生图服务。

---

## 1. 快速启动与命令

```bash
cd folio-chat-companion-demo
pnpm install
pnpm dev              # 开发模式，默认 http://127.0.0.1:4173
```

构建与全套验收命令：

```bash
pnpm typecheck        # TypeScript 严格类型检查
pnpm test             # Vitest 状态机、上下文语义与配置隔离单测
pnpm build            # 生产构建（输出 dist/）
pnpm preview          # 本地预览构建产物 http://127.0.0.1:4173
pnpm sprites:normalize # 从 art/source/ 或 art/raw/ 重新切帧、统一缩放并合图
pnpm sprites:validate  # 断言 24 帧、4 标签、连续索引 0–23 与真实 RGBA 透明通道
pnpm qa:browser       # Playwright 多视口浏览器验收 + 真实无声录屏
```

---

## 2. 美术素材生成、参考图核对与切帧流水线

### 2.1 模型与工具说明

- **生图模型**：`gemini-nano-banana-3`（通过当前环境内置的 `generate_image` 工具调用，沿用已授权额度，项目内不含任何密钥或个人路径）。
- **工具差异记录**：当前本机未安装 `danicat/game-studio` MCP 服务，且内置 `generate_image` 工具未暴露独立 `background: "transparent"` 参数，同时单次 `ImagePaths` 上限为 3 张。因此：
  1. 沿用 `danicat/game-studio` 的两阶段方案与 `#FF00FF` 纯洋红平铺色键规范生成 4 组原始动作图（猫猫主色调为绿衣、深青绿发与暗酒红裙，纯洋红 `#FF00FF` 与角色配色零重叠）。
  2. 通过本地等效脚本 `scripts/normalize_sprites.py` 完成边缘洪泛抠图、发辫封闭缝隙洋红清理、3px 边缘去溢色（despill）、统一站姿比例缩放（绝不把翻滚蜷缩帧拉大到站姿高度）、核心躯干居中（35%–72% 纵带）、脚底贴地（`pad=8`）以及标准 Aseprite JSON 与深浅双底 QA 总览图导出。
  3. 每张输出帧经 `scripts/validate_atlas.mjs` 断言 `alphaMin === 0` 且 `alphaMax >= 200`，在深色（`#0b0e1a`）与浅色（`#f3f2ec`）底上均无白边或粉边。

### 2.2 12 张参考图使用分类（原始参考图保持只读，不打包入前端）

| 类别 | 编号与文件 | 实际用途与说明 |
| --- | --- | --- |
| **标准图直接输入模型** | `01-full-body.png`、`03-profile.jpg`、`11-chibi-full.jpg` | 按顺序作为 `art/reference.png` 的 3 张图像输入：01 定绿衣/浅绿袖口/交领/紫红裙/鞋配色；03 定右侧侧脸、发髻与蓝发带（转朝右）；11 独占 Q 版约 2 头身比例。 |
| **目视核对与提示词编码** | `02-front.jpg` | 因工具 `ImagePaths` 上限为 3 张，未与另三张同批传图；将其平刘海、蓝紫渐变瞳、鼻梁雀斑、双侧红青珠发辫与平静神态完整写入提示词，并与 `art/reference.png` 及 80px 缩略图逐项目视对齐通过。 |
| **结构与害羞目视复核** | `04-color-views.jpg`、`06-blush.jpg`、`09-turnaround.jpg`、`10-faces.jpg` | 04/09 核对左衽交领、右腰系带与发髻衔接；06 取视线偏移与双颊红晕（去粉底/光斑/大笑）；10 核对低头理袖与抬眼角度。 |
| **对比排除与简化参考** | `05-delighted.jpg`、`07-unimpressed.jpg`、`08-surprised.jpg`、`12-chibi-surprise.jpg` | 仅作对比与小尺寸五官简化参考，确保待机不张嘴大笑、害羞不画成无语嫌弃；本轮不为欣喜、嫌弃、惊讶单独出帧。 |

> **四组动作生图输入**：`idle`、`walk`、`shy`、`roll` 全部严格以冻结的 `art/reference.png` 为唯一造型参考；具体提示词与局部返修记录详见 `art/generation-log.json`。

### 2.3 24 帧验收与局部返修摘要

| 动作 | 网格与索引 | 帧时长（配置覆盖） | 核对与返修记录 |
| --- | --- | --- | --- |
| `idle` 待机 | 2×2 · `0–3` | `[1050, 720, 90, 860]ms`（每 2–3 次呼吸自然眨眼一次） | 一次通过。身高稳定 `224px`（0px 跳变），头宽 `103px`，躯干抖动 `0.12px`。 |
| `walk` 行走 | 4×2 · `4–11` | `100ms × 8`（水平位移与步态相位同源同步） | 首版第 8 帧（`walk[7]`）手臂未提前回摆；单格重画 `art/source/walk_frame8_chroma.jpg` 并按站姿比例放回，左右臂腿清晰交替，躯干抖动 `0.89px`。 |
| `shy` 害羞 | 2×2 · `12–15` | `[220, 260, 440, 260]ms` + 220ms 轻停顿回待机 | 一次通过。视线偏开 → 脸红缩肩 → 低头理左袖口 → 悄悄抬眼，84px 尺寸下红晕与理袖清晰可辨，无粉光无嫌弃脸。 |
| `roll` 翻滚 | 4×2 · `16–23` | `[110,110,115,120,120,125,130,130]ms`（共 `0.96s`，推进 `1.25` 身位） | 首版第 4、5 帧朝向偏后滚且近重复；单格重画 `roll_frame4_chroma.jpg`（肩背着地倒立蜷缩，`0.71×` 站高）与 `roll_frame5_chroma.jpg`（弧背翻过脚向右下摆，`0.78×` 站高），保留真实 Q 版身量与顺时针前滚接触顺序。 |

最终成品图集位于 `public/characters/maomao/atlas.png`（`2048×768`，8-bit RGBA，约 `913 KB`）与 `public/characters/maomao/atlas.json`，附带 `fallback.png` 与 `character.json`。

---

## 3. 重做单个失败动作、重新合图与添加新角色

### 3.1 重做单个失败动作或单帧修补

1. **重做整组动作**（例如重画 `shy`）：将新生成的 `#FF00FF` 底或透明 PNG 放入 `art/source/shy_chroma.png`（或直接替换 `art/raw/shy.png`），然后执行：
   ```bash
   pnpm sprites:normalize
   pnpm sprites:validate
   ```
2. **仅重画单个坏帧**（不破坏同组已通过帧）：将单帧图放入 `art/source/`，在 `art/calibration.json` 的 `frameSourceOverrides` 中指定 `"<tag>:<localIndex>"` 与 `targetHeightRatio`（站姿填 `1.0`，蜷缩帧按真实头径比例填写），随后执行 `pnpm sprites:normalize && pnpm sprites:validate` 并检查 `art/qa/contact-sheet.png`。

### 3.2 添加新角色包（无需改动聊天组件）

聊天界面与调度器完全按 `characterId` 读取资源包，不包含角色专属硬编码。添加新角色（如阿澪）只需：
1. 新建 `public/characters/<characterId>/`，放入 `atlas.png`、`atlas.json`、`fallback.png` 与 `character.json`。
2. 在 `character.json` 的 `intentMap` 中将统一语义意图（如 `bashful_react`、`playful_tumble`、`curious_step`）映射到该角色自己的动作标签（例如仓库已内置 `public/characters/alio-mock/character.json`，将 `bashful_react` 映射为 `hat_pull` 并配置安全回退 `idle`，供单测和演示工具验证配置可替换性与会话隔离）。

---

## 4. 本地模拟对话规则覆盖范围

离线对话引擎位于 `src/engine/dialogueEngine.ts`，维护短期会话状态（`topic`、`referent`、`emotionalTone`、`quietRequested`、`recentAnswers`、`seed`），自由文本与内置场景走同一链路：

- **已覆盖语义模式**：
  - 优先安静陪伴门禁：识别难过、低落、委屈、嘲笑纸条、语义转折（「我装得很开心，其实很难过」）及显式安静/别说话请求（返回 `…`），进入 `quiet_companion` 并抑制翻滚与主动走动。
  - 同句异情指代消解：承接「稀有种子/草药」前情时，「你想看看吗？」「要给你看一眼吗」触发 `warm` + `curious_step`（靠近半步）；承接「嘲笑纸条/难受」前情时，同一句话触发 `quiet_companion`（原地陪伴）。
  - 害羞归因区分：点破猫猫脸红触发 `flustered` + `shy`；用户自述或否定（「我脸红是因为跑步，和你没关系」）保持 `calm` + `idle`。
  - 翻滚语境与否定门禁：轻松语境下明确邀请软垫打滚触发单次 `roll`；处于难过/安静语境，或否定/仅引用（「别打滚」）时不触发。
  - 换答（`换个回答`）：沿用同一 `turnId`、生成新 `requestId`，从确定性种子候选池中选取不同台词并重新触发动作；延迟旧回复在重置会话后由 `sessionEpoch` 拦截丢弃。
- **已知边界**：当前为离线规则 + 短期指代状态机，不含真实大模型推理；对超出上述意图的开放式长剧情提问，会保持猫猫口吻给出自然保守回应并维持 `calm / idle`。

---

## 5. 参考项目、版本、借鉴点与依赖清单

### 5.1 实际阅读的外部参考项目

| 项目 | 核对版本/分支 | 许可证 | 实际阅读文件 | 本 Demo 借鉴点 |
| --- | --- | --- | --- | --- |
| [danicat/game-studio](https://github.com/danicat/game-studio) | `61c90ea9` (`v0.11.1`) | Apache-2.0 | `skills/game-art/SKILL.md`、`skills/sprite-animation/SKILL.md`、`mcp/server.go`、`mcp/sprite/normalize.go` | 先冻结标准图再出动作图、先试点 `idle/walk` 再出余组、色键透明管线、多网格统一缩放与核心躯干居中、Aseprite JSON 与 QA 总览图规范。 |
| [lars-rooij/webmeji](https://github.com/lars-rooij/webmeji) | `main` | The Unlicense (Public Domain) | `webmeji.js` | 沿输入框上沿的水平边界活动、碰边转向、拖拽与放手后落稳（范围收敛为聊天输入框上沿安全区）。 |
| [tonybaloney/vscode-pets](https://github.com/tonybaloney/vscode-pets) | `main` | MIT | `src/panel/states.ts` | 单一调度器管理角色位置、朝向、状态切换、打断与恢复。 |
| [moeru-ai/airi](https://github.com/moeru-ai/airi) | `main` | MIT | `packages/stage-ui/src/components/scenes/Stage.vue` | 将情绪/意图解析与具体动画播放解耦，隔离外部输入与实际舞台动作。 |
| [backnotprop/codex-pets-react](https://github.com/backnotprop/codex-pets-react) | `main` | MIT | `src/lib/SpriteAnimator.tsx`、`src/lib/petReducer.ts` | 单次动作（`once` + `then: "idle"`）结束回待机机制，并补充 `playNonce` / `requestId` 去重以支持连续两轮同名动作重播。 |
| [pixijs/pixijs](https://github.com/pixijs/pixijs) | `dev` | MIT | 仅查阅 `LICENSE` 与 `AnimatedSprite` 思路 | 未引入依赖；本项目采用轻量 Canvas 2D 共享播放器即可满足高 DPI 清晰度与单时钟位移同步。 |

### 5.2 直接运行与开发依赖

- 运行依赖：`react`、`react-dom`
- 开发与验证依赖：`typescript`、`vite`、`@vitejs/plugin-react`、`vitest`、`jsdom`、`playwright-core`
- 本地素材处理环境：Python 3 + `pillow`、`numpy`（通过 `uv run` 按需运行）、`ffmpeg`（视频转码为 H.264 MP4）

---

## 6. 未来接入 Folio `SceneChat` / `WorkChat` 的最小改动

1. 在 `folio-player/apps/web/src/features/worlds/` 中引入共享的 `<SpriteCanvas>` 与 `companionScheduler` 模块（约 2 个无副作用文件），资源包放置于静态目录 `public/characters/<characterId>/`。
2. 在 `episode-roleplay.tsx` 的 `SceneChat` 中，于 `onTurn` 拿到新回复（或 `reroll` 替换最后一轮）时，将 `{ workId, characterId, sessionId, turnId, requestId, mood, cue, answer }` 经 `normalizeRoleplayReply` 送入调度器；首次恢复历史会话时把已有 `requestId` 预标记为已消费，不补播入场与历史动作。
3. 在 `scene-stage.tsx` 与 `work-chat.tsx` 的输入框容器（`.scene-compose` / `.wc-fan-dock`）上方挂载 `pointer-events: none` 的小人活动条，并直接复用 `scene-stage.tsx` 现有的 `window.visualViewport` 软键盘检测与 `following` 滚动状态（上滑读历史时自动靠边、软键盘弹出时缩回顶栏静态小头像）。
