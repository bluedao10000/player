# 第一季四停点审核包

审核人从获准资料核对《药屋少女的呢喃》第一季的四个开发停点，为两个入口分别整理证据快照，再把小场景保存为 UTF-8 JSON。运行产物统一标为**模拟对照**。只收经审核的短摘或复述、必要身份和定位信息，完整原文、账号凭证和盲题另行保管。

## 文件结构

顶层如下。`work_slug` 取 Player 发布路由中的作品 slug，`version` 取发布版本 ID，`revision` 取发布修订。版本和修订是正整数。`provenance` 写获准资料的出处或审校工单编号，`reviewer` 写可追溯的审核人标识，`reviewed_at` 用 RFC 3339。下面是字段示例，实际文件须填满 `bindings`、`cuts` 两个对象，每个对象恰含四个停点。

```json
{
  "schema_version": 1,
  "kind": "reviewed-local-control",
  "work_slug": "approved-work-slug",
  "version": 12,
  "revision": 34,
  "season": 1,
  "provenance": "授权资料及审校工单编号",
  "reviewer": "可追溯审核人标识",
  "reviewed_at": "2026-12-17T12:00:00Z",
  "bindings": {},
  "cuts": {}
}
```

| 两个对象都使用的键 | `episode` | 审校停在 |
| --- | ---: | --- |
| `S1-01` | 1 | 听到宫中传言与争执 |
| `S1-06` | 6 | 刚留意到里树妃神色异常 |
| `S1-07a` | 7 | 查器皿，已留意到欺负一事 |
| `S1-07b` | 7 | 小兰已讲过簪子用途，猫猫刚动了回家念头 |

每条 `bindings` 记录使用以下字段。`stop_ms` 由审校按该版本的正片时间轴记录，为从片头算起的正整数毫秒。第 7 集两处共用章节 slug，各用不同的场景 slug 和实核时点，前后以审校定位为准。其他两集各用本集章节 slug。四处角色 slug 和显示名一致，取该版本中猫猫的实际值。

```json
{
  "work_slug": "approved-work-slug",
  "version": 12,
  "revision": 34,
  "episode": 6,
  "chapter": "approved-episode-slug",
  "scene": "approved-scene-slug",
  "stop_ms": 415200,
  "source": "/work/approved-work-slug/chapter/approved-episode-slug#passage-approved-scene-slug",
  "character": "maomao",
  "character_name": "猫猫",
  "reader_identity": "经审批的当下在场者身份",
  "role_knowledge": [{"kind": "witnessed", "text": "审校后的亲历短摘"}],
  "cards": {
    "approved-card-id": {"kind": "fact", "knowledge": "witnessed"}
  }
}
```

`cuts` 中每个对象沿用 [cuts.json](cuts.json) 的结构和驼峰字段。所有字段按样例的大小写拼写。审核时逐项核对以下内容。

- `scene.id`、`scene.character`、`scene.characterName`、`scene.readerIdentity` 和 `scene.knowledge` 分别与绑定的 `scene`、`character`、`character_name`、`reader_identity` 和 `role_knowledge` 完全一致。角色知情方式只可用 `witnessed`、`heard`、`inferred`。
- 每个停点只用自己的 `source`。`cut.source`、场景证据 `url`、声纹样句 `source`、卡片及关系的 `source` 都填同一个链接。链接格式是 `/work/<work_slug>/chapter/<chapter>#passage-<scene>`。证据逐条写相同的 `chapter` 和 `scene`，声纹样句逐条写相同的 `chapter`。程序仅读本地包中的材料和定位字符串。
- `facts` 至少有一条。`scene` 有完整场景设定、证据和经核准的角色知识，省略 `predictions`、`unlockTurns` 和 `moodPortraits`。核对基础事实、场景开场、习惯、顾虑、来源标题、短摘、关键词、别名和声纹都能追溯到审核材料。固定评测快照只用于复现实验，具体材料见 [MATERIALS.md](MATERIALS.md)。
- `cards` 至少有一张。绑定的 `cards` 对象以每张卡片的 ID 为键，完整登记对应卡片的 `kind` 和 `knowledge`。`kind` 为 `fact`、`reading` 或 `meme`。仅供伴读的卡片用 `knowledge: ""`，角色可用的卡片只能是带知情方式的 `fact`。四处卡片 ID 各自唯一。`links` 的两端都须为本停点的已审核卡片 ID。
- 每处需独立编校并与发布定位核对。沿用合成快照的身份、ID 或内容换名会被拒绝。运行器校验标识、来源、一致性和完整性，短摘的剧情语义、事实和时点由审核人核准。

## 冻结并抓取

审核人对已完成的文件算一次 `sha256sum`，将所得的 64 位小写十六进制摘要放在独立的审核记录中。执行者从审核记录读取摘要。包含空格、换行和审校元数据的整份文件都受摘要保护，改动后要重新审批并更新记录。文件上限为 1 MiB。

以下从 `player` 仓库根目录运行。先将 `approved_sha256` 设为该审核记录中的值，将 `run_dir` 设为私有输出目录。

```sh
(cd folio-player/apps/api && FOLIO_DIALOGUE_SIMULATE=1 \
  FOLIO_DIALOGUE_OUTPUT="$run_dir/reviewed.jsonl" \
  FOLIO_DIALOGUE_BUNDLE=/absolute/path/to/reviewed.json \
  FOLIO_DIALOGUE_BUNDLE_SHA256="$approved_sha256" \
  go test -count=1 ./internal/dialogueeval -run '^TestDialogueCapture$')
```

两个绑定变量都未设置时使用原合成快照。启用审核包时两项都必须有效，任一缺失或校验失败即停止。审核包抓取的每行 `bundle_sha256` 与 `cuts_sha256` 均为整文件摘要。可将 `FOLIO_DIALOGUE_SIMULATE=1` 换为经授权的 `FOLIO_DIALOGUE_ADAPTER`，接受的适配器见 [README.md](README.md)。

## 隔离 PostgreSQL 回放

默认审核包回放在内存中重建小场景。需要验证 Player SQL 读取链路时，在同一命令中另设 `FOLIO_DIALOGUE_SOURCE_DATABASE_URL`，指向使用只读账号的授权发布快照，并设 `KNOWLEDGE_TEST_DATABASE_URL` 指向另一套可建临时 schema 的隔离测试库。两库必须使用不同的数据库名，即使位于不同主机。写入前先在只读连接中核对数据库名，再校验快照中的版本、修订、章节、场景、角色和回链位置。测试库仅用审核材料重建场景。任何连接、身份或资料校验失败都会停止。私有 JSONL 以 `replay: "isolated-sql"` 标记该模式，依然按模拟对照使用。
