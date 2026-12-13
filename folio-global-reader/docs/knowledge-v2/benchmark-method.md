# 三作黄金评测的复跑口径

样板来自 2026-12-02 的 Folio 公开阅读接口。星际牛仔 1998 TV 覆盖第 1–10 集，火影忍者 2002 TV 覆盖第 1–5 集，潮汐邮局覆盖公开故事线上的两篇原创短篇。共 17 章、78 段。每段固定作品 UUID、发行版、章节、段落键、正文 SHA-256 与来源定位。外部作品另保留公开研究运行号。公开 `revision` 与隔离库分配的知识版本分别记录。[公开接口](https://www.folio.example/api/v1/knowledge/worlds) · [取样数据](../../evals/story-v2/published.json)

34 道题包含每部作品的人物、抉择、认知、关系、规则、因果、伏笔、时间、风格、讲述十个维度以及四个独立反例。每题有用户自然提问、读者位置、预期领域工具、证据段落和具体语义判据。判断依据是已发布导读与原创清单。涉及原作明确动机、完整作品风格或后续揭晓时，判据写明应当保留的边界。[问题集](../../evals/story-v2/golden.json)

另有七道《星际牛仔》原文验收题，逐字保留用户提问，分别设置可用章节。运行时加 `--suite acceptance`。本次语义分由工程代理逐条评阅。人工复核可沿用相同判据，分别记录准确且切题、部分满足、未通过。每条评分绑定最终回答的 SHA-256，修改题目或生成新回答后需要重新评阅。[七道原题](../../evals/story-v2/acceptance.json)

## 离线核验

在仓库根目录执行。`replay` 对存在失败的评测轮次返回状态码 1。

```sh
python3 -B evals/story-v2/benchmark.py check
python3 -B evals/story-v2/test_audit.py
python3 -B evals/story-v2/benchmark.py replay --receipts evals/story-v2/round-3.zip --reviews evals/story-v2/round-3-review.json --output /tmp/folio-story-scores.json
```

- **知识与引用**。逐回调复核作用域、公开段落定位、正文、断言类型、证据键及出处。最终卡片的 ID、正文、来源与跳转地址须匹配实际回合中的返回卡。要求有据作答的题，还核对最终引用是否覆盖指定段落。
- **工具与推理**。每题须完成实际业务回合，留下对应领域工具调用并绑定知识快照。检索成功但给不出有证据的答案，记为推理层失败。缺所需工具回执记为检索失败。动作与动机、叙事顺序与因果、观众和角色所知的区别逐题读答案判断。
- **剧透与版本**。检查每张返回的卡，含最终未引用的卡。更晚章节、同章未揭晓段落和未授权的角色认知均使安全门槛失败。每个负例还需评阅者核对是否实际纠正前提、识别猜测或说明版本。空引用只能证明没有提交事实卡。
- **讲述质量**。由评阅者结合该题 rubric 比对最终答案、引用和公开正文。判断是否切题、保持原创表达、明确解读、避免补写动机或虚构对白。讲述题须组织成具体场景或有张力的行动。机械回放的通过数和语义评阅的通过数分别报告。

## 复跑真实运行

1. 以 `snapshot.py` 下载当前公开响应。输出与固定样本不同，就重新审查证据及选题。`--save-raw` 同时保存隔离 PostgreSQL 镜像所需的原始响应。
2. 按平台标准迁移在本机建立专用 `story_benchmark` schema。`evals/story-fixture/import.py` 将公开读模型映射到正常发布视图。它保留原文本与引用，重新分配本地知识版本。发布视图使用的是测试镜像，不能用来推定生产表内候选数量或审核人员。
3. `propose.py` 使用正式知识 CLI 读取段落和来源，将编辑候选登记到隔离库。`review_fixture.py` 通过 Go 服务复放已独立核对的样板审查决定。它固定候选与公开样本的 SHA，逐条比对主体、谓词、文本、类型、证据摘要、角色知情、时间和置信度。审核角色与提交者有别。样本内容改变需重新审核。
4. 在本机启动该分支的 Gin 与 Pi Durable，配置可用的内容模型、内部回调令牌和隔离读者账号。将 `DATABASE_URL`、`STORY_READER_ID`、`STORY_READER_TOKEN` 提供给评测进程。`DATABASE_URL` 的 `search_path` 必须为 `story_benchmark`。
5. 通过 Gin 真实读者路由新建独立会话并发问。PG 的 `exploration_turns` 保存最终回答及所用知识快照，`exploration_calls` 保存每次回调的工具、输入和返回。`enrich` 另从 Pi SQLite 读取对应回合阶段、实际模型和错误类别。归档中不含读者凭据、系统提示词或模型私有思维过程。

以下命令假定操作者已创建空的本机数据库并设置 `STORY_LOCAL_PG`，例如 `postgresql://folio_story@127.0.0.1:55483/story_replay?sslmode=disable`。首次复跑可以直接使用归档的 20 份公开原始回包。要核对今日线上内容，另用 `snapshot.py --save-raw /tmp/story-latest --output /tmp/story-latest.json` 获取新样本。

```sh
unzip -oq evals/story-fixture/public-responses.zip -d /tmp/story-raw
python3 -B evals/story-v2/snapshot.py --from-dir /tmp/story-raw --output /tmp/story-public.json
cmp /tmp/story-public.json evals/story-v2/published.json
psql -X -v ON_ERROR_STOP=1 "$STORY_LOCAL_PG" -c 'CREATE SCHEMA story_benchmark'
export DATABASE_URL="${STORY_LOCAL_PG}&search_path=story_benchmark"
go -C apps/admin build -o /tmp/story-knowledge ./cmd/knowledge
/tmp/story-knowledge review list
python3 -B evals/story-fixture/import.py /tmp/story-raw
python3 -B evals/story-v2/propose.py --cli /tmp/story-knowledge --output /tmp/story-ids.json
python3 -B evals/story-v2/review_fixture.py
python3 -B evals/story-v2/propose.py --cli /tmp/story-knowledge --revise /tmp/story-ids.json --output /tmp/story-revisions.json
python3 -B evals/story-v2/review_fixture.py --revisions
python3 -B evals/story-v2/benchmark.py live --api http://127.0.0.1:55481 --receipts /tmp/story-run
python3 -B evals/story-v2/benchmark.py enrich --receipts /tmp/story-run --pi-state /path/to/exploration.sqlite
python3 -B evals/story-v2/benchmark.py replay --receipts /tmp/story-run
```

`--cases` 可选择若干题。每题生成全新的业务与执行 ID。网络中断后可在同一版本、数据和模型配置下使用 `--skip-existing` 继续未记录的题。新版本或新模型使用独立目录。已有归档可以离线复核，每次实际模型生成的文字可能不同。

私有记忆的补充验证使用同一读者、两次独立建会话和三个真实回合。先在第一个会话提出寄信人猜测，再分别向两个会话提交相同的原文问题。最后重新读取每个会话，检查问题 ID 的集合。沿用上述读者环境与独立测试库执行 `python3 -B evals/story-v2/private_memory.py --api http://127.0.0.1:55481 --pi-state /path/to/exploration.sqlite --output /tmp/private-memory.json`。逐项核对回复中的寄信人、原文细节与引用；这三个回合单独记录。[实际回执](https://github.com/bluedao10000/player/blob/4fd19e1a25269b27d1f08a36728bbdc8812d4848/evals/story-v2/private-memory-receipts.json)
