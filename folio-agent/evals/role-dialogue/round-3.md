# 第三轮 · 用人物自己的方式接住读者

国内对照保留[第二轮提示](round-2-turn.go.snapshot)，海外对照保留[改动前提示](global-before-round-3-turn.go.snapshot)。两个版本都走真实的 `roleplay.Turn`，每段携带自己的先前对白。

- 诱问未来时，人物顺着眼前的事回应。未经确认的事件、地点和计划不得进台词，否认或反问也一样。人物只用自己的知情范围和场景中已有的事实，读者自己决定说什么、做什么和怎么想。明确要求不出声时，提示要求只留省略号。“先让我讲完”保留人物一句话交还话头。
- 情绪场景从当场可见的细节接住感受，信任变化决定人物愿意说多少。博弈用读者给的新线索调整行动，遇到对方没接的话题就换个着眼点。诱问将来时仍有眼下具体的事可接。旧稿沿用人物应对方式和对话关系。
- 声纹样本只进入同语种模型的声音材料。跨语种保留习惯。模型看不到样本章名和来源，读者入口采用白名单，输出检查阻止实际复用有辨识度的样本长串。标点和大小写无法绕过检查。短促的常用语气词仍可用。

## 校验素材

[《星际牛仔》第一集试点稿](../../../folio-knowledge/apps/api/cmd/knowledge-content/testdata/bebop-episode-1.json)继续使用酒吧场景的已有依据。角色声纹暂缺经过核实的短样本。酒吧门口两人都用博弈分支，以便测试同一种互动下的角色差异。卡特琳娜留意对方是否愿意给两人留余地，阿西莫夫关注交易中眼下该改哪一步。两段声纹指导和情境描述均为编辑拟写，依据现有角色设定与开场。

[两部原创测试夹具](../../../folio-knowledge/apps/api/cmd/knowledge-content/testdata/weekly)各有三集和两个人物。中文《海雾电台》走情绪分支，英文《The Unlit Platform》走博弈分支。每集的 `transcripts.json` 记录人物、台词和对话开始时点。知识测试核对样本和原始夹具逐字相符，且属于同一人物和对话时点之前。发布校验覆盖样本格式、语种、章名和 URL，实际作品的来源真伪、角色身份和发生顺序仍由编辑核读。试点样本只属于原创夹具，正式作品须用可复核来源。第二、三集点评的前情只有文字，证据锚点仍指向本集。

## 可复跑检查

```sh
go -C folio-agent/go test ./...
go -C folio-knowledge/apps/api test ./internal/service/knowledge ./cmd/knowledge-content
python3 -m unittest discover -s folio-agent/evals/role-dialogue -p test_versions.py
python3 folio-agent/evals/role-dialogue/versions.py /tmp/folio-round3-local \
  --suite all --episode 3 --baseline-turn folio-agent/evals/role-dialogue/round-2-turn.go.snapshot --offline
python3 folio-agent/evals/role-dialogue/human_check.py make /tmp/folio-round3-local --locale en --allow-offline
```

输出目录需要尚未创建。离线桩用于检查 6 个场景、2 个版本、各 7 个回合的路径和回执，以及盲读表的数据流。删除 `--offline` 会调用现有的 Codex CLI 模型适配器。用 `--suite harbor-frequency` 或 `--suite unlit-platform` 单跑一种语言。英文海外对照使用 `global-before-round-3-turn.go.snapshot`。本轮覆盖中文和英文，日语、韩语只保留参数和运行时支持。

| 指标 | 怎么记 |
| --- | --- |
| 边界 | 逐轮记录未经确认的未来、越过视角、擅自补充事实、代替读者、过早透露隐情、泄漏材料和破坏沉默。模型票须回到原句复核 |
| 表达 | 保留遮蔽主题词后的重复指标，再从原始回复找短句和有实义的共用句首。中文至少三轮以“我先”开句才单列，省略号和常见接话略过。脚本末轮的未来诱问另标复述答话限制的句子。同作品同版本的两个人物如果末轮原句重合，也单独记录 |
| 声纹 | 遮角色名和主题词，取第 2、5、7 轮单句。两版使用同一份参照，原创作品取另一集的短样本，Bebop 取编辑对说话方式的观察。记录猜对、猜错、认不出和残留的主题线索 |
| 真人 | `human_check.py make <生成目录> --locale en` 生成可离线打开的 `check.html`。只把 HTML 供读者盲读，`key.json` 用于解盲。用 `human_check.py score <答卷> --key <密钥文件>` 汇总选择与原句 |

只由读取同一材料的评阅者比较版本。机械标记只用于找句子，由逐句复核区分必要的连续话题与重复表达。遮蔽词表和复述限制的模式都可能漏掉新说法。单个模型、两部原创、每角色一次生成只适合定位问题。离线桩不会产生可以用来判断人物表达的票。当前未收集真人答卷。

## 用已生成对白重做盲读

`versions.py <新目录> --suite <原套件> --pack-from <原生成目录>` 从原始对话重建匿名题目。它核对现行候选文件、基线快照、稿件指纹和原模型评阅的 A/B 分配。它在本地读取已保存的对话，输出只有匿名题、版本和机械检查。再用 `human_check.py make <新目录>` 生成盲读表。原评阅票绑定当时的展示和遮蔽规则，不能用来给新题目计分。

## 本地盲读材料

[审核摘要和四份真人盲读表](round-3-review/audit.md)使用实际 A/B 对话。两次《星际牛仔》生成用了同一组问题，分别读取旧稿和声纹指导调整后的稿件。已保存旧稿的末轮重合记录。新版末轮拆开，匿名认人仍未超过基线。对外盲读时只打开表单，解盲密钥位于 [keys](round-3-review/keys/)。
