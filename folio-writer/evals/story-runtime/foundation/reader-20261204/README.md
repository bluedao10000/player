# Foundation 首轮冻结候选读者验收

本报告记录首轮冻结候选。最终提交 788357f 的独立 51 题另行归档。[最终批次](../final-20261204)

这一批从真实读者 API 进入 Gin、Pi Durable 和本机 PostgreSQL。模型通过 Magpie 的 ChatGPT 账号路由 `codex/gpt-6.2-sol`。本机目录接口将其标为 `GPT-6.2-Sol · ChatGPT`、所有者 `codex`，一次单独的传输探针实际返回该路由 ID。探针单独执行，未计入题目、评分或用量。

## 实测结果

**联合通过 3/51（5.9%），历史 D 为 8/51（15.7%）。Golden 2/34，发布门槛为 29/34。** 全部 51 个新回合进入 completed，实际交付 3 个完整回答、19 个有限回答、29 个缺口提示。3 个完整通过题分别为 bebop-awareness、naruto-invented-rule、R07。与历史按题配对，40 题两批均失败，8 题从通过变为失败，3 题从失败变为通过。[结构化结果](scoring/summary.json) · [逐题硬门与结论](scoring/grades.json)

| 原题集 | 新批 full / limited / gap | 新批事实通过 | 新批双读稿通过 | 新批联合 | 历史 D 联合 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Golden 原始回执](golden.zip) | 2 / 14 / 18 | 17/34 | 16/34 | **2/34** | 6/34 |
| [Acceptance 原始回执](acceptance.zip) | 0 / 1 / 6 | 1/7 | 1/7 | **0/7** | 0/7 |
| [Regression 原始回执](regression-v21.zip) | 1 / 4 / 5 | 4/10 | 4/10 | **1/10** | 2/10 |
| 总计 | 3 / 19 / 29 | 22/51 | 21/51 | **3/51** | 8/51 |

每题有一张事实票和两张读稿票，共 153 张。17 个 limited 虽通过两轨外部评审，仍因交付不完整被硬门挡住。Bruce 对先行两题给了整包 “Pass”；逐题带理由的人工双轨回票为 0。全部 51 份答复可继续盲审。[153 张独立模型票](editorial.json) · [全批真人盲审工单](scoring/human-review.json.gz) · [Bruce 原反馈](human-feedback.json)

51 个任务均从 Pi 取到了 foundation-v1 的阶段检查点。上游证据覆盖在 44/51 题为不充分。A7 检索出 3 条证据及 8 个事件，7 次候选审查仍指出追兵到场后中断叙述、突围动作重复，最终交付 gap。R06 已得到 7 条证据、14 个事件且覆盖充分；5 次审稿仍指出伏笔的作用被情节复述淹没。两种失败分别需要追查资料覆盖与正文组织。归档的每条原始回执含完整阶段理由及审稿轮次。[A7 阶段诊断](acceptance.zip) · [R06 阶段诊断](regression-v21.zip)

| 六级维度 | 主维度题目的联合通过 | 解释 |
| --- | ---: | --- |
| L1 Knowledge | 1/9 | 作品版本、世界规则及边界；事实轨在全部 51 题另行评分 |
| L2 Character | 2/14 | 人物动机、角色认知和行为 |
| L3 Relationship | 0/4 | 搭档与队友之间的关系 |
| L4 Story Reasoning | 0/14 | 因果、伏笔、回收和时间线 |
| L5 Narrative Quality | 0/10 | 固定题中的风格分析与讲述；原创双轨另测 |
| L6 Long-term Consistency | 固定题无多轮分支样本 | 独立分支实验第 5 轮有 1/2 部作品提交首幕，0/2 完成多轮、分支比较和回滚全流程 |

本批从 2026-12-04 13:28:44 至 14:00:34（上海）共计 1,246 次生成与运行时审稿调用，均收到 HTTP 200。生成及其内部复核使用 **13,080,136 token**，153 次外部评审另用 **945,224 token**，合计 **14,025,360 token**（含缓存）。端到端延迟 p50 为 **151.038 秒**，p95 为 **288.803 秒**，历史 D 分别为 44.417 秒和 104.838 秒。供应商未返回美元金额，费用未知。[运行计量](metering.json)

整批分数绑定冻结源码 SHA-256 `bebfb486…b13313a5`。后续工作树改动中包含领域服务、场景创作、分支、迁移和读者事件处理。跨集事件修复后用两个相同原题建立了新的回合，二者都仍交付 gap。此定向复测与创作实验均单列。[冻结与后续源码差异](source-difference.json) · [跨集修复两题复测](../cross-chapter/README.md) · [原创与分支验收](../creative-results/README.md)

## 对照条件

- 历史 D 和本批使用相同的 34 道 Golden、7 道 Acceptance、10 道 Regression v2.1、三版作品资料、阅读位置、rubric、外部评审提示及自动硬门。每个题目以新读者会话的首个终态计一次，四个回合并发。HTTP 重接由原有业务恢复同一个 run。[题集与语料](../../../story-v2) · [历史 D 回执](../../delivery-fix/D)
- 历史 D 使用火山 DeepSeek 生成、评审。新批次生成与外部评审均使用 Magpie ChatGPT。两批结果可以逐题对照；模型、审核模型和运行时间的变化使它们无法单独估计架构变化的效果。
- 新 PG 17 集群仅监听 loopback，从历史 D 的原始专用 fixture 恢复数据，隔离数据库中新建测试读者。原始 dump 的迁移账本为 075，历史 D 上为 076，本批运行账本为 077。三作的版本分别为《星际牛仔》1、《火影忍者》2、Tidepost 3。新批次 Gin 从冻结源码构建，Pi 从独立目录加载该树并写入新 SQLite。项目默认运行配置未因评测改变。[模型、基线和语料摘要](source.json)
- 冻结源码按历史指纹算法包含 328 个文件。将压缩补丁应用到基线提交后，已逐文件核对冻结时保存的 SHA-256。补丁保存了基线与本批实际代码之差，便于后续在同一源码上运行。[冻结源码补丁](candidate.patch.gz)

## 重建评分

从仓库根目录运行。命令只读原始回执和投票，把重算结果写入新的临时目录。检索、生成和人类评阅均不会在重算时发生。

```sh
batch=evals/story-runtime/foundation/reader-20261204
result="$(mktemp -d)"
python3 -B evals/story-runtime/assess_foundation.py "$batch" --output "$result/scoring"
python3 -B -m unittest discover -s evals/story-runtime -p 'test_foundation_eval.py'
node evals/story-runtime/review_magpie.mjs --self-test
```

`assess_foundation.py` 使用历史 `benchmark.score`、`compare.grades` 和 `compare.joint`。它逐题校验归档成员、唯一回合、正文 SHA-256、三轨投票、题目身份和来源指纹。有限回答、缺口、硬门失败和实际运行失败均留在总分母。没有正文的运行保留运行状态，独立读稿器只对完成且有交付文本的回合投票。[评分代码](../../assess_foundation.py) · [原评分标准](../../compare.py)

## 重跑采集

在完全隔离的本地 reader 栈上启用 `FOLIO_STORY_RUNTIME_VARIANT=foundation-v1`，生成和读稿均固定同一个 Magpie ChatGPT 完整模型路由。采集器需要本机 story_benchmark 数据库连接、该库中测试读者的 ID 与 token、相应 Pi 私有目录和全新的回执目录。命令需要已验证的实际运行源码及资料清单。

```sh
export CONTENT_AI_MODE=magpie
export MAGPIE_CONTENT_MODEL=codex/gpt-6.2-sol
export MAGPIE_CONTENT_REVIEW_MODEL=codex/gpt-6.2-sol
python3 -B evals/story-runtime/run_foundation.py --api "$STORY_TEST_API" \
  --pi-state "$PRIVATE_PI_STATE_DIR" --source "$SOURCE_MANIFEST" \
  --output "$INDEPENDENT_BATCH_ROOT/foundation-v1" --jobs 4
node evals/story-runtime/review_magpie.mjs --variants foundation-v1 \
  --receipts-root "$INDEPENDENT_BATCH_ROOT" --review-model codex/gpt-6.2-sol \
  --output-dir "$INDEPENDENT_BATCH_ROOT/reviews" --concurrency 3
```

历史回执、问题与判分标准保留原路径。六级汇总将角色当时知道什么归入 Character，将版本与边界归入 Knowledge。固定题中的 style 与 storytelling 测量复述和叙述分析。长时分支与原创场景需要另行测量，不与这 51 道题合并计算通过率。

## 独立人审

解压盲审工单，将工单交给独立阅读者。工单按回合 UUID 排序，包含原题、rubric、实际交付正文、出处和证据卡。读者填写 `reviewer`、`factGrade`、`factReason`、`storyGrade`、`storyReason`，两轨分别采用 `pass` 或 `fail`。每条返回的工单须保留原回合 UUID 和正文 SHA-256。使用 `--human-votes <人工回票.json>` 重建报告可核验其身份绑定并单列实际人评数量；原有模型评分和未返回的工单保持可追溯。

两作的先行工单可以立即送交阅读者。保留未填写的原件，在副本中只填写上述五项，回传已填写的记录。[先行人审工单](human-first.json)

```sh
python3 -B evals/story-runtime/foundation/check_human.py \
  --pack evals/story-runtime/foundation/reader-20261204/human-first.json \
  --ballots "$RETURNED_HUMAN_BALLOTS"
```

Bruce 对上述两份答复组成的整份先行工单回复了 **“Pass”**。已将原话、工单 SHA-256 及两个回合各自的 UUID 和正文 SHA-256 归档。反馈没有逐题分别给出事实、故事票或理由，因此单列为整包反馈；逐题外部评审和正式人工双轨票仍分别统计。[人工整体反馈原件](human-feedback.json)

同一时间段另有独立的创作与定向复测使用同一台 Magpie 网关。读者批次的四个工作线程、专用 Gin、Pi 与 PostgreSQL 都是独立的；端到端耗时仍包含共享网关上的排队，不能用两次不同运行窗口估算纯架构加速比。模型用量按各自回合计量，独立探针和创作实验另计。
