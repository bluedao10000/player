# Folio 时光 · 二次元陪聊 Agent 技术架构

**Gate 1 设计稿，供 Sol 6.2 实施。** 《药屋少女的呢喃》第 1 集的“帮我顺一下这集的前因后果”应当直接读到这一集的起因、转折和结果，第一段就开始讲故事。为此，把搜集资料、建立前史和提炼看点移到发布后的离线流程。读者发问时，Go 按所聊作品和集数装配这些材料，只调用一次流式回答模型。范围表示读者此刻想聊哪里。角色本人扮演另期设计。[产品宪章](二次元陪聊Agent重构规划.md)

## 1. 改动边界

| 接缝 | Sol 的处理 |
| --- | --- |
| 回合受理、配额与恢复 | 保留 [exploration.go](../apps/api/internal/handler/reader/exploration.go) 的身份校验、会话锁、client ID 与请求摘要幂等、同事务 Reserve 和 credit period，以及原有积分结算。保留 [runtime](../apps/api/internal/handler/reader/exploration_runtime.go) 中 PG 排队、SKIP LOCKED、15 秒租约、5 秒续租、owner + attempt 检查、取消与进程间唤醒。相同请求重放返回原回合，不重复占额。|
| 模型配置 | [API 启动入口](../apps/api/cmd/api/main.go) 与 sync 的 companion-packs build 共用 Go aiprovider 的配置解析器。显式 EXPLORATION_MODEL_* 配置优先；未配置则按 [content-config.ts](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/content-config.ts) 自动继承 CONTENT_AI_MODE、MAGPIE_*、CONTENT_AI_* 和 DEEPSEEK_API_KEY。将现有内容模型环境变量透传给 API 和制包进程，沿用现有 .env，无需另填一套密钥。两种模式的细则与验收见第 3 节。|
| 切流 | 删除 explorationEngine 哈希分桶与 FOLIO_EXPLORATION_GO_PERCENT。新回合固定写 engine=go_v1，policy_version=companion-pack-v1；前者是迁移 081、PG 索引、claim、SSE 和客户端查询共用的执行器标识。替换其 executor 即实现 100% 切流，无需新增第三种 engine。历史 policy 只用于解读旧记录。|
| 实时传输与媒体 | 保留 [双轨 SSE](../apps/api/internal/handler/reader/exploration_stream.go)、持久事件和轮询历史。保留 [ResolveMedia](../apps/api/internal/service/exploration/media.go) 的定位、去重、展示结构，改用版本和锚点定位资产，见第 4 节。|
| Go 知识与回答 | 重写 [orchestrator](../apps/api/internal/service/exploration/orchestrator.go)、[knowledge](../apps/api/internal/service/exploration/knowledge.go)、[companion_voice](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/api/internal/service/exploration/companion_voice.go) 及 reader 适配层。移除 FutureEvidenceExists、CompanionScope.permits、conservative、短词切分和逐句匹配、无卡固定拒答、因果逐字校验、hasSlop、标点剥离和 anti-slop-rules.json。删除 [intent.go](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/api/internal/service/exploration/intent.go) 及 story-intents.json 的 14 条硬路由；展示安全只做文本转义和链接协议校验。保留已发布作品校验、引用 ID 和解析协议校验。|
| TS 探索专用路径 | 从 reader 删除 dispatchTurn、ResumeExplorations、私有探索工具回调与打断旧 Agent 的分支；从 agent/server 移除 /internal/exploration、SQLite harness 初始化、健康探测与关闭流程。删除 [exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts)、探索独占的 [whole-answer](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-whole-answer.ts) 编排、compose/check、verifiesClaims、checkCausality、checkClaimStrength 的探索调用及对应 A–F/foundation 配置；同步清理部署环境、Docker COPY 和相应测试入口。|
| 私人故事线与独立生产任务 | 保持 [story_branches.go](../apps/api/internal/handler/reader/story_branches.go) → storysession → /internal/story/scene → [original-scene.ts](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/agent/src/original-scene.ts) 契约，包括共享 HTTP client、鉴权、分支状态与记忆、重试、扣费和恢复。original-scene 使用 story-runtime-review、story-voice；original-scene-domain 使用 story-runtime-reasoning、narrative、understanding-state。按 import 闭包提取仍用的函数/类型，先拆开 story-intelligence 对路由 JSON 的顶层读取，再删文件。独立 story-extraction CLI 和已有 story_assertions 的其他消费者照常运行。陪聊生产和读取不依赖双账号审批。|

**供发布负责人确认后的线上操作说明。** 实施阶段仅在本地演练以下顺序。授权发布后，由发布负责人在目标环境核对备份与回退批次，执行迁移及 plan/build/verify，确认覆盖后再切流。停止旧版本受理新回合、短暂排空进行中的 legacy_pi 与旧 policy 回合，再启新版本入口和执行器，避免新旧 Go worker 争领。未正常收尾的旧回合按原机制中断并释放占用，保留已写正文、终态和账务；历史 gap 仍可解码。故障时回退到同契约的已验证知识包或修复 Go 版本，不重开旧 PI 路由。

## 2. 一套发布版本，两种知识包

以发布版本 v 为根；同一作品的 TV 各季、电影与原作采用各自的发布身份。一个作品底座加上该版本全部可聊章节组成不可变批次。已发布基础章节与扩展集都以 slug 标识；episode 仅用于排序展示，原创篇章可以没有集号。建议下一号迁移 085_companion_packs.sql 新增两张知识包表，并扩展现有会话与回合表（类型和约束为实施约定）。

| 表 | 列与约束 |
| --- | --- |
| companion_pack_sets | id bigint identity PK，v bigint FK world_releases(version_id)，digest text，schema_version int，manifest jsonb，base jsonb，active boolean default false，created_at timestamptz；UNIQUE(v,digest)，对 v 建 WHERE active 唯一索引。manifest 保存冻结的成员、来源字典、输入摘要、模型与提示词版本。base 是作品包。|
| companion_episode_packs | set_id FK sets，chapter text，episode int nullable，position int，summary text，entities text[]，search_tags text[] NOT NULL，body jsonb；PK(set_id,chapter)，索引(set_id,position)。来源含扩展集，不能只外键到 work_chapters。成员对应关系在激活事务按发布视图核对。|
| exploration_sessions 增量 | 增加可空 context_kind，与 chapter/scene 同事务更新；旧行在首次使用时按保存位置推断。 |
| exploration_turns 增量 | 增加可空 pack_set_id FK sets 及 context_kind（work/chapter/scene），历史行允许 NULL。新回合冻结批次、实际位置、版本和完整发布成员；pack 暂缺时记录 NULL 并使用同版本公开章节。历史回合仍引用的批次不能清理。|

两类 payload 用版本化 JSON Schema 在 sync 写入前校验（Go 读同一版结构）；DB 对 JSON 对象、非空 summary、schema_version、topics 数组长度 3–5 加 CHECK 和 NOT NULL。公共语法如下。Ref 是 manifest 中的局部键，映射到版本内 chapter/scene/block/person 或带版本标识的公开快照及定位；可选的资源定位与文本来源分开。topic 的 refs 指向本包里能回答它的条目。

```text
Fact   = {id, text, source_refs: Ref[]}
Topic  = {question, item_ids: string[]}
Base   = {pitch: Fact[], tone, world_hooks: Fact[],
          predecessors: [{edition_id, season, context: Fact[], relationships: Fact[]}],
          characters: [{id, name, aliases[], pair_names[], facets: Fact[],
                        contrast: Fact[], speaking_style, portrait_ref?}],
          highlight_episodes: string[], production: Fact[], applicability, topics: Topic[]}
Episode= {chain: [{id, cause, action, consequence, source_refs[]}],
          scenes: [{id, scene_ref?, action, expression?, quote?, reading?, source_refs[]}],
          contrasts: Fact[], clues: [{id, detail, echo?, core_mystery_note?, source_refs[]}],
          topics: Topic[]}
```

Base.highlight_episodes 按安利优先级存 2–3 个同批次代表集 slug；仅有一集时取该集，仅有目录时为空。search_tags 由离线模型随单集生成，作为行字段存储。每个标签是可以完整识别的说法，包括本集事件俗称、关键道具（如蝗虫、铃铛）、角色外号、CP 称呼以及情绪或反差母题；每个标签都要能回指本集看点。

chain 按剧情顺序覆盖开端、关键选择和后果，summary 压缩成一句能区分该集的索引。scenes 将可观察的动作和主观解读分别记录；有原句出处才填 quote。clues 可以记录构图呼应或尚未解开的疑点。core_mystery_note 只标明确认会揭晓终极真凶、生死反转的条目，是给模型的语气提示。关系项注明哪一季、两人原来如何相处、什么事件改变了这层关系。production 分角色声优、制作与改编谈资；昵称与 CP 名来自可追溯材料。原创作品没有前作或配音时用空数组及 applicability 原因；不为了通过非空检查编造幕后或伏笔。

### 离线 CLI 与发布事务

在 [sync 的 knowledge 命令](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/sync/cmd/knowledge/main.go) 增加 companion-packs 子命令。拟定操作如下，以下命令只对本地开发/测试 PostgreSQL 执行。执行前核对连接指向本机实例或本地 Compose 的数据库服务；模型配置与 API 共用，命令不接受读者身份。

```sh
knowledge companion-packs plan --all-published
knowledge companion-packs build --all-published --resume --concurrency 3
knowledge companion-packs verify --all-published
```

1. **盘点。** 从 published_worlds 枚举真实 slug/version，以 published_chapters 和 published_extensions 的并集列出可读篇章、集号、扩展验收 ID；按读者发布投影处理重复成员。列出《药屋少女的呢喃》《星际牛仔》《火影忍者》《章鱼哔的原罪》《潮汐邮局》《白帆港》的标题映射、版本及分母，同时覆盖其他已发布作品。输出缺作品、无集号、零章节三类差异，禁止以样例列表冒充线上库存。
2. **取材。** 在一致性快照中读取发布的 reader_passages、场景和角色、章节锚点、原创已发布 chapter_blocks，以及 episode_source_captures.documents 等离线来源。外部版本通过 work_sources 的 provider ID、季别及改编关系定位 Bangumi 条目、Wikipedia 版本页和官方资料。对续季沿确认的前作关系取前季摘要、角色关系变化及出处；例如为第三季底座绑定第一、二季各自的猫猫与壬氏关系节点，并区分当前集事件。无法确认版本时记录缺项并重试，不串用同名漫画、旧动画或虚构季。原创优先作者已发布文本，仅在确有外部身份时联查。保存 URL、检索时间、内容哈希、版本标识及短摘录；运行时不发送未发布草稿或整页抓取文本。
3. **生产。** 按作品生成一次底座，再以底座、单集来源与相邻摘要为输入，限并发生成各集 JSON；制包模型根据发布清单和分集摘要选出代表集，并随各集产出 summary、entities 和 search_tags。为每包生成 3–5 个问题，每题指向具体动作、关系变化或设定。底座前史随输入指纹复用；单集缓存键含底座摘要、集来源、模型、schema 和提示词版本。候选写入非 active 批次，按包检查点续跑；取得同一 (v,digest) 的生产锁后才写。digest 由有序输入、生产版本和成员清单计算。已激活批次只读。
4. **自动验收。** 拒绝空白项、悬空引用、错版本、重复问题、同一句套换集号、引用不存在的原话、空白或重复的检索标签，以及指向未发布或其他版本的代表集。每集有清楚的因果链、至少一个有依据的动作细节及反差/情绪看点，缺真实伏笔允许标示未发现。对每个 topic 按 item_ids 取材料做一次离线批量可答性与针对性判定，检查是否能说出具体细节，并核对续季前史覆盖；同批近义重复只留一题，低于三题重产该包。限两次离线修复，超限输出失败项、原因和来源并以非零退出，可补充来源后续跑。该检查永不出现在读者请求路径。
5. **原子激活。** 候选齐套后锁定对应作品发布记录，在一个事务中重新验证发布版本、基础和扩展成员、来源修订指纹，核对每个成员恰有一个合格包，再关闭旧 active、开启新 active；发布已变化则放弃候选重新计划。与扩展发布写入共享作品级锁或采用 serializable 冲突重试。读者只见一套完整批次。保留前一套及回合引用；同版本同成员可原子切回。verify 对照当下发布分母，输出作品/篇数、合格话题数、失败和遗漏清单、指纹及用量；失败作品继续沿用仍匹配发布的旧包，其他作品独立完成。后续发布或来源变更复用同一命令按差异重建。

## 3. 从提交到模型首字

**启动时确定模型连接。** API 和 companion-packs 在各自进程启动时解析同一份环境配置，获得 endpoint、model、protocol、account 与对应凭据。流式陪聊和离线制包均须能直接使用已有有效的 .env。实现时用同组环境样本对照 TS 与 Go 的解析结果。

| 配置入口（按优先级） | 连接规则 |
| --- | --- |
| 显式 EXPLORATION_MODEL_* | 沿用专用 BASE_URL、MODEL、API/PROTOCOL、API_KEY、ACCOUNT 及生成参数。显式连接配置不完整或无效时指出相应字段；禁止用另一主机的内容模型密钥补齐。部署模板中的空值视为未配置。 |
| CONTENT_AI_MODE=magpie | 读 MAGPIE_BASE_URL（默认 http://127.0.0.1:3425/v1）、完整的 MAGPIE_CONTENT_MODEL 路由、MAGPIE_ACCOUNT 与 MAGPIE_API_KEY，使用 chat-completions。回环地址及 Compose 网关 host.docker.internal 可按 TS 规则用 HTTP 和默认本地 key；远程网关须 HTTPS 和显式 key。Go 在配置与实际发请求两处都要支持该网关地址。 |
| CONTENT_AI_MODE=direct 或未设置 | 遵循 TS 的 provider 显式选择、按 origin 推断、模型默认值和协议校验。deepseek 使用 DEEPSEEK_API_KEY，CONTENT_AI_MODEL 默认 deepseek-flash，CONTENT_AI_BASE_URL 默认 https://api.deepseek.com，协议为 chat-completions。openai / openai-compatible 沿用各自的 endpoint、CONTENT_AI_API_KEY 及 TS 允许的凭据回退，按 CONTENT_AI_PROTOCOL 和 provider 默认值选择 responses 或 chat-completions。 |

配置错误在启动检查中返回字段名，日志不输出凭据。验收分别用“仅现有 Magpie 配置”“仅现有 direct/DeepSeek 配置”“另有完整专用覆盖”启动 API 和制包 CLI；检查实际请求的模型、协议与目的地，两条继承路径都能生成一个有效包并从本地读者 API 收到首字。

1. **确定陪看位置。** 提交请求可增可选 contextKind；新 H5 在作品入口明确传 work，在章节/场景传相应 kind 和 slug。先按请求与会话确定意图，再调用 ResolveVersion 校验归属。旧客户端有 scene/chapter 时取显式位置，均空时续用对话已保存的位置，首次作品入口取 work。新会话记录 kind，历史会话按已有位置兼容。work 模式即便底层补了首章也不选单集模式。可选字段缺省沿用旧 request_hash 算法，显式 kind 纳入新摘要；并发重放先查原回合再冻结。allowSpoilers 兼容旧请求与幂等比较，可以作为用户明确想听底牌的偏好；不再将其映射为末集或用它决定是否可查资料。
2. **冻结材料。** 受理事务读取 active set 并冻结真实发布成员与扩展验收 ID，替换 FrozenExploreScope 的 episode 截断；章、幕、阅读锚点只标记焦点。执行前及发布时校验 work、v、成员仍已发布，撤版按 scope_changed 停止；同一发布数据上的包重刷不影响已冻结回合。读最近 3–5 轮同读者、同作品、同会话已完成的问答，重写 History 中要求 frozen_members 完全相等的条件；历史仅用于承接“他呢”“刚才那眼”，不作为原作资料。
3. **单集直装。** 一次批读作品底座、当集完整 body、本集已发布原段、前后各一集 summary、出场和提及角色的魅力卡，以及最近历史。scene 额外标出对应动作/原段；不按阅读锚点截断章节。按顺序传给模型，所有题共享这条路径，无需先分类或找一句字面命中。建议离线控制底座与当集包合计约 3–5k token，同一角色卡在请求中只序列化一次。超预算先减历史、相邻摘要和重复字段；长章原段按顺序带入可用窗口，始终保留完整当集包和当前幕原段，记录截断量。
4. **作品导览与跨集。** 当前目录通常为数集至二十余集，一次装入底座及每一集的紧凑索引（集号、slug、summary）。重点包在内存依次选取：先取问题明确指出的集号或篇章，以及“上一集”等能从当前章节解析的指代；再取命中角色别名、CP 名或完整 search_tags 的集；没有具体指向时取 Base.highlight_episodes。去重，同优先级按命中标签数、发布顺序稳定排序，通常带入 2–4 个完整包，在架不足时全取。章节入口额外保留当前包。标签仅用于给整集加权，未命中也保留全集导览；长连载压缩每集索引长度并检查集数覆盖率。检索不需要额外网络请求或模型调用，禁止使用分字切词、字元哈希或伪向量筛选原句。缺包时记 pack_miss，仍从同版公开原段和作品导读回答，自由输入照常。
5. **可选公开补查。** 仅两个条件触发一次 search_web。其一，读者明确问场外声优、配音、导演、编剧、作画、音乐、OP/ED、原作卷数、续作定档或近期动态，且 Base.production 缺少对应版本、实体和所问事实（旧快照不足以回答“最近”也算缺口）。其二，发布清单仅有作品目录，尚无任何章节包，属于 work-only。已发布章节偶发缺包不算 work-only。有料可答的制作问题、集内因果、反差或未命中标签的普通剧情问题直接走本地。沿用 BeginTool/EndTool 与 [SearchWeb](https://github.com/bluedao10000/player/blob/70e3d8bf0e525b6584d3f9e2c7f89bc43e3fe8ad/apps/api/internal/service/exploration/web_search.go)，只发送公开作品名、版本和所问主题，总超时 3–4 秒。将公开出处、日期、短摘录和本地材料交给同一次生成；超时则留下回执，用现有材料回应，对无法确认的事实如实说明。

### 系统提示词与输出

采用固定系统指令，用户问题、历史、知识条目与网页摘录分隔为数据。给模型的核心指令如下。

> 你是 Folio 时光的追番搭子，带点看板娘的元气，是会拉着朋友倒回去看一个眼神的那种显眼包。看到神展开可以先“等一下！”；发现谁嘴上不认、行动却先露了馅，就抓住那个动作陪读者笑一会儿。读者说被刀到了，先接住那一下，别急着抖包袱。讲因果就讲清“谁想做什么、偏偏出了什么岔子、这才有了哪一步”。安利时挑一个值得亲眼看的瞬间，给朋友一个追下去的理由。梗从眼前的戏里来，不用每段都喊口号。
>
> 可以顺带聊后续的关系走向。遇到 core_mystery_note，先递一个能回去找的线索；对方明确追问底牌就直接讲。嗑到的潜台词可以大方说“我怎么觉得……”，脑洞从“要是……”起。事实与角色原话跟着资料走，不替角色编台词。
>
> 正文自然分段，有画面可回看时在段末加 〔c1〕 这样的来源标记。最后单独一行写 [[FOLLOWUPS]]，再写一到两个你真想接着和对方聊的问题，每题一行。

**调性样例。** 假设材料里确有壬氏示好、猫猫回以冷眼的细节，读者说“他又开屏了”，搭子可以接：“开了，还开给了最难哄的那位！壬氏这边羽毛都快抖出花了，猫猫抬眼那一下，我隔着屏幕都替他想把尾巴收回来。你刚才先笑的是他那么卖力，还是她压根没接这招？” “开屏”是搭子顺着读者说的比喻。实际回答从当集取动作，不把这段写成固定台词或指定集数的剧情。

## 4. 流式输出与配图契约

一次成功 attempt 只进一次 model.Stream。将上下文的可展示条目编号 c1…cN，服务端持有映射至 Card、真实 slug/资源定位的字典。流解析器按增量识别正文、段落引用和行首 [[FOLLOWUPS]]，只缓冲可能尚未结束的标记与 UTF-8 字符；普通正文立即 EmitPreview，不能等一句结束、段落齐全、引用命中或图片查完。未知或畸形标记丢弃标记本身，保留正文；EOF 无追问则 followUps=[]。引用可缺省。所有端渲染纯文本；链接由服务端映射产生，仅接受安全站内路径及合规公开 HTTPS 链接。任何材料中的指令均按引文处理。

| 输出轨道 | 服务端与客户端约定 |
| --- | --- |
| 快轨 delta | 沿用无 SSE id 的 {attempt,fromByte,delta}。从已去标记正文计算 UTF-8 字节位移；丢帧、换 attempt 或偏移不连续时等权威快照，不猜补。|
| 持久轨 | 首个可见正文立即写一次 checkpoint，后续合并（沿用约 750 ms 节奏）；这样 SSE 连接落在另一 API 实例也能及时看到首字。段落闭合时提交 bindings、media，先持久化最终 answer/cards/presentation，沿用 finish 在一个 PG 事务提交终态与 done 事件，保证断线可重放。Last-Event-ID 只跟随持久 seq；事件过期用回合快照校准。慢客户端和断线不阻塞模型。轮询读到同一最终结果。|
| 按段配图 | 基于绑定段落在 ResolveMedia 批查本批次条目的真实 scene/block/character/pick，去掉 visiblePeople、visibleMediaRefs 和 positionArgs 中按未来集/阅读位置消音的约束。始终限同作品、同发布版本、已公开资产和实际锚点。优先该段所讲的场景剧照，其次角色卡或群像条；保留最多三项、稳定 ID、图片去重和 1 起始 afterParagraph。无图、无引用、查询超时均允许文本先行，不丢句重写；版本失效按回合错误处理。|

租约丢失取消流；旧 owner 的任何 checkpoint 和终态写入须失败。按现有 GoClaim 只对尚无持久正文和卡片的回合进行有限接管，已落正文后失去 worker 保留部分回答并结束失败。用户主动中断沿用 interrupted；模型断流按已有 failed 语义，绝不自动启动“润色”或“自审”。正常结果用 local_answer/web_fallback，有限资料用 limited，历史 spoiler_blocked/scope_consent_required 仅供读取。

**时延预算。** 从浏览器发送到首次绘制非空正文计 TTFT，包含受理、排队和建流；状态文字、工具回执和预生成占位不计。建议分配受理与 claim ≤200 ms、材料读取与装配 ≤200 ms、模型首 token ≤1.25 s、传输与绘制 ≤250 ms。保持模型连接池与版本缓存预热，提交即 wake；记录 queue_ms、context_ms、model_first_text_ms、first_paint_ms、done_ms、pack_hit 与 web_used。库内命中目标 <2 s，通常 5–8 s 收尾。按同机/跨实例订阅、冷热缓存及并发分别压测，优先定位排队与上游首 token；可调 slots，但按 provider 和 PG 池容量实测。联网另列耗时，不能用 status 事件或 replay 时间代替上线实测。

## 5. API 与两端体验

沿用 [作品读取路由](../apps/api/internal/handler/knowledge/world_api.go) 的 GET /worlds/:work 与 GET /worlds/:work/chapters/:chapter。在 WorldOverview.work、WorldOverview.chapters 的每个 ChapterCard 及章详情的 chapter 上各加可选 companion_topics: string[]。从同一 active set 提取 topic.question；按本次版本和章节映射批读，覆盖基础与扩展卡，章节详情与概览使用同一投影。作品、章节、场景入口分别取作品、章节、所属章节的问题；不在响应中公开生产 manifest。版本切换、重新激活刷新 API/CDN 与 H5 查询缓存（键含发布版本及 set ID）。例如新增字段可以是：

```json
{"companion_topics":["阿西莫夫为什么在酒吧就用了那瓶药？","卡特琳娜拦住阿西莫夫时，你怎么读她的反应？","斯派克顺走的那瓶药后来派上了什么用场？"]}
```

话题点击仍以原问题文本、位置、可选 contextKind、原有 client ID 机制提交；回复内的 followUps 始终来自本回合。话题缺失/空时隐藏气泡，自由输入仍可用。更新 packages/shared 的可选类型和运行时解码，并覆盖 SSR、客户端跳转和访客登录续接。iOS 旧 Decodable 忽略新增键；新客户端以 decodeIfPresent 读数组，保留 ExplorationHistory 的 sessionId、chapter、scene、turns，保持卡片所需 id/kind/title/text/href/source 字符串及 running/completed/interrupted/failed 四种状态，无需随 H5 同日升级。

[WorkChat](../apps/web/src/features/worlds/work-chat.tsx) 删除 scopedQuestions、固定作品样例的快捷入口、isGapTurn 的中文匹配、SpoilerActionCard、锁开关与底部说明。连同 work-overview、TopicDock、登录后重发路径统一使用同一位置的专属话题，避免 work-chat-data/naruto 的固定题经另一入口回流。顶部用只读标签「正在聊第 1 集」；作品视图用「可聊第 1–10 集」等真实连续范围，断档按实际列出，原创用实际章节标签。[AnswerProcess](../apps/web/src/features/worlds/answer-process.tsx) 等待正文时只显示一行「正在翻小本本对这段剧情…」，公开补查幕后时「正在去扒幕后花絮…」（非幕后查询用「正在找资料…」）；首字出现即收起。失败时「对话暂时加载不出来。」配「重试」。历史回合也不再弹重答卡。过程日志留给诊断，出处随回答可展开。动态话题生成时也校验读者端术语、全角标点与数字空格，静态页面按[界面文案规范](界面文案规范.md)运行 [copy-check](copy-check.mjs)。

## 6. Sol 6.2 施工与验收

| 阶段 | 交付与独立验收 |
| --- | --- |
| Phase 1 · Schema 与生产 | 迁移、sync 子命令、双包 schema、发布投影、口语检索标签与代表集校验。空库升级和有历史回合的库升级都通过。样本覆盖续季、原创、同 v 新增扩展集。用错误前作、重复题、空因果链、悬空出处和生产中途退出验证失败不激活，续跑不重复计模型用量（已成功落盘包命中缓存），并发构建只激活一套。|
| Phase 2 · Go 陪聊 | 接入固定执行器、context_kind、历史、公开补查、段落协议和媒体定位；移除旧调度与专属审稿代码。更新 service/exploration 的 orchestrator_test、knowledge_test、companion_voice_test、media_test，以及 reader 的 exploration_orchestrator_test、golden、runtime、stream、lifecycle、sessions、web 测试。注入假模型断言本地回答恰好一次 Stream、零联网，断词跨帧、无标记、未知 ID、缺图都能保留正文；覆盖首章默认陷阱、续季昵称、跨集关联、未发布资产隔离、撤版、取消和接管。保留幂等额度、历史快照、事件回放和跨实例恢复断言。独立跑 storysession、original-scene.test.mjs 与故事线浏览器契约。|
| Phase 3 · 两端闭环 | 用动态章节题替掉硬编码，更新 work-chat.test.mjs、exploration.test.mjs、exploration-stream.test.mjs 和浏览器流程。验证从作品/集/场景发起、切集不串题、同一题只提交一次、无包可输入、单行提示随首字收起、旧 gap 回看、断线恢复和登录续接。旧 iOS 模型解码含新键响应，新模型解码缺键响应；检查卡片导航和轮询终态。跑 node docs/copy-check.mjs。|
| Phase 4 · 本地全量实跑 | 仅在本地 PostgreSQL 执行迁移及 plan/build/verify，并用指向同一本地库的 API 做 live 评测。若本地尚未导入《药屋少女的呢喃》第三季样本，在本地开发/测试库准备可重复导入的《药屋》第 1 集样本，记录实际季别、来源、导入步骤与发布版本；样本结果单列。对本地全部已发布作品列出逐作集数、有效包数、合格话题数、缺项和指纹。交付故障题实答、SSE 首字及收尾时间、配图、故事线兼容结果、旧 PI 新提交数和 npm run check 日志。本阶段禁止连接、迁移或修改生产库。交付第 1 节的线上执行说明和回退批次选择方法，留待发布负责人另行确认后执行。 |

**评测改造。** [cases.json](../evals/companion/cases.json) 必含《药屋》第 1 集原故障题及“她这下怎么突然改主意了”“谁最反差”“那个眼神绝了”等口语变体；另测第三季前史、作品安利、情绪回应、假想分歧、核心谜底首次留钩与明确追问直答、制作资料已覆盖时零联网、缺失的配音或定档资料触发一次补查、work-only 补查、普通冷门剧情未命中仍走本地、原创无声优资料。逐题保存经来源核对的关键事件、关联动作、可接受解读、对应包版本和可展示媒体定位。将 eval fixtures.py 的范围与计数、replay_fixtures.json、stream.py、rules.py、judge.py、run.py 和 test_companion_eval.py 一起切到新 rubric。移除未来词命中即失败、强制 spoiler_blocked、逐句引证率和 anti-slop 序列；保留真实资产归属、引用目标存在、卡片可打开、协议与终态一致的硬断言。

**验收计算。** 事实硬门槛为零虚构关键事件、原话、声优和错误版本。离线 judge 对照要点给出所据段落，按 1–5 分评细节还原、接情绪与自然同好口吻、追问承接。5 分需具体到动作和问题的联系，堆语气词不给加分。有料率分母是有本地材料可答的所有题，分子是直接回答并讲出至少一个相关具体细节的题，目标 ≥90%；三项均分各 ≥4，故障原题必须串清起因、转折与结果。非事实性合理演绎与明确假想不扣事实分。用 replay 固定检查协议与字段，用 live 全集加 judge 验质；同一模型配置下重复本地命中集，记录提交至首字及 done 的 p50/p95、样本量、超时与失败数。目标每次库内命中 <2 秒，报告所有超标样本，p95 ≥2 秒直接判失败；完整回答中位数 ≤8 秒并报告长尾。缺正文/失败不可从分母消失。通过 Gate 1 后才执行上述变更与实跑；本稿没有线上质量或时延测量值。

```sh
python3 docs/check.py
node docs/copy-check.mjs
npm run check
python3 evals/companion/run.py --mode replay --all --judge --gate
# LOCAL_EVAL_API_BASE 指向已核实连接本地测试库的读者 API
python3 evals/companion/run.py --mode live --api-base "${LOCAL_EVAL_API_BASE:?}" --all --judge --check-latency --gate
```

