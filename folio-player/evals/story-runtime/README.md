# Story Intelligence Runtime 验收

## 原流程审计

基线提交为 61e8ea2。读者请求从 Gin 到 exploration.ts 的 answerStory。Pi 的 collect 调用领域工具，代码在主工具未命中时执行限定扫描，并按阅读位置补取 get_context。selectStoryEvidence 选出本回合可见的卡。其后 makeStoryBrief、wholeAnswer 内的计划、写作、连续性、因果、叙事和事实核验各自接收不同的裁剪结果。审核阶段的 Pi 会话没有工具。问题出在各次审核和重写重新解释同一组材料，以及初稿、摘录和末次定点修订看到的证据范围不同。Pi 的请求 ID 可以恢复单次模型调用，但没有贯穿所有阶段的事件、角色认知与关系快照。

A7 能取回酒吧交易受阻和用药突围，交付文本重复突围动作，两条追捕线的切换也影响阅读。R06 交代赴约线索，漏掉后续实际教堂交战。R09 指明坠落者，却未说明两人沉默怎样影响关系。以上是最终正文和引用可确认的问题；由此推断本轮应分别检查叙述位置、行动状态和关系后果。[三套题的基线正文](https://github.com/bluedao10000/player/blob/4fd19e1a25269b27d1f08a36728bbdc8812d4848/evals/story-quality/final/comparison.md)

## 对照设计

固定同一版本、阅读位置和原问题。A 为已有完整流程，B 关闭原叙事组合，C 引入共享状态和推理、保留原叙事与评审，D 使用完整 Runtime。另设表示对照 E，仅向旧流程提供冻结的结构化材料；评审对照 F，仅替换评审。保留每轮正文、引用、独立评阅、模型请求及用量。旧版 A 已有 51 个真实回合。基准实得 24/34，29/34 是本轮须恢复的门槛。

事实和故事须各自通过。持续失败后返回有据的有限回答应在完整通过之外单独报告。性能比较区分实际计量、缓存响应和无法取得的指标。

## 运行与复查

新回合在首次创建时固定变体。Agent 使用 `FOLIO_STORY_RUNTIME_VARIANT=D` 进入七阶段流程。未设置时使用 A。已经生成的 Pi 回合仍按自身的供应商、路由和阶段检查点恢复。Magpie 本机网关沿用环境模板的地址，正文和复核两个模型选择项均使用 `volcengine/deepseek-v4.1-flash`。

```dotenv
CONTENT_AI_MODE=magpie
MAGPIE_CONTENT_MODEL=volcengine/deepseek-v4.1-flash
MAGPIE_CONTENT_REVIEW_MODEL=volcengine/deepseek-v4.1-flash
FOLIO_STORY_RUNTIME_VARIANT=D
```

同一题会在每个变体的新 Gin 回合中执行。每组用独立的 Pi SQLite 和从同一已发布语料复制的 PostgreSQL schema。运行参数包括读者、作品版本、章、场景和原问题。下面命令在本机隔离 Gin 与 Pi 均已启动、测试用 reader 环境已加载时使用。先从 acceptance 入手，再对 golden 和 regression-v21 重复。指定新的回执目录即可保留每次独立运行。

```sh
python3 evals/story-v2/benchmark.py live --suite acceptance --api "$STORY_TEST_API" --receipts "$RECEIPT_DIR" --jobs 1 --wait 1350
python3 evals/story-v2/benchmark.py enrich --suite acceptance --api "$STORY_TEST_API" --receipts "$RECEIPT_DIR" --pi-state "$STORY_TEST_PI_SQLITE"
node evals/story-runtime/replay-checkpoints.mjs verify evals/story-runtime/confirmed/D/checkpoints.json.gz
```

## 四层复核

| 模块 | 架构和实现 | 行为证据 | 产品观察 |
| --- | --- | --- | --- |
| 任务管理 | 七节点顺序归并不可变输出。Pi 用独立文档存放带任务 ID 的日志，写入检查前一版本。 | 定向测试在 planning 中断后重新打开 SQLite，并发重新连接，领域检索执行一次。已完成状态回放计数为零次阶段调用。 | 该机制保护已有结果。回合较长时，读者仍需等到最终核验。 |
| 证据与状态 | 先判主证据和子问覆盖，再按未覆盖的子问补检。证据 ID 与已知作品版本、读者视角一起校验。六态事件、四层认知对象和关系字段分别校验。 | 同一段的多个动作分别保存。无出处、跨版本、隐藏绑定、循环因果和无法验证的关系情绪有专门用例。 | 历史运行在同一段落同时承担多项关系证据时留下空关系。本次修订支持用同段中互不重叠的三处引文和双方动作绑定描述即时关系后果。不能据此宣称已解释两人为何长期共居。 |
| 推理 | 从冻结的已知事实、解释和因果边中选择结论。替代解读保留对应证据强度。 | 可保留未完成状态。角色知道录像内容与录像改变赴约动机分别检查。 | 终稿仍可能把已知信息写成动机，需要复核读者实际收到的文字。 |
| 讲述 | 计划、讲述、逐段修订及全文复核均关联同一状态。词面、事件结构与轨迹检查和两次读稿独立工作。 | 错配人物、未完成前置行动、时间方向、复述同一行动和终稿与引用的映射均有定向用例。 | A7 的原文顺序、动作选择、结尾张力分别纳入读稿。原文摘录可以支撑有限答案，不计为完整故事。 |
| 双轨评审 | 两位叙事读者与事实核验各用独立会话。完整通过要求两轨一致，有限输出另记。 | 合成原样、事实偏差和叙事重复分别交叉校准。真实模型的原始票及定位见 Magpie 目录。 | 真实评审出现越界判分，外部独立读稿与运行时票分别呈现。 |

## 独立评阅续跑

`review_magpie.mjs` 把题面、实际交付正文、最终引用与对应证据卡发送给
`volcengine/deepseek-v4.1-flash`。事实、读稿一和读稿二使用不同会话与提示。
每一票绑定回合 UUID 和正文 SHA-256。已有评审文件只读，新票追加到
`review-checkpoints/magpie/*.jsonl`；HTTP 失败保存在 `failures.jsonl`，
下次运行只补尚未完成的题。

先检查待评数量和配置，不发起模型调用：

```sh
node evals/story-runtime/review_magpie.mjs --dry-run
node evals/story-runtime/review_magpie.mjs --self-test
```

确认后以单并发、每题最多两次传输重试启动，并通过 `--limit` 分批：

```sh
node evals/story-runtime/review_magpie.mjs --limit 12 --concurrency 1 --retries 2
```

完成后，合并文件位于 `review-checkpoints/magpie/{fact,story,story-cross}.json`。
评分时可为每份票各传一次 `grade.py --editorial`。

早期试跑、单题探针和当时的独立读稿可在[历史评测目录](https://github.com/bluedao10000/player/tree/404a751b8e1fcbcd599e95d25a458d63c2a63926/evals/story-runtime)复查。试跑及恢复轮汇总可用 `compare.py --trial` 和 `compare.py --recovery` 从 `historical-grades.json.gz` 重建。新生成的同名评分优先使用。指定其他 `--grades` 目录时只读取该目录。

直连 DeepSeek 的额度耗尽后结束了该批实验。旧终态回执保存在本目录及 confirmed 子目录。运行上面的 verify 命令可重建冷重放结果。Magpie 的模型通过同一条火山路由重跑 A 到 F；它的结果保存在 magpie 子目录。供应商未提供美元费用时记录为未知。网关响应 token 与 Pi 耗时仍可比较。端到端时间受并发和限流影响。

## Magpie 固定题复查

以各变体首次归档的 51 个回合为分母，重建的[分套题报告](https://github.com/bluedao10000/player/blob/4fd19e1a25269b27d1f08a36728bbdc8812d4848/evals/story-runtime/comparison-magpie.md)覆盖 306 个回合。D 的黄金题有 13 道联合失败，21 道仍待评，即使待评题全部通过也达不到 29/34。D 的七问全部联合失败。修订后的实现需要新回合验收。

逐题阅读 D 的 [回归题首发回执](magpie/D/regression-v21.zip)可以定位以下行为。此表记录一次独立读稿，双轨正式结果以绑定同一正文的原始票为准。

| 固定题 | 实际交付 |
| --- | --- |
| R03 药瓶 | 答案用一句话连接顺走药瓶与把它作饵安排交易，两问都有回应。 |
| R06 教堂前的伏笔 | 写了休战血案、陷阱及寻找安妮，只推进到接近陷阱。没有交代这些线索后来如何落到教堂交战。 |
| R08 第一集开场 | 两段介绍悬赏对象和携药逃亡，只引用开场卡。酒吧交易受阻和突围都没有进入正文。 |
| R09 整体风格 | 第四段把搭档各自沉默与坠落时的闪回联系起来，给出了具体风格依据。前三段大幅回顾剧情，结论适用范围仍限于该集。 |

独立校准另用原创的舱门短文做了三组真实模型调用。向两轨额外强调职责后，对照样本三票通过，单一事实错误却被两名读稿人同时判为叙事失败，单一叙事重复也被事实审核判为失败。候选提示没有改善越界评判，运行时沿用原提示。[候选提示的九次调用回执](https://github.com/bluedao10000/player/blob/4fd19e1a25269b27d1f08a36728bbdc8812d4848/evals/story-runtime/magpie/calibration-role-boundaries.json)

## 回答交付状态

D 回合的 Agent 回包、Gin 会话接口、基准回执和评分明细使用同一字段 `answerStatus`。完整稿通过事实和叙事两轨审核且证据覆盖充分时输出 `full`。只回答部分问题的有据稿输出 `limited`，有限稿可以在事实审核通过后交付。没有可交付正文时输出 `gap`。已找到可见证据而写作或审核失败时，Agent 使用 `writing_failed`，读者可据此重试。有限回答和缺口均单列，无法计入完整通过数。历史回执缺少状态时保留原有评分口径，重放推导的状态只用于分析。

终审比较实际交付正文的 Unicode 码点数，计入段间的两个换行。超出 6000 时先压缩再审核。检查点回放沿用同一交付上限。

[本次交付修复的 51 题实测](delivery-fix/README.md)记录了实际 API 状态、153 张独立评审票、源码指纹、耗时及模型用量。

## 发布判定

由独立评阅者核对读者实际收到的正文和出处，分别记录事实与叙事结论。发现跨作品引用、提前揭晓、角色获知越界或缺少独立审核时，阻断发布并保留原始回执。连续三轮未达验收门槛时，回到领域或产品设计。登记线上投递须取得发布负责人授权。[单集发布流程](../../../folio-knowledge/apps/admin/ops/reader-release/README.md)
