# 木叶试点：从两枚铃铛到分享午饭

读者在同一个演习场切换两个时刻：第 4 集卡卡西说明规则后，看到的是三名学生面对的考验；第 5 集卡卡西作出最终决定后，可以追问「谁把饭分给了谁」，再回到已有章节的原段。**切换的是读者已知的事，不是改写剧情。** 资料范围限《火影忍者》2002 年 TV 动画第 1–5 集；第 1–3 集只作档案，第 4–5 集含剧透。地图、移动和观察态是设计提案，不是已发布的游戏或官方地理资料。

## 身份与发布范围

核验时间 **2026-11-29 08:25 UTC**（北京时间 16:25）。本机 Compose 已运行的 PostgreSQL，连接容器内 Unix socket，`default_transaction_read_only=on`，事务内确认 `transaction_read_only=on`。只查发布投影及完整度结果；未连接生产库，未运行服务、迁移、发布器或写入操作。官方剧情页另行核对；没有逐帧观看正片、核对字幕或测绘场地。

| 字段 | 实际值 | 证据与界限 |
|---|---|---|
| 作品主键 `work_id` | `50b18142-62a8-48e9-a12e-c1ce5dc492d7` | 本机 `published_worlds.work_id=works.id`，与[仓库选题核对](../growth/priority-works.md)一致。 |
| 发行版本 | `edition_slug=naruto-tv-2002`，标签 `2002 TV` | `published_extensions.edition_slug` 与 `published_worlds.slug` 一致。不是《疾风传》、漫画卷次或后续重制版。未发现需要另填的独立 edition UUID。 |
| 本机发布指针 | `version_id=10`，`revision=1` | `published_worlds` 该行的 `published_at=2026-11-18 16:26:00.960508+00`。10 是数据库版本号，不是作品 UUID、集号或可跨库复用的外部 ID。 |
| 发行与站内覆盖 | `works.start_date=2002-10-03`，全作 `220` 集；本机公开读模型仅 **1–5 集，5 章、5 场景、6 名角色** | 5 条独立分集均 `passed=true`、`chapter.read_state=readable`。基础 `published_chapters` 此版本为 0 条；必须并入 `published_extensions`，见[实际目录查询](../../apps/api/internal/repository/queries/catalog/worlds.queries)。不是全 220 集已核验，也不是对当前线上生产库的盘点。 |

下表为已发布数据，不是选题清单。`id` 是 `published_extensions.id`（所选验收记录），不是永久章节 ID；读者链接沿用 slug 和锚点。角色列来自分集 `people`，表示**本集登记**，不表示都在同一镜头。

| 集 / id | 章节 slug | 场景 / place | 本集登记角色 | 段落证据 |
|---|---|---|---|---|
| 1 / 89 | `enter-naruto` | `academy-exam` 毕业考试 / 木叶忍者学校 | 鸣人、伊鲁卡 | [毕业考试原段](https://www.folio.example/work/naruto-tv-2002/chapter/enter-naruto#passage-academy-exam) |
| 2 / 90 | `konohamaru` | `village-path` 两个人的名字 / 木叶村的小路 | 鸣人、木叶丸 | [两个人的名字原段](https://www.folio.example/work/naruto-tv-2002/chapter/konohamaru#passage-village-path) |
| 3 / 91 | `team-seven` | `teammates` 同班的两人 / 木叶村 | 鸣人、小樱、佐助 | [同班原段](https://www.folio.example/work/naruto-tv-2002/chapter/team-seven#passage-teammates) |
| 4 / 92 | `survival-test` | `two-bells` 两枚铃铛 / 木叶演习场 | 鸣人、小樱、佐助、卡卡西 | [规则原段](https://www.folio.example/work/naruto-tv-2002/chapter/survival-test#passage-two-bells) |
| 5 / 93 | `kakashis-decision` | `shared-lunch` 分享午饭 / 木叶演习场 | 鸣人、小樱、佐助、卡卡西 | [午饭原段](https://www.folio.example/work/naruto-tv-2002/chapter/kakashis-decision#passage-shared-lunch) |

## 为什么不先画火之国全图

本次查到的原段能落到学校、村路与演习场；它们不能为「火之国 → 木叶村」的国界、村界或绝对坐标背书。**候选而非已核实节点**：火之国、火影办公区域、居住区与商业区暂不进入可访问图。即使资料证实名称存在，也要分别核实对应版本、时代、包含关系和外观。先取同版官方集目、设定集或可定位画面，再分别审议实体和边；证实地点存在不等于获准复刻建筑外观。样板用原创房屋围出演习场，不把它们命名为特定角色的住宅。

角色年龄同理：本范围只以集号、考验前后和「学员」等已支持的阶段定位。未来 `CharacterState` 可单列年龄值/区间、成长阶段、依据及 valid_time；生日、准确年龄或两个场面的小时差未知就留空。地点是否开放、毁坏或改名用同版有时效的状态断言，不从光照和可行走的门反推。

## 六个地点与可走的图

下文键是蓝图局部键，不是库内地点、人物关系或事件 UUID。证据分三层：**CANON** 只标本版动画官方文字直接支持的最小命题；**DERIVED** 指站内已发布原段，或由该段提炼的地点、关系；**CREATIVE** 是演示创作。未核实字段留空；同一节点的名称、坐标、时间、归属可以有不同证据层。

| 地点键 / 显示名 | 可验证部分 | 不能据此断言的部分 |
|---|---|---|
| `village` 木叶村 | CANON：[官方第 1 集](https://naruto-official.com/en/anime/naruto1/list/01_225)简介称「Village Hidden in the Leaves」；DERIVED：第 3 集场景 `place=木叶村`。 | 村界、坐标和鸟瞰布局无据。 |
| `academy` 木叶忍者学校 | DERIVED：第 1 集 `academy-exam.place`；官方第 4 集英文提及 Ninja Academy，不能用它定位第 1 集教室。 | 开放时间、建筑平面无据。 |
| `village-lane` 木叶村的小路 | DERIVED：第 2 集 `village-path.place`。 | 是场景描述，不是官方街名。[官方第 2 集](https://naruto-official.com/en/anime/naruto1/list/01_226)谈鸣人、木叶丸，没有给街道名。 |
| `training-ground` 木叶演习场 | DERIVED：第 4、5 集发布场景的 `place` 完全相同；试点按同一地点展示。 | 不给「第三演习场」编号、坐标或到校距离；「波之国篇」是篇名，不是这两个场景的地名。 |
| `lunch-post` 午饭木桩 | DERIVED：第 5 集 `episode-2` 明写鸣人被绑在木桩上，`episode-3` 记分饭。把木桩设为演习场内的观察点是设计选择。 | 「午饭木桩」是试点标签，不是正式地名；位置、朝向、哪根桩均未核。 |
| `lookout` 观察点（创作） | CREATIVE：让读者退出场景、对照两态。 | 没有原作出处；不得把读者视角写成正史人物站位。 |

**图：锚点如何连回两集正文。** 等号线是正文记载的事件或阅读顺序，点线只是读者可选的演示路线，不代表道路、方位、路程或正史移动轨迹。

```mermaid
flowchart LR
  V[木叶村 第3集档案] -.探索路线.-> A[木叶忍者学校 第1集档案]
  V -.探索路线.-> L[木叶村的小路 第2集档案]
  V -.探索路线.-> F[木叶演习场]
  F -.示意布局.-> P[午饭木桩]
  F -.-> O[观察点 创作]
  F ==场景==> B[两枚铃铛 第4集段3]
  P ==场景提炼==> S[分享午饭 第5集段3]
  S ==阅读顺序==> T[三人获准通过 第5集段4]
```

读者可以从村中任选档案，也可以不经过任何档案直接看第 4 集。两态之间是切换阅读进度，不要求读者模拟角色从学校步行到演习场。

## 人物、关系与时间

| 角色键 | 在试点做什么 | 最窄可核实的关系及其来源 |
|---|---|---|
| `naruto` 鸣人 | 两态的学员；第 5 集接受分饭 | CANON：与佐助、小樱同队，[官方第 3 集](https://naruto-official.com/en/anime/naruto1/list/01_227)简介；DERIVED：分饭对象见第 5 集段 3。 |
| `sasuke` 佐助 | 学员，分饭的人之一 | DERIVED：`sasuke → naruto` 分便当，第 5 集段 3。没有量化「好感度」。 |
| `sakura` 小樱 | 学员，分饭的人之一 | DERIVED：`sakura → naruto` 分便当，同段；未从合写的段落推出递饭先后。 |
| `kakashi` 卡卡西 | 提出考验、作最终判断 | CANON：[官方第 4 集英文](https://naruto-official.com/en/anime/naruto1/list/01_228)简介首句称其为三人的老师；[动画二十周年回顾](https://naruto-official.com/en/news/01_1282)「The Legend Begins: Survival Test Arc!」明列第七班三人与带队的卡卡西。最终宣布通过另见站内第 5 集段 4。 |
| `iruka` 伊鲁卡 | 只在学校档案中呈现 | CANON：同一官方回顾称其为鸣人的老师；DERIVED：第 1 集 `people.iruka.role` 对应学校教师。不是第 4、5 集登记角色。 |
| `konohamaru` 木叶丸 | 只在村中小路档案呈现 | CANON：官方第 2 集写鸣人教木叶丸；不是第七班成员，也不是第 4、5 集登记角色。 |

**关系字段仍有缺口。** 此版本 `knowledge_completeness_results.rule_code='people.relationships'` 的 `data_state=no_data`。上列「老师」「队友」「分饭给」是从指定文字读出的关系，不是已经持久化的人物边；`work_relations` 关联的是作品。`people` 给出的本集名册也不能生成「两人一定同场对话」或双向关系。

| 局部事件键 | 相对时间与参与者 | 能证明什么 / 在哪儿停下 |
|---|---|---|
| `two-bells` | 第 4 集，卡卡西向三名学员说明考验。**观察态 A：规则公布后** | CANON：卡卡西提出生存考验，见[第 4 集英文简介](https://naruto-official.com/en/anime/naruto1/list/01_228)第 2 句。DERIVED：两枚铃铛见站内第 4 集 `episode-3` / `passage-two-bells`。日文称「三人のうち一人しか合格できないといわれている」（据说三人中只有一人能过），英文写「only two of them will pass」，站内原段写两人；[日文原页](https://naruto-official.com/anime/naruto1/list/01_228)。不把概括的通过率和本次规则合并成一个无争议的名额字段。 |
| `shared-lunch` | 第 5 集，卡卡西下禁令后；佐助、小樱分饭给鸣人 | DERIVED：站内 `episode-2` 为木桩与禁令，`episode-3` / `passage-shared-lunch` 为分饭。卡卡西在本集但不是递饭者。英日官方第 5 集简介均未写午饭，不将动作升级为官网直接取证。 |
| `team-accepted` | 第 5 集，分饭之后，卡卡西让三人通过。**观察态 B：结论公布后** | DERIVED：站内第 5 集 `episode-4`，无独立场景、无独立公开锚点；回到[第 5 集章节](https://www.folio.example/work/naruto-tv-2002/chapter/kakashis-decision)读末段。CANON 仅到[官方第 5 集英文简介](https://naruto-official.com/en/anime/naruto1/list/01_229)末句明说主题是 `teamwork`；[日文简介](https://naruto-official.com/anime/naruto1/list/01_229)说考验要教三人一件重要的事，未宣布结果。 |

态 A 可查三人同队、考验及铃铛，不开放分饭与通过的回忆；态 B 保留前态证据，并开放第 5 集两件事。切回 A 重新收起后事。木桩可作为地点细节，但不能在 A 把午饭作为已发生事件；卡卡西不需要在 B 以后永远站在木桩边。**播出时间不是剧情时钟**：[东京电视台第 1–5 集旧档](https://www.tv-tokyo.co.jp/contents/naruto2002/episodes/episodes001_005/index.html)列第 4 集 10 月 24 日、第 5 集 10 月 31 日；这不等于木叶的两件事相隔七天。未核故事内日期、准确钟点、正片时间码或经纬度，不由截图光照反推。

## 复查方法与通过条件

在**已经确认是本机的库**中，用关闭 psql 启动文件的 `-X` 和会话选项 `-c default_transaction_read_only=on` 执行下列只读查询。用发布指针限定版本，不用测试 fixture 或历史草稿代替验收记录。仓库[测试用选题样本](../../apps/api/internal/service/knowledge/testdata/naruto-tv-2002.json)可复查英文集名、候选参考资料，但其中的绘图提示和第三方指南不能当作动画官方证明。[既有回跳验证记录](../growth/rehearsal-20261129.json)可交叉核对第 4 集公开链接。

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT current_setting('transaction_read_only'); -- 应为 on
SELECT work_id, slug, edition, version_id, revision, published_at
FROM published_worlds WHERE slug='naruto-tv-2002';
SELECT e.first_episode, e.last_episode, e.id, e.slug, e.scene_slug, e.place,
       e.chapter->>'read_state' AS read_state, e.passed,
       ARRAY(SELECT p->>'slug' FROM jsonb_array_elements(e.people) p) AS cast_slugs
FROM published_worlds w JOIN published_extensions e
  ON e.v=w.version_id AND e.edition_slug=w.slug
WHERE w.slug='naruto-tv-2002' ORDER BY e.first_episode;
SELECT e.slug, p->>'key' AS paragraph_key, p->'anchors' AS anchors, p->>'text' AS passage
FROM published_extensions e CROSS JOIN LATERAL jsonb_array_elements(e.reader_copy->e.slug) p
WHERE e.world_slug='naruto-tv-2002' AND e.v=10 AND e.first_episode IN (4,5)
ORDER BY e.first_episode, paragraph_key;
SELECT k.rule_code, k.data_state FROM published_worlds w
JOIN knowledge_completeness_results k ON k.work_id=w.work_id AND k.version_id=w.version_id
WHERE w.slug='naruto-tv-2002' AND k.rule_code='people.relationships';
ROLLBACK;
```

试点通过的判断：两次回跳分别命中 `passage-two-bells`、`passage-shared-lunch`；「通过」不伪造锚点；A 不提前泄露 B；角色档案不冒充同时在场；点到观察点明确看到「创作」而非「官方地点」。地图坐标、步行路线、NPC 常驻位置、自由对白和读者选择都是演示层；场景读模型中的「AI 场景插画」不是原片，不能拿它核验建筑、服装细节或人物站位。
