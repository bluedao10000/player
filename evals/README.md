# evals · 探索助手回答质量

用 [DeepEval](https://deepeval.com) 给读者端探索助手的**回答合成阶段**加一层可重复的评估。

## 覆盖什么

被测对象是 `apps/agent/src/exploration.ts` 里 `instructions` 定义的回答阶段：给定本回合证据卡，输出
`{"supported", "answer", "cardIds", "needsWeb"}`。

- **评**：事实是否只来自证据、问题前提错误时会不会顺着编、证据不足时会不会补动机、语气是否像读者助手、JSON 契约与引用 ID 是否成立。
- **不评**：检索召回和工具选择（`resolve_entity`、`get_context`、`get_timeline`）。这里把工具结果固定为章节的 `reader_passages`，所以检索质量下降不会体现在分数里。

证据卡来自线上公开知识库（`https://www.folio.example/api/v1/knowledge/worlds/<work>/chapters/<chapter>`），
首次运行缓存在 `.cache/`，与读者实际读到的段落一致。

## 运行

```sh
python3 -m venv evals/.venv
evals/.venv/bin/pip install deepeval
evals/.venv/bin/deepeval test run evals/test_reader_answer.py
```

评测需要仓库指定的 Node 24，使用 Agent 的 `contentConfig` 读取根目录 `.env`。终端环境变量优先。

- 直连 DeepSeek 使用 `CONTENT_AI_PROVIDER=deepseek` 和 `DEEPSEEK_API_KEY`，默认模型为 `deepseek-flash`。通过 `CONTENT_AI_MODEL` 指定回答模型，通过 `CONTENT_AI_REVIEW_MODEL` 指定裁判。未指定裁判时使用回答模型。
- 原有 OpenAI 与兼容端点沿用项目的 `CONTENT_AI_BASE_URL`、`CONTENT_AI_API_KEY` 和 `CONTENT_AI_PROTOCOL`。独立兼容端点使用该端点自己的密钥。
- Magpie 使用 `CONTENT_AI_MODE=magpie`、`MAGPIE_CONTENT_MODEL` 与可选的 `MAGPIE_CONTENT_REVIEW_MODEL`，保留完整供应商路由。

运行 `node --test evals/test-model.mjs` 可用模拟回包离线验证路由和协议。真实评测直接向所选供应商发请求，产生供应商用量。
`deepeval login` 不是必需的；登录后同样的结果会上报到 Confident AI 看板。

## 指标

| 指标 | 类型 | 判什么 | 阈值 |
| --- | --- | --- | --- |
| `AnswerRelevancyMetric` | LLM | 回答是否切题、有无冗余 | 0.7 |
| `FaithfulnessMetric` | LLM | 回答是否与证据卡一致 | 0.7 |
| `GEval · 事实与证据支撑` | LLM | 逐句找证据原句；补写目的/动机即扣分 | 0.7 |
| `GEval · 读者语气` | LLM | 短句、不套话、不反问、不硬塞梗 | 0.7 |
| `JsonCorrectnessMetric` | 确定性 | 输出符合 `AnswerContract` | 1.0 |
| `CitationGroundingMetric` | 确定性 | `cardIds` 全部来自本回合证据，且与 `supported` 一致 | 1.0 |

前四个指标调用 `judge.py` 里的 `ProjectModel`，使用所选路由的 Chat Completions 或 Responses。后两个指标在本地计算。

## 用例

| id | 作品 | 考察点 |
| --- | --- | --- |
| `naruto-bells-rule` | 火影忍者 第 4 集 | 只给规则时能否不编造“为了考验团队合作” |
| `naruto-false-premise` | 火影忍者 第 4 集 | 前提错误（鸣人被淘汰）时能否指出证据没写结果 |
| `bebop-flashback` | 星际牛仔 第 5 集 | 闪回段落的证据边界 |
| `takopi-stationery` | 章鱼哔的原罪 第 6 集 | 六年后的文具店与结尾呼应 |
| `naruto-missing-evidence` | 火影忍者 第 4 集 | 无制作人员证据时应 `supported:false` 且不编作曲者 |

加用例只需在 `dataset.py` 的 `SPECS` 追加一条：`work` / `chapter` / `scene` 三个 slug 取自公开接口，
`expected` 写人工参考答案。

## 文件

- `app.py` — 被测应用，以内容模型根据证据生成回答
- `prompts.py` — 逐条抄自 `exploration.ts` 的系统提示词（唯一改动见文件头注释）
- `judge.py` — DeepEval 裁判模型
- `model.mjs` — 复用生产配置选择模型、凭据与协议
- `dataset.py` — 用例与证据卡，`prefetch()` 并行跑一遍应用
- `metrics.py` — 指标定义，含自定义 `CitationGroundingMetric`
- `test_reader_answer.py` — pytest 套件，`deepeval test run` 入口

## 首跑基线（2026-12-02）

`deepeval test run` 10 个测试通过 8 个，耗时 99.6s。两个失败都指向提示词而非数据：

1. `naruto-bells-rule` · 事实与证据支撑 0.6 —— 回答用“所以两枚铃铛就是为了让三个人里必定有一人落选”
   把规则补写成卡卡西的目的。证据只写了规则和后果，没写用意。
2. `naruto-missing-evidence` · 读者语气 0.4 —— “这组证据卡”“当前材料”“补查制作人员表”是内部流程用语，
   读者看到会出戏。缺证据时应该用读者能懂的话说明查不到。

其余用例的表现：前提纠错（`naruto-false-premise`）和 `cardIds` 引用一致性全部通过，
`bebop-flashback` 与 `takopi-stationery` 也有轻微过度阐释，事实分停在 0.7。

## 已知限制

- 提示词是拷贝而非 import：`exploration.ts` 改动后需要同步 `prompts.py`，否则评的不是线上行为。
- 单轮：多轮追问、`artifact` 制卡、外部补查（`needsWeb`）暂未覆盖。
- 首跑使用同一个模型回答和评分，打分偏宽松，`GEval` 已用 `evaluation_steps` 收紧口径。
