# 三部作品的有向关系探针

探针从 28 条已发布断言开始，另建 3 个目标事件和 3 条有向关系。《星际牛仔》的取药与设饵、《火影忍者》的分餐与考核结论是事实联系。《潮汐邮局》的两次怀表描写按首尾呼应发布为解读。每条关系引用前后两个段落，每个目标只引用直接证实它的后一个段落。两端在后一个段落揭晓。[候选](candidates.json) · [独立审核记录](approvals.json)

## 复跑

按[样板复跑口径](../../../docs/knowledge-v2/benchmark-method.md)将公开快照、28 条断言及一条历史修订写入本机专用数据库 `story_replay`。沿用该流程的 `DATABASE_URL`，连接的 schema 为 `story_benchmark`。在仓库根目录运行第一步，登记目标事件候选。这一步结束后，读者仍看到原有的 28 条断言。

```sh
python3 -B evals/story-fixture/graph-probe/graph_fixture.py propose --output /tmp/story-graph-proposed.json
```

复跑读者前后对照时，先按 [probe.py](probe.py) 完成三道题的 before 回合，再发布已获独立审批的候选。发布入口检查审批记录与两份文件的 SHA-256，并核对库内正文、来源地址、段落定位及摘要。每个目标的修订号由正式提交流程返回，关系引用该修订号。

```sh
python3 -B evals/story-fixture/graph-probe/graph_fixture.py release --output /tmp/story-graph-released.json
python3 -B evals/story-fixture/graph-probe/graph_fixture.py observe --output /tmp/story-graph-domain.json
```

## 核对阅读位置

`observe` 从正式领域查询取得读者可见的卡片，核对有向关系的类型、目标修订号和来源段落。该命令可以在发布后反复运行。

| 作品 | 揭晓前位置 | 揭晓位置 | 领域工具 |
| --- | --- | --- | --- |
| 星际牛仔 | `reading-episode-3` | `reading-episode-4` | `get_event_causes` |
| 火影忍者 | `passage-shared-lunch` | `reading-episode-4` | `get_event_causes` |
| 潮汐邮局 | `reading-waiting` | `reading-departure` | `get_narrative_links` |

在上表的三个揭晓前位置，查询分别能读到 3、3、1 条已有段落，均查不到新关系及其目标。到达揭晓位置后，三个领域查询分别返回对应的关系卡。`get_story_events` 返回的事件中包含关系引用的确切目标修订，目标和关系中的 `evidenceId` 均可回查段落。新库分配的修订号可与本次归档不同。[领域查询回执](domain-receipts.json)
