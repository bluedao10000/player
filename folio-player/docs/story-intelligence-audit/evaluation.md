# 历史评测与可复现性

2026-12-04 上海时间，针对 HEAD `96ea227` 离线复核。**D 的 8/51 可以从原始回执重建。当前 HEAD 的质量分数仍待新回合测量。** 该批次的黄金题通过 6/34，项目门槛为 29/34。

## 基线身份

- 归档提交为 `08d4a72`。阶段统计采集于 2026-12-03 18:05:34（上海）。逐条检查 51 份回执，均标明变体 D、基础提交 `404a751`、迁移 `076.sql`、运行源码指纹 `bac5c3a50fe2a035297587374c8d40b401975b9c9b79b2476679b844ae29c5d3` 和模型 `volcengine/deepseek-v4.1-flash`。按归档的方法，对当前同一组源码路径排序，依次散列路径、NUL 及文件内容摘要，得到 `bd8c8daf0e307c04717af27ab6ceb16ac2e87a81cd1d1cb1bdc52073ad2ba6df`。后续提交已修改 exploration、composition、fidelity、final-review 等源码。[运行指纹与方法](../../evals/story-runtime/delivery-fix/D/run-summary.json) · [阶段诊断](../../evals/story-runtime/delivery-fix/stage-metrics.json)
- 逐套核对 ZIP SHA-256 与归档摘要，重新读取唯一的 51 个 run UUID 和 51 个 client UUID。当前题集与回执逐题对应，51 个正文摘要、交付状态、硬门结果以及全部评审轨与历史 grades 一致。每题三张票以同一 run UUID 和实际交付正文 SHA-256 关联。[原始回执](../../evals/story-runtime/delivery-fix/D) · [原始评审票](../../evals/story-runtime/delivery-fix/editorial.json) · [逐题评分](../../evals/story-runtime/delivery-fix/grades.json)
- 语料包含《星际牛仔》TV version 1（Asteroid Blues、Ballad of Fallen Angels），《火影忍者》TV version 2（Survival Test、Kakashi’s Decision）和原创 Tidepost version 3（Night Courier、Last Ferry）。Golden 三作各 12、11、11 题，Acceptance 七题全属《星际牛仔》，Regression 三作各 7、1、2 题。未来对比应固定各题的 work、版本、章、场景、原问题、rubric、锚点和语料摘要。每回合的 PostgreSQL 可见性快照标识另有记录。[题集及固定语料](../../evals/story-v2)

| 题集 | 题数 | full / limited / gap | 事实通过 | 两张读稿票通过 | 联合通过 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Golden | 34 | 6 / 21 / 7 | 27 | 23 | 6 |
| Acceptance | 7 | 1 / 5 / 1 | 5 | 2 | 0 |
| Regression v2.1 | 10 | 2 / 7 / 1 | 8 | 4 | 2 |
| 总计 | 51 | 9 / 33 / 9 | 40 | 29 | **8（15.7%）** |

联合通过题为 `bebop-tell`、`naruto-character`、`naruto-awareness`、`naruto-timeline`、`tidepost-awareness`、`tidepost-world`、`R02`、`R04`。所有回合均进入 completed。Acceptance 的唯一 full 是 A4，外部事实票和第一张读稿票均失败。R08 三票通过，实际交付 limited，仍录为失败。R06 为 gap。A7 有三处引用，读稿指出人物指代和结尾打断讲述。原始票包含各项理由，保留所有失败样本作为分母。[失败样例与判定](../../evals/story-runtime/delivery-fix/README.md)

## 执行链与数据所有权

1. `benchmark.py:live` 每题创建新 session 和 client，经仅本机 Gin 的 reader API 发题并轮询。 `trace` 从限制为本机 story_benchmark 的 PostgreSQL 读出选择的版本、锚点、最终答复及调用，`enrich` 按 run 关联 Pi SQLite。一次执行对应一个新回合。[运行及取证代码](../../evals/story-v2/benchmark.py)
2. `benchmark.score` 联合 `audit.audits` 检查回合、版本、进度、角色可知性、领域工具、最终引用、预期段落及交付状态。`grade.cases` 遍历固定题集并拒绝重复 run，缺失的 ZIP 项会被跳过，因此本次另断言每套题目数和唯一回合数。[自动评分](../../evals/story-v2/benchmark.py) · [边界检查](../../evals/story-v2/audit.py) · [原始回执评分](../../evals/story-runtime/grade.py)
3. `review_magpie.reviewPayload/reviewOne` 使用最终正文、引用证据与题目分别生成 fact、story、story-cross 票。运行时内部复核与独立评分保存在不同字段。`compare.joint` 只在完成、没有硬门失败、没有 limited/gap、事实及两张叙事票均通过时计合格。历史缺交付状态的行有兼容处理，新版交付必须另核验 full。[读稿执行器](../../evals/story-runtime/review_magpie.mjs) · [联合判定](../../evals/story-runtime/compare.py)
4. 该批 153 张外部评审票均使用同一模型。不同会话提供读稿视角，归档中缺少这批 51 题的独立人类评审签署。历史校准已观察到事实与叙事评审互相越界。未来独立人审需要按相同正文哈希记录评阅人、事实证据、叙事理由与分歧结论。[评审来源](../../evals/story-runtime/delivery-fix/editorial.json) · [校准记录](../../evals/story-runtime/README.md)
5. 969 条有计量的生成消息合计 3,441,454 token，外部评审另计 175,272 token（共 3,616,726）。逐回合端到端 p50 为 44,417 ms、nearest-rank p95 为 104,838 ms，含建会话、轮询和回执采集。Pi 模型段分别为 43,314 和 104,262 ms。没有已计价的生成消息，美元费用未知。[用量与耗时](../../evals/story-runtime/delivery-fix/D/run-summary.json)

## 六级验收的现有证据与缺口

| 层级 | 可用证据 | 距离目标的差距 |
| --- | --- | --- |
| Knowledge | 固定语料的 78 个出处段落、引文 SHA、作品版本、进度、错误前提和角色可知性检查 | 三作六章，覆盖面限于样本 |
| Character | character、motivation、knowledge，含跨角色知识和选择题 | 决策模型、恐惧与内在矛盾的跨阶段一致性需要专项题和人评 |
| Relationship | 双人关系、沉默和行动影响的题面与 rubric | 缺按双方视角分别记分、跨事件关系演变的连续样本 |
| Story Reasoning | causality、foreshadowing、timeline、反事实，R 系列有关键点及禁止错误 | 多步推演的中间因果与角色认知尚无统一逐步评分 |
| Narrative Quality | style、storytelling、两张独立模型读稿票和阶段诊断 | 固定题以解读、复述为主，原创场景规划、人物对话、节奏与情绪需要创作样本及独立人审 |
| Long-term Consistency | private_memory.py 单独采集同会话猜想两轮与新会话对照，并核对恢复的 turn 集合 | 51 个独立回合不能证明跨场景持续创作、分支继承、对比与回滚；脚本的集合断言也未评价正文语义 |

事实准确性、人物与关系等维度可复用现有数据，但六级逐层得分尚无同批成绩。另有 DeepEval 针对固定证据的合成指标，不能直接合并进上述端到端联合分数。[题集定义](../../evals/story-v2/benchmark.py) · [语义评分](../../evals/story-v2/regression_v21.py) · [私有会话探针](../../evals/story-v2/private_memory.py) · [DeepEval 范围](../../evals/README.md)

## 离线复查

从仓库根目录执行如下命令。Python 片段使用当前评分实现重算，只读归档，无需提供模型凭据或数据库。

```sh
python3 -B -m unittest discover -s evals/story-v2 -p 'test_*.py'
python3 -B evals/story-v2/benchmark.py check --suite regression-v21
node evals/story-runtime/review_magpie.mjs --self-test
node evals/story-runtime/replay-checkpoints.mjs verify evals/story-runtime/confirmed/D/checkpoints.json.gz
python3 -B - <<'PY'
import sys, json
from pathlib import Path
from hashlib import sha256

batch = Path("evals/story-runtime/delivery-fix")
sys.path.insert(0, str(batch.parent))
import grade, compare

summary = json.loads((batch / "D/run-summary.json").read_text())
votes = grade.accepted_reviews(batch / "editorial.json")
rows = grade.grade("D", False, votes, magpie=True,
                   receipt_dir=batch / "D", trace_dir=Path("/dev/null"))
archive = {r["run"]: r for r in json.loads((batch / "grades.json").read_text())}
assert len(rows) == len(archive) == len({r["run"] for r in rows}) == 51
for row in rows:
    for key in ("suite", "case", "answerSHA256", "review", "answerStatus", "hardGates", "models"):
        assert row[key] == archive[row["run"]][key]
for suite, expected in (("golden", 34), ("acceptance", 7), ("regression-v21", 10)):
    raw = (batch / "D" / (suite + ".zip")).read_bytes()
    assert sha256(raw).hexdigest() == summary["suites"][suite]["sha256"]
    subset = [r for r in rows if r["suite"] == suite]
    assert len(subset) == expected
    print(suite, sum(compare.joint(r) == "pass" for r in subset), "/", expected)
PY
```

本次 11 个 Python 测试通过；题集校验输出 3 个版本、78 个段落、每作 10 个维度和 10 个固定回归题；评审器自测通过。另一个历史批次 `confirmed/D` 的 51 条检查点冷重放产生零次模型调用，其中 32 条可重放、19 条未重放；可重放中 20 条交付读回一致、11 条旧 gap 在当前读回中标记写作失败、1 条空结果路由为 gap。该批检查点身份与 delivery-fix 不同。以上均为离线验证。

## 资产处置

保留三套原题、固定语料和 rubrics、A–F 对照与恢复批次、delivery-fix 原始回执、三个评审轨、逐题计量和失败轨迹。HEAD 已由先前提交移除若干早期对照、报告和私有记忆回执；可通过 `git ls-tree -r --name-only 4fd19e1 -- evals` 定位并用 `git show 4fd19e1:<路径>` 只读复核。Phase 1 应继续使用历史条件做对照，数据缺项显式记为未评，新增题独立报告。本轮删除清单为空。
