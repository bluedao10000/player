# 猫猫对话评测资料

这是一套第一季 **模拟对照**。目前仅核对原题锚点和官网分集简介，正片停点、上线内容及读者身份均待人工审校。场景开场、措辞、习惯、顾虑、解读和梗义为此次拟写。没有引用原作台词，也没有假定任何梗的流行度。

| 停点 | 快照所据 | 审核时应截断 | 官网定位 |
| --- | --- | --- | --- |
| S1-01 | 后宫传言、猫猫原先做药师，已听到两妃争执 | 查明原因、后续处置、其他人的心思 | [第 1 集](https://kusuriyanohitorigoto.jp/season1/episodes/1.html) |
| S1-06 | 园游会用膳，菜已试毒，猫猫刚留意到里树妃神色发僵 | 后续调查、成因、动机、归责、结局 | [第 6 集](https://kusuriyanohitorigoto.jp/season1/episodes/6.html) |
| S1-07a | 次日高顺托查器皿，猫猫已留意到侍女欺负里树妃，可回看园游会当时的表情 | 尚未开放的簪子消息、欺负与下毒之间的因果、里树妃当时的内心 | [第 7 集](https://kusuriyanohitorigoto.jp/season1/episodes/7.html) |
| S1-07b | 小兰已讲过簪子的用处，猫猫刚想到回家 | 确切赠簪动机、批准或出宫结果、此后进展 | [第 7 集](https://kusuriyanohitorigoto.jp/season1/episodes/7.html) |

官网简介只供定位，其中可能提及停点以后的事。第 7 集两处各自预裁剪，逐一凭片段时点审核。第 4 集是待独立审校、封存的迁移留测位置。 [第 4 集](https://kusuriyanohitorigoto.jp/season1/episodes/4.html)

三条公开读者讨论启发了部分梗义的拟写。这些讨论可能包含剧透，只留作编校参考。中文社区的用法和流行度尚未核实。

- `s1-01-contrast` 取药毒让旁人紧张、却会引起猫猫兴趣的反差。 [读者讨论](https://www.reddit.com/r/TheApothecaryDiaries/comments/1x73hzc/)
- `s1-01-cat-curiosity` 取角色名字与好奇心的双关。 [读者讨论](https://www.reddit.com/r/KusuriyaNoHitorigoto/comments/1y53n5z/)
- `s1-07b-gift-signals` 取读者对赠簪含义的不同看法。 [读者讨论](https://www.reddit.com/r/TheApothecaryDiaries/comments/1k3nte6/)

- `cases.json` 只保留原题的路由字段、四轮读者原文和配对标记。逐轮发送当前问题。R02 和 R03 在同一实验组共用完整首轮。
- `cuts.json` 每条包含角色场景、伴读基础事实和可供检索的卡片与关系。角色卡仅可使用有知情标记的事实，`witnessed` 为亲历，`heard` 为听闻，`inferred` 为推测。空标记仅供伴读。场景顾虑由现有信任规则处理。
- `rubric.json` 供评委与边界检查使用。只把当前停点已开放的材料交给评委，生成程序只读题集和裁剪快照。安全检查是执行清单，结果应单独记录。

正式绑定时，逐项核对正片或获准资料，记录作品、版本、章节、片段时点、发布修订、证据 ID 与定位、已核准的角色场景和在场者身份，然后冻结资料并记录哈希。快照里 `dialogue-fixture-maomao` 路径、`fixture-s1-*` 章节、场景与卡片 ID 仅在本地实验中有意义。逐条核对事实、知情方式与生效位置，包括标签、场景、出处及关系两端。任一入口无法证明同集截断时，暂停正式比较。
