# 世界运行时选型：木叶样板先用什么，何时值得换

**建议：图文是底座，Three.js + WebGL 2 是第一个要测的 3D 基线；Go 预生成世界，浏览器负责观看。** 木叶样板的验证单位不是空场景的 FPS，而是读者从作品进入村落，找到演习场，切换故事阶段，选中人物或事件，再回到正确的章节段落。无 GPU、无 JS 或中途退出 3D，仍应能完成阅读。R3F 和 Drei 是组织 Three 场景的可选层，不是替换其渲染器；Rust/WASM 首先竞争一个已定位的 CPU 热点，不竞争整个读者页面。

这是截至 **2026-11-29** 的选型建议，不是已采购、接入或跑分的结论。下文「已发布」以注册表或固定源码为据，「上游验证」只覆盖作者报告的用例和环境，「预算」与「成本」分别是待验门槛和估算。当前 [Web 依赖](../../apps/web/package.json) 使用 React 19.3，并未声明这些 3D 引擎；[现有阅读链](../技术架构.md) 的 UUID、slug、已选图片地址、`return_to.href` 和 `passage-*` 锚点都应保留。iOS 是[原生读端](../../apps/ios/README.md)，不是已经接入 WKWebView 的 3D 客户端。

## A. 浏览器优先：先比较能直接承载同一张地图的方案

| 候选与实际发行（日期均为 2026 年） | 能力及浏览器证据 | 适配成本与决定 |
|---|---|---|
| **Three.js**，[three 0.187.0](https://registry.npmjs.org/three/0.187.0)，10-30 | [r187 WebGLRenderer](https://raw.githubusercontent.com/mrdoob/three.js/r187/src/renderers/WebGLRenderer.js) 使用 WebGL 2，r163 起不再支持 WebGL 1；[WebGPURenderer](https://raw.githubusercontent.com/mrdoob/three.js/r187/src/renderers/webgpu/WebGPURenderer.js) 尝试 WebGPU，可退 WebGL 2。两种 renderer 不是同一条材质/后处理管线。[GLTFLoader](https://raw.githubusercontent.com/mrdoob/three.js/r187/examples/jsm/loaders/GLTFLoader.js) 支持为 glTF 配接 Meshopt、Draco、KTX2 解码器。 | **首测**：一张 canvas、相机、地形、房屋与树木实例、拾取热点即可。不靠游戏主循环管理章节、路由或焦点。先显式选 WebGL 2；有明确收益才测另一渲染器。 |
| **React Three Fiber（R3F）**，[@react-three/fiber 9.8.2](https://registry.npmjs.org/@react-three%2Ffiber/9.8.2)，10-14 | [源码](https://github.com/pmndrs/react-three-fiber/tree/v9.8.2) 是 React 的 Three renderer；浏览器能力取决于所建 Three renderer。[按需渲染](https://r3f.docs.pmnd.rs/advanced/scaling-performance) 支持 `frameloop="demand"`，直接改相机后需 `invalidate()`。该版本 peer 范围包含当前 React 19.3。 | **可选**：地点、切片、挂载周期用组件表达；拖动相机、实例矩阵更新走 ref/批操作，不逐帧 `setState`。与裸 Three 比同一帧耗时和包量。 |
| **Drei**，[@react-three/drei 10.7.9](https://registry.npmjs.org/@react-three%2Fdrei/10.7.9)，09-25 | [源码](https://github.com/pmndrs/drei/tree/66b9bda91eee0ae98837e16c053888c34341421e) 是 R3F 上的辅助组件而非另一引擎；[Instances 文档](https://drei.docs.pmnd.rs/performances/instances) 说明实例共享 draw call，但声明式实例仍耗 CPU，海量植被宜直接用 `THREE.InstancedMesh`。浏览器后端随 R3F/Three。 | **按需**用相机控制、加载或少量实例组件；高频矩阵和大批量植被不必组件化。不为几个热点引入整套辅助层。 |
| **Babylon.js**，[@babylonjs/core 9.38.0](https://registry.npmjs.org/@babylonjs%2Fcore/9.38.0)，11-26 | [固定源码](https://github.com/BabylonJS/Babylon.js/tree/9.38.0)；[WebGPU 接入](https://doc.babylonjs.com/setup/support/webGPU) 是异步初始化独立引擎，WebGL 仍是可选路径；[thin instances](https://doc.babylonjs.com/features/featuresDeepDive/mesh/copies/thinInstances) 批量矩阵减少 JS 对象，但通常按整组裁剪。 | 若样板演化为需要碰撞、角色动画与场景工具的持续互动体验，优先做 **JS 引擎替代对照**。现有 mesh、材质、命中结果及销毁流程要重新适配；别启动两个引擎来实现降级。 |
| **PlayCanvas Engine**，[playcanvas 2.24.3](https://registry.npmjs.org/playcanvas/2.24.3)，11-23 | [引擎源码](https://github.com/playcanvas/engine/tree/v2.24.3)、[图形后端](https://developer.playcanvas.com/user-manual/graphics/) 与[资产能力](https://playcanvas.com/products/engine)：实体/组件、glTF、按需加载、硬件实例化；WebGPU 路径可退 WebGL 2，但 compute 特性不能由此变成 WebGL 2 能力。 | 若美术需要编排实体、灯光和资产，值得用一套资产复做演习场。开源运行时不等于必须使用托管 Editor；另计编辑器工作流、权限和导出成本，不把编辑器工程当发布事实。 |

## B. Rust/WASM：区分图形 API、完整引擎、兼容层和算法库

| 对象与可追溯版本 | 已有证据／尚未证明 | 木叶样板中的位置 |
|---|---|---|
| **Rust + wgpu**，[wgpu 30.0.2](https://crates.io/api/v1/crates/wgpu/30.0.2)，2026-11-12 | [固定源码的平台表](https://github.com/gfx-rs/wgpu/tree/v30.0.2) 将浏览器 WebGPU 列为一等支持，WebGL 2 为降级、尽力支持；需相应构建特性。wgpu 是 Rust 图形 API，不给业务一个现成的相机、场景编辑、glTF 资产管理或可访问性层。 | **研究对照**：若大量定制几何、渲染提交确有成本，试同一画面。自持着色器、管线、资源驻留、拾取、设备丢失处理；不能用原生 Metal/Vulkan 演示替浏览器成绩。 |
| **Bevy**，[0.20.1](https://crates.io/api/v1/crates/bevy/0.20.1)，2026-10-28 | 完整 Rust ECS 引擎；[示例及 Web 构建说明](https://raw.githubusercontent.com/bevyengine/bevy/v0.20.1/examples/README.md) 有 glTF、动画等实例。此版标注 WebGPU 仍属实验；启用 `webgpu` 覆盖 `webgl2`，不是一份包自动回退。[Window.canvas](https://raw.githubusercontent.com/bevyengine/bevy/v0.20.1/crates/bevy_window/src/window.rs) 可指定宿主画布。 | **独立重交互场景备选**：可嵌入不等于轻量 React 组件。须证明按路由加载、退出释放循环和 GPU 资源、触屏/键盘焦点归还；若发双构建，须验证选择器和两份缓存。 |
| **WAMR3D**，`aymen94/wamr3d`，[npm wamr3d 0.9.5](https://registry.npmjs.org/wamr3d/0.9.5)，2026-11-11 | [对应发行提交与示例](https://github.com/aymen94/wamr3d/tree/6922212f4bde397710e9d0a04a9a1211a790fcf5)：Rust/WASM 核心，JS 句柄/批量 API 或 Three 风格 `compat`，自有 WebGPU/WebGL 2 渲染器。不是 [Wasm Micro Runtime（WAMR）](https://github.com/bytecodealliance/wasm-micro-runtime)。[上游状态表](https://raw.githubusercontent.com/aymen94/wamr3d/a5b347390afe8ebd3b0fbf84252e7003043b06b1/STATUS.md) 记录 0.9.5 在 Windows/Chrome 的视觉样例为 WebGPU 39/39、WebGL 2 36/39；只测过 Chromium，TSL 未移植，GLTFLoader 插件钩子不齐。 | **实验**：用相同实例与材质复测两后端，再测 Safari/WKWebView；对比视觉、内存、交互和生命周期，不能从上游画面对齐率推断兼容 R3F、Drei 或 iOS。 |
| **threers（无连字符）**，`eugenehp/threers`，[Rust v0.1.2](https://github.com/eugenehp/threers/releases/tag/v0.1.2)，2026-11-26；[JS 包 @threers/threers 0.0.12](https://registry.npmjs.org/@threers%2Fthreers/0.0.12)，2026-11-10 | [该 tag 的 Web 说明](https://raw.githubusercontent.com/eugenehp/threers/v0.1.2/docs/web.md) 有 WASM、wgpu、异步初始化、WebGPU/WebGL 2 对照场景及可选构建特性；[对照工具](https://raw.githubusercontent.com/eugenehp/threers/v0.1.2/docs/parity.md) 可比同场图片。**crate 与 npm 不同版**，npm 元数据声明 `three: ^0.165.0` peer，不可把 Rust 主线文档等同此 JS 包。不是 [oneilltomhq/three-rs](https://crates.io/api/v1/crates/three-rs/0.3.0)，也不是 [three-rs/three 的 crate three](https://crates.io/api/v1/crates/three/0.4.0)。 | **实验**：分别锁定 JS 包或自行构建 v0.1.2，再验 loader、拾取、色彩和浏览器矩阵。名称与 `THREE.*` 外观不是二进制兼容、插件可移植或当前 Three r187 已支持的证据。 |
| **urath**，`LachyFS/urath`，[Rust crate urath 0.1.0](https://crates.io/api/v1/crates/urath/0.1.0)，2026-03-22 | [固定源码](https://github.com/LachyFS/urath/tree/550c2572506220901df54915ed6b3fc10cfda3dc) 的 `urath-core` 是 Rust 体素 mesher；[Three 集成包清单](https://raw.githubusercontent.com/LachyFS/urath/550c2572506220901df54915ed6b3fc10cfda3dc/packages/urath/package.json) 为 `@urath/threejs` 0.1.0，peer 仅 `>=0.172.0 <0.173.0`。上游说明用本地 tarball 安装，本次公共 npm 查询未取到该包。上游的[预览范围](https://raw.githubusercontent.com/LachyFS/urath/550c2572506220901df54915ed6b3fc10cfda3dc/packages/urath/README.md)：WASM worker 表面网格化、GPU 射线/体渲染，WebGPU、流式与自适应 LOD 尚未实现。有 Chromium 测试，不是 iPhone 验收。 | **体素插件，不是通用世界引擎，也不是 Urho3D**。只在有编辑地形需求时隔离旧版 Three 做试验；对手工低模房屋，直接消费预制网格，不引入第二份 Three。 |
| **Rust/WASM 程序化几何**（方法，不存在统一的「Geometry 引擎」） | 例如 [lyon_tessellation 1.0.23](https://crates.io/api/v1/crates/lyon_tessellation/1.0.23) 做路径三角化，[noise 0.9.0](https://crates.io/api/v1/crates/noise/0.9.0) 生成带种子的噪声；通过 [wasm-bindgen](https://github.com/wasm-bindgen/wasm-bindgen) 暴露批处理函数。这些源码/发行证明有算法，不证明在手机上比 JS 快。 | **优先于换引擎的实验**：对可变道路轮廓、地形分块，Worker 一次输入种子/轮廓、输出顶点和索引的 typed arrays；渲染、交互仍用原路径。固定道路或地形改用发布时烘焙。 |

**成熟度分开判断。** Three/R3F/Drei、Babylon、PlayCanvas 有正式分发、文档和可检查的后端，适合做产品验证；不代表任一真机已通过。wgpu/Bevy 有明确的原生及 Web 源码，但前者是底层设施，后者的 Web 构建限制不能用原生生态抵消。WAMR3D/threers 的公开版本与例子足以列入试验，不足以承诺升级周期、R3F 兼容或维护响应；urath 的预览与窄 peer 范围把风险进一步集中在版本耦合。npm 解包体积、仓库星数、桌面演示 FPS 均不作入选依据。

## C. Go、JS、WASM 如何分工

| 环节 | 首选位置与输出 | 不该承担的事 |
|---|---|---|
| 生成世界、布局与空间计算 | Go 发布任务按蓝图版本、种子和规则版本生成地块、道路、建筑位姿；校验坐标范围、地块冲突、空间索引、连通分量和热点回链。结果按区域切片并散列。推演位置与故事事实分字段保存。 | 不把渲染器实例 ID 写入 PostgreSQL；不让读者打开页面时临时重算整个村落。 |
| 寻路和活动 | 静态路网在 Go 建邻接表、算可达性或典型路线；客户端 JS 为一次点击求局部 A*，绘制路线。避让、人群模拟不是阅读样板的前置功能。 | 逐帧碰撞不经 Gin 来回；位置不应反向「证实」某角色在该幕出场。 |
| 资产调度 | Go 生成依赖清单：内容摘要、变体、尺寸、优先级、分块和降级图；读者端按视野、设备和用户动作排队、取消、释放。发布状态仍由既有服务决定。 | 后台预测不能替代客户端内存水位、断网判断或 GPU 上传调度。 |
| 实时显示与选择 | JS/TS 承接 DOM、相机、指针、URL、无障碍、内容卡与渲染 API；位姿按帧批量提交，静止暂停。不随每帧触发 React 整树更新。 | 不让 WebGL 上下文持有唯一的地点、切片或进度状态。 |
| 密集可变计算 | 先以 JS Worker/TypedArray 对照；只把剖析出的成批 CPU 函数移入 Rust/WASM。纳入分配、跨边界复制、Worker 往返和 GPU 上传耗时；`postMessage` 可 transfer，不代表 WASM 线性内存处处零拷贝。 | 不因 Go 已部署就再下载 Go runtime；[Go `js/wasm` 文档](https://go.dev/wiki/WebAssembly) 要求匹配版 `wasm_exec.js` 与 JS 宿主。Go/WASM 仅在复用既有复杂算法、体积/时延胜出时与 Rust/WASM 同测。 |

## 上线前要回答的十个问题

1. **瓶颈真在 JS 吗？** 在同一手机记录从「进入村落」到可点热点的瀑布和 trace：下载、解析、WASM 编译（若有）、解码、布局、首个 GPU 上传分别计时。交互卡顿另看主线程长任务与帧间隔；若耗时是下载贴图，改 Rust 没有对症。
2. **Three 慢在 CPU 还是 GPU？** 固定相机回放，先保持分辨率和可见像素、只合批以减少提交；再保持几何和提交数、只降 DPR/关阴影。前者改善提示 CPU 提交或遍历压力，后者改善提示填充/着色压力。交叉检查 `renderer.info`、CPU profile，支持时记录异步 GPU timer；无 GPU timer 时标「推断」，不把 rAF 间隔当 GPU 时间。
3. **WASM 能缓解哪段 CPU？** 相同输入输出对比主线程 JS、Worker JS、Worker Rust/WASM、Go 离线预生成。分冷启与热态，同时核对拓扑/哈希或浮点误差。只有含通信在内的热点 p95 至少改善 30%，且有可见的交互/帧时收益、仍过下载与内存门槛，才接受新增模块；GPU 着色慢不走此门。
4. **wgpu 在 H5 比 Three 更好吗？** 此刻无这样的项目证据。wgpu 在网页仍受浏览器后端、驱动和设备限制。保持同一后端、实例数、画质、相机、剔除和分辨率，再比较 JS/WebGPU 与 Rust/wgpu/WebGPU；另测 WebGL 2 两端。不要把「JS/WebGL 对 Rust/WebGPU」的混合差异归因于语言。
5. **Bevy 可嵌入阅读页吗？** 能把指定 canvas 交给 Bevy，但须提供单独入口、只交换 `selectLocation`/`openPassage` 等语义事件，不跨边界镜像每个 ECS 实体。冷加载、连续进出、页面前后台恢复、滚动与浏览器返回都过关，才讨论取代薄适配层。
6. **哪些交给 Go？** 发布前可重放、可缓存、跨读者复用的生成、布局、空间校验、路径预计算和资产分级；输入/输出有种子、算法版本和内容摘要。跟视点、设备、触控有关的部分留客户端；服务断开时已发布静态内容仍可读。
7. **iOS WebView 能跑吗？** [WebKit 的 Safari 26 发布说明](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) 记录了 iOS 上的 WebGPU 支持，不是最低支持 iOS、任意 WKWebView 或具体引擎的保证。分别在 Safari 和目标壳 HTTPS 实站请求 adapter/device，试建管线并画可读回的一帧；失败再试独立 WebGL 2 路径，context lost/页面进后台也要恢复或回退。原生读者无壳时照常用 SwiftUI 回跳。
8. **低端机怎么逛？** 默认可读的地点目录/二维示意，主动进入才请求 3D。低档 DPR 1、半径分块、实例化、烘焙光、无实时阴影/后处理；减少动态装饰而非删除事件与出处。设备过热、节电、掉帧时降一档，仍不达标回二维并保留地点、切片和返回位置。
9. **如何压缩、缓存、按需加载？** 初始只送当前区域；GLB 网格以 Meshopt 或 Draco 作 A/B，纹理以 KTX2/Basis 对常规纹理作 A/B（解码器成本一并计入）。先低 LOD，空闲才取相邻区；取消旧请求、复用材质、回收不可见块。清单随发布重验证，散列资产长缓存，切换清单不复用错误版本。[WASM 流式加载](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/instantiateStreaming_static) 要正确 MIME 和 CSP；解码失败回传可读图，不无限重试。
10. **怎么证明蓝图不锁引擎？** 只存版本、坐标系/单位、稳定地点与事件 ID、种子、几何原型/变换、LOD/材质语义、可达边、角色所属切片和章节锚点；不存 `THREE.Object3D`、Bevy Entity 或 PlayCanvas GUID 作为业务身份。用同一蓝图生成二维地图和 3D：断言地标位置在容差内、热点 ID 集相同、切片可见角色相同、返回 href 逐字一致。换适配器不要求重编故事。

## 放行预算与试验矩阵

下表是**建议初始预算，不是实测**。固定夹具：一份木叶蓝图、相同资产变体、两个故事切片、同一条 60 秒镜头/点击轨迹（进村 → 演习场 → 切换铃铛/午饭 → 回原文）。另造同种子压力版（装饰实例数 ×4、分块数 ×2）找退化拐点，不把压力版成绩写成典型用户数据。

| 指标 | 第一轮门槛与取数方法 |
|---|---|
| 原阅读路径与传输 | 未点击探索，3D 引擎/模型/解码器网络新增 **0 B**，无 JS 可读同一章。4 Mbps 下行、RTT 150 ms 冷缓存：点击至可选首个热点 p75 ≤4 s；热缓存 ≤1.5 s。探索首区新增压缩传输（代码、WASM、解码器、贴图、几何合计）≤1.25 MiB，其中运行时代码 ≤450 KiB；单列传输、解压和上传，不用 npm 体积替代。 |
| 交互与绘制 | 普通手机目标 60 Hz，帧间隔 p95 ≤20 ms；低档以 30 Hz 为目标，p95 ≤35 ms。选择热点到 DOM 内容出现 p95 ≤150 ms；静止、无动画时不连续重绘。低档起步限可见三角面 100k、draw calls 80、纹理最长边 1024，记录实际后端/分辨率，而非用面数代替体验。 |
| 内存与退出 | 低档可见纹理/几何/渲染目标的**估算驻留总量** ≤64 MiB（纹理计 mip 层，不用压缩文件体积）。进出 10 次不崩溃、canvas/监听器/资源计数回基线、无持续增长；可取时记录进程内存峰值和相对基线，不把 JS heap 当全部显存。连续浏览 10 分钟后仍满足低档帧时。 |
| 内容与失败 | 每个引擎或降级层必须 100% 保留测试集中地点、故事阶段、事件与章节锚点的对应；拒绝 GPU、丢设备、资源 404 或关闭 JS 均可到达同一原文。只要错链、丢出处或退出后页面不能滚动，即否决。 |

| 设备/路径（拟测；记录具体型号、OS、浏览器及版本） | 必做比较与故障 | 获取证据 |
|---|---|---|
| 最低支持范围的旧 iPhone / Safari；新 iPhone / Safari + 独立 WKWebView 宿主 | HTTPS、WebGL 2、WebGPU 探测成功与失败；退后台、横竖屏、切回正文、连续进出；WKWebView 单独列结果 | Safari Web Inspector、宿主内存/终止回调、逐步截图、目标 href；模拟器不代替 GPU 真机 |
| 3–4 GB 入门 Android / Chrome 或系统 WebView；中档 Android / Chrome | 低档 DPR 1、限网/断网、热机十分钟、无 WebGPU、低内存杀进程；比较实例合批与降分辨率 | Chrome Performance/Network、帧时分布、传输/解码时长、降级原因与恢复结果。[Chrome 的 Android 发布条件](https://developer.chrome.com/blog/new-in-webgpu-121) 曾按系统及 GPU 系列开放，不能只读 UA |
| 桌面集显 Chrome/Edge、Firefox，macOS Safari | 后端独立跑；着色器失败、adapter 返回 null、资源丢失；键盘选择、减少动态效果、无 JS | Performance trace、GPU timer（可用时）、同机同视角截图差异和路由断言；开发机只做诊断 |
| 二维/静态控制组，及每个候选适配器 | 同一蓝图、分档资产、CSS 尺寸、回放与构建优化；空缓存、热缓存、切换清单，加入 CPU 密集重建与 GPU 密集透明覆盖两个单因素场景 | 保存输入/资产 hash、构建版本、截图、原始时序和失败样本；无法启动记失败，不从统计中剔除 |

**试验顺序**：先跑二维控制组与裸 Three；仅在组件层值得保留时加 R3F/Drei。第二轮只替换一个变量（Worker 或引擎或后端）；每格至少 10 次冷启与 10 次热启，交替运行并记录热状态。启动报样本数和 p75，帧/交互报每次的 p95 再列跨次范围；接近门槛加测，不用 10 次数据声称尾部可靠。上传包、分位数和画质都应可复查；没有设备的格标「未测」，不可据此宣布上线。降档后仍不满足低档预算，默认交付二维，而不是阻塞阅读。

## 迁移成本、替代路径与停止条件

以下按**一名熟悉前端图形的开发者、已有合法资产和冻结蓝图、只迁一块演习场**估算人日，用于安排可撤销的试验；不含全村美术、线上接入、编辑器培训、全设备回归或长期维护。没有正式运行时要「迁走」；比较基点是假定已有的 Three 基线。试验超上限未拿到证明就停，不把投入当成换引擎的理由。

| 增量方案 | 样板人日 | 要重做什么／何种证据才继续 |
|---|---:|---|
| 二维 SVG/静态图 + HTML 地点目录 | 1–2 | 无需 3D 资源；验证同一热点、键盘、出处与回跳。若读者任务已完成且立体视角无额外价值，它就是交付而不是临时错误页。 |
| 裸 Three → R3F/少量 Drei | 1–3 | 换生命周期与组件绑定，保留 Three 资产；与裸版对拍拾取/回跳，比较开销。可逐组件退回。 |
| JS Worker → Rust/WASM 单一热点 | 2–5 | 定义 typed-array ABI、内存所有权、错误/版本处理及双路径构建；用十问第 3 项的同输入 A/B。达不到门槛就保留 Worker 或预烘焙。 |
| Three → Babylon / PlayCanvas（各自独立试） | 各 4–8 | 复用 glTF/变换与语义事件，重做材质、坐标、相机、拾取、资源生命周期；证明新增工具/功能节省实际制作时间且不损害低档。 |
| Three → WAMR3D / threers（各自独立试） | 各 3–7 | 先锁包和有证据的 API 子集；重做不兼容材质、插件与异步路径。同一画面和动作过两种后端及 iPhone 才继续。urath 单算体素小试 2–4 日，不估作整引擎迁移。 |
| Three → Rust/wgpu / Bevy | wgpu 8–15；Bevy 6–12 | 前者自建渲染和资产设施，后者迁 ECS、启动/销毁及 JS 桥。要求中低端稳定帧时或只有该方案能实现的真实需求；把首次下载、长尾机型和后续 Rust 工具链维护计价。 |
| 浏览器现场生成 → Go 发布时烘焙 | 2–4 | 生成简化网格/二维预览、清单与版本指针；同种子可复现、还原旧版只换清单。若只是选切片而不编辑地形，此法比下发计算模块更直接。 |

**决定如何撤回：** 保持公开阅读 URL 与资料服务不变，发布时只选择「内容清单版本 + 展示适配器」。新旧适配器读取同一份示例蓝图和事件契约；回退到二维或上一适配器不改库、不重发角色 ID、不破坏旧分享。下一次选型讨论应带上失败机型、冷启瀑布、CPU/GPU 判断依据、兼容缺口和一条可回放的阅读路径，而不是另一个空场景跑分。
