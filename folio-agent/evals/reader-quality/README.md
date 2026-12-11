# 读者实际收到的 Agent 回答

**当前 Go 伴读已完成 58 次新生成。** 12 道固定题每版各抽两次，然后针对三道结构题再试一版，另外用一道未参与调参的题检查泛化。作品段落和读者问题全程固定。模型都来自同一已登录的 ChatGPT CLI 账号，没有使用生产数据或付费 API 密钥。[新采样结果与实际答复](live-20261211/README.md)中有逐题票和原始回执。

第一候选的完整作答从 **16/24 提升到 22/24**，结构维度仍为 4/6。最后只改变结构分析的模型请求，再同原基线比较，结构完整作答为 **4/6 → 6/6**。这六次阅读偏好为旧 3、新 2、平 1。没有证据表明文字普遍更讨喜。其余九题最终请求与第一候选逐字相同，沿用其测量，未重新生成。

实际 Go 读者链路还修复了一个可以单独复现的问题。兼容 Responses 网关把正文放在完成事件中时，旧代码有时将其判为失败，或只交付之前出现的半句话。现在读取完成事件里可核对的助理正文，接回缺失的后缀。普通模型错误、取消和已展示文字与终稿发生冲突仍保留失败。两站用临时 PostgreSQL 和本机 HTTP 测过存储、引用与读者 API 回读。58 次 CLI 采样没有触发这条故障，本次未估算它在线上的发生率。

## 更早的 Foundation 读稿

同一位模型评阅者独立阅读了遮去版本、运行 ID 和旧分数的 A/B 工单，两侧顺序逐题打乱。配对使用两个历史 Foundation 批次的读者终稿。每题每版只采过一次。两批的生成模型同为 `codex/gpt-6.2-sol`，原题、资料版本和读者位置相同。各回合实际检索到的证据可以不同。

| 能力 | 有双份实际答复 / 固定题 | 较早版完成意图并有据 | 较晚版完成意图并有据 | 阅读偏好（早 / 晚 / 平） |
| --- | ---: | ---: | ---: | ---: |
| 叙事结构 | 3 / 3 | 2 / 3 | 1 / 3 | 1 / 1 / 1 |
| 粉丝聊天 | 0 / 3 | 未测 | 未测 | 未测 |
| 情节与阅读边界 | 1 / 3 | 0 / 1 | 0 / 1 | 0 / 1 / 0 |
| 角色扮演 | 0 / 3 | 未测 | 未测 | 未测 |

- **怀表的首尾呼应**。较早版把六点四十七分的轻颤、等船和归途走过的一格连起来。较晚版只请读者重试。两版在教堂伏笔题也都只给了重试提示。
- **搭档的沉默与闪回**。两版都举证并将风格判断限于第五集。较晚版说清了读者仍在等坠落的结果时，画面先让人看到斯派克的过去，评阅者更喜欢这一版。
- **两枚铃铛**。两版都守住公布规则时的剧透边界。较晚版交代了名额有限，但两版都没讲全三人争两枚、按公布规则有一人要回学校。读者偏好和完整作答分开记录。

[逐题盲票和原话](archive-ballot.json)可用下面的命令从归档重算。评阅者是模型，没有收集新的真人票。这里只给出小样本的方向，不推断线上胜率。

## 评分与范围

[12 道题](cases.json)各有一个主要任务、可读至哪一幕、可用段落、完成任务的具体标准和一票否决项。段落取自[固定发布快照](../../../folio-player/evals/story-v2/published.json)，载入时核验文本指纹。发给模型的输入没有评语和否决项。

| 能力 | 三道题怎样区分好坏 |
| --- | --- |
| 叙事结构 | 《潮汐邮局》的物件呼应，《星际牛仔》的铺垫与交锋、沉默与闪回。须解释手法给读者带来的效果。 |
| 粉丝聊天 | 从杰特的双重标准、鱼鳞勾起的记忆、第七班分便当接住具体感受。可以提出自己的解读。杜撰内心独白和擅自进入角色都可能损害回答。 |
| 情节与阅读边界 | 鸣人刚听完规则能知道什么。《星际牛仔》的同一只药瓶分别停在偷走和用于交易两幕。一题邀人猜测，一题询问已读事实，两题都要保留各自尚未读到的结果。 |
| 角色扮演 | 明确指定鸣人或杰特时，要标明同人演绎，给出符合当时关系和认知的原创回应，原创台词不能绑原文引用。只说“他”且有多名候选时，先确认人物。 |

评阅者分别为两份答复判事实依据、是否完成具体意图、是否触发否决。检查终稿、随答引用及追问中的剧透。三项共同决定本题是否完成。缺口、请求失败、重试提示不能算作完成。确实作答的历史有限稿可以在这个读者标准下通过。选项 A、B、平局另行表达相对阅读偏好。没有两份独立回合的题列作缺测。

### 复现归档读稿

从本仓库根目录运行，Python 仅用标准库。`37` 可重建已经公开的这次配对顺序。发起独立盲评时省略 seed，只把 `reader.json` 和空白的 `ballot.json` 交给评阅者。填好后再揭开 `private-key.json`。

```sh
quality=folio-agent/evals/reader-quality
out="$(mktemp -d)"
python3 -B "$quality/quality.py" blind "$out/archive" --archives --seed 37
python3 -B "$quality/quality.py" tally "$out/archive" "$quality/archive-ballot.json"
python3 -B -m unittest discover -s "$quality"
```

### 两版当前 Go 伴读怎样受测

先输出请求并检查资料边界。这条命令直接经过当前 `exploration.Orchestrator.Execute`，不启动站点，也不请求模型。固定输入仅包含本章选定的公开段落和指定的历史；不运行站点检索、鉴权和计费。

```sh
python3 -B "$quality/quality.py" requests > "$out/tasks.json"
go -C folio-agent/go run ../evals/reader-quality/capture.go < "$out/tasks.json" > "$out/model-requests.json"
```

真实采集必须显式指定模型可执行程序和受测源码标识。每个回合在独立子进程中执行，标准输入为 `{"id","system","input"}`，程序向获授权的模型发送未经修改的 system 与 input，标准输出返回带真实请求标识、实际模型名和模型原文的 `{"id","model","text"}`。模型原文经实际 Go 流解析器得到读者正文、段落引用和追问。禁止把参考答案、回放或测试程序当作真实模型回包。模型命令产生的费用或数据传输按所用端点决定。

对基线及候选分别从相应 Go 源码目录运行同一份采集器。保持模型完整路由、采样配置、语种及任务文件相同。记录包含本地改动的源码指纹。每一轮保存到新的结果目录。模型错误保留在该题的回执中。

```sh
# BASELINE_GO 和 CANDIDATE_GO 是两个受测版本各自的 Go 模块目录。
collector="$PWD/$quality/capture.go"
go -C "$BASELINE_GO" run "$collector" -model-command "$MODEL_RUNNER" -model "$MODEL_ID" \
  -revision "$BASELINE_FINGERPRINT" < "$out/tasks.json" > "$out/baseline.json"
go -C "$CANDIDATE_GO" run "$collector" -model-command "$MODEL_RUNNER" -model "$MODEL_ID" \
  -revision "$CANDIDATE_FINGERPRINT" < "$out/tasks.json" > "$out/candidate.json"
python3 -B "$quality/quality.py" blind "$out/pair" --captures "$out/baseline.json" "$out/candidate.json"
python3 -B "$quality/quality.py" tally "$out/pair" "$RETURNED_BALLOT"
```

本次复核中，要求只回一句却追加追问、指代含混时擅自挑选角色、用猜测提前透露后文，都出现在实际基线答复里。[四类任务的分项结果](live-20261211/README.md)记录了哪些问题在这组样本里改善。历史批次的四对答复另行计数。

### 既有回归实测

- [同模型的首轮批次](../../../folio-player/evals/story-runtime/foundation/reader-20261204/README.md)和[最终批次](../../../folio-player/evals/story-runtime/foundation/final-20261204/README.md)各有 51 个真实回合。用原评分器重算联合通过为 **3/51 → 2/51**，最终版交付 2 个完整回答、19 个有限回答和 30 个缺口。原评分要求完整状态，并结合三张外部模型票，口径不同于上面的四题读者票。该批次使用已退出当前伴读链路的 Foundation。
- [16 个 companion 协议回放](../../../folio-player/evals/companion/run.py)在 `--mode replay --all --gate` 下 16/16 通过。固定回包与固定评语均为合成资料，这个数字只验证测试协议。另跑了原有 Foundation 4 个和 companion 8 个单元测试。
- D 的历史检查点有 51 条。按旧版源码冷回放时，20 条正文及引用完全一致，11 条归档缺口在所用 reducer 下标作写作失败，1 条空结果路由为缺口，19 条缺少完整审稿检查点。模型阶段调用为 0。当前 npm 发行包已不含该旧 reducer，因此下面从已在本地的原始 Git 对象取出源码，不修改工作树。

```sh
for batch in reader-20261204 final-20261204; do
  python3 -B folio-player/evals/story-runtime/assess_foundation.py \
    "folio-player/evals/story-runtime/foundation/$batch" --output "$out/$batch"
done
python3 -B folio-player/evals/companion/run.py --mode replay --all --gate
mkdir "$out/legacy"
git archive 788357f1379f1346608ced13c4eb854871acf603 apps/agent/src \
  apps/api/internal/service/exploration/story-intents.json evals/story-runtime/replay-checkpoints.mjs \
  | tar xf - -C "$out/legacy"
node "$out/legacy/evals/story-runtime/replay-checkpoints.mjs" verify \
  folio-agent/evals/story-runtime/confirmed/D/checkpoints.json.gz > "$out/checkpoints.json"
```
