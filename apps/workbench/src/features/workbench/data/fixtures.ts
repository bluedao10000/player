/**
 * fixtures —— 本地数据层（后端接入前的唯一数据源）。
 * 所有时间为固定的北京时间（Asia/Shanghai），保证视觉基线确定性。
 * 后端接入时：删除本文件，api.ts 改为真实 fetch，组件零改动。
 */
import type {
  AgentRunEvent,
  AgentRunSummary,
  Briefing,
  DecisionItem,
  EvidenceItem,
  KnowledgePlan,
  WorkGap,
  WorkKnowledgeSummary,
  WorkRecommendation,
} from "../types";

export const BASE_NOW = "2026-11-25T09:30:00+08:00";

// —— 作品库（24 部，分页演示） ——
export const WORKS: WorkKnowledgeSummary[] = [
  { work_id: "w-frieren", title: "葬送的芙莉莲", original_title: "葬送のフリーレン", work_type: "TV 动画", release_year: 2023, publication_status: "published", verified_entity_count: 186, character_count: 42, chapter_count: 28, event_count: 310, relation_count: 205, coverage: 0.92, coverage_status: "established", gap_count: 6, quality_issue_count: 2, maturity_level: "reference", updated_at: "2026-11-24T22:14:00+08:00" },
  { work_id: "w-kusuriya", title: "药屋少女的呢喃", original_title: "薬屋のひとりごと", work_type: "TV 动画", release_year: 2023, publication_status: "published", verified_entity_count: 154, character_count: 38, chapter_count: 24, event_count: 268, relation_count: 171, coverage: 0.85, coverage_status: "established", gap_count: 9, quality_issue_count: 3, maturity_level: "established", updated_at: "2026-11-24T18:02:00+08:00" },
  { work_id: "w-frieren-s2", title: "葬送的芙莉莲 第二季", original_title: "葬送のフリーレン 第2期", work_type: "TV 动画", release_year: 2026, publication_status: "draft", verified_entity_count: 21, character_count: 12, chapter_count: 4, event_count: 26, relation_count: 15, coverage: 0.31, coverage_status: "behind", gap_count: 34, quality_issue_count: 5, maturity_level: "seed", updated_at: "2026-11-25T08:41:00+08:00" },
  { work_id: "w-apothecary-s3", title: "药屋少女的呢喃 第三季", work_type: "TV 动画", release_year: 2026, publication_status: "draft", verified_entity_count: 8, character_count: 6, chapter_count: 2, event_count: 9, relation_count: 4, coverage: 0.12, coverage_status: "behind", gap_count: 41, quality_issue_count: 2, maturity_level: "seed", updated_at: "2026-11-25T07:56:00+08:00" },
  { work_id: "w-oshinoko", title: "我推的孩子", original_title: "推しの子", work_type: "TV 动画", release_year: 2023, publication_status: "published", verified_entity_count: 143, character_count: 31, chapter_count: 21, event_count: 224, relation_count: 158, coverage: 0.78, coverage_status: "established", gap_count: 15, quality_issue_count: 8, maturity_level: "established", updated_at: "2026-11-23T21:33:00+08:00" },
  { work_id: "w-sousou", title: "擅长捉弄的高木同学", work_type: "TV 动画", release_year: 2018, publication_status: "published", verified_entity_count: 88, character_count: 18, chapter_count: 30, event_count: 156, relation_count: 62, coverage: 0.71, coverage_status: "established", gap_count: 12, quality_issue_count: 1, maturity_level: "established", updated_at: "2026-11-22T15:20:00+08:00" },
  { work_id: "w-dungeon", title: "迷宫饭", original_title: "ダンジョン飯", work_type: "TV 动画", release_year: 2024, publication_status: "published", verified_entity_count: 132, character_count: 29, chapter_count: 24, event_count: 198, relation_count: 121, coverage: 0.74, coverage_status: "established", gap_count: 14, quality_issue_count: 4, maturity_level: "established", updated_at: "2026-11-24T11:47:00+08:00" },
  { work_id: "w-jjk", title: "咒术回战", original_title: "呪術廻戦", work_type: "TV 动画", release_year: 2020, publication_status: "published", verified_entity_count: 210, character_count: 55, chapter_count: 47, event_count: 402, relation_count: 318, coverage: 0.88, coverage_status: "established", gap_count: 11, quality_issue_count: 12, maturity_level: "established", updated_at: "2026-11-24T20:05:00+08:00" },
  { work_id: "w-spy", title: "间谍过家家", original_title: "SPY×FAMILY", work_type: "TV 动画", release_year: 2022, publication_status: "published", verified_entity_count: 118, character_count: 24, chapter_count: 37, event_count: 187, relation_count: 96, coverage: 0.69, coverage_status: "growing", gap_count: 18, quality_issue_count: 3, maturity_level: "growing", updated_at: "2026-11-21T19:28:00+08:00" },
  { work_id: "w-bocchi", title: "孤独摇滚！", original_title: "ぼっち・ざ・ろっく！", work_type: "TV 动画", release_year: 2022, publication_status: "published", verified_entity_count: 96, character_count: 15, chapter_count: 12, event_count: 134, relation_count: 71, coverage: 0.81, coverage_status: "established", gap_count: 7, quality_issue_count: 2, maturity_level: "established", updated_at: "2026-11-20T23:11:00+08:00" },
  { work_id: "w-chainsaw", title: "电锯人", original_title: "チェンソーマン", work_type: "TV 动画", release_year: 2022, publication_status: "published", verified_entity_count: 124, character_count: 33, chapter_count: 12, event_count: 176, relation_count: 143, coverage: 0.66, coverage_status: "growing", gap_count: 21, quality_issue_count: 9, maturity_level: "growing", updated_at: "2026-11-23T09:14:00+08:00" },
  { work_id: "w-violet", title: "紫罗兰永恒花园", original_title: "ヴァイオレット・エヴァーガーデン", work_type: "TV 动画", release_year: 2018, publication_status: "published", verified_entity_count: 102, character_count: 21, chapter_count: 13, event_count: 128, relation_count: 84, coverage: 0.9, coverage_status: "established", gap_count: 4, quality_issue_count: 1, maturity_level: "reference", updated_at: "2026-11-19T16:52:00+08:00" },
  { work_id: "w-86", title: "86 -不存在的战区-", original_title: "86―エイティシックス―", work_type: "TV 动画", release_year: 2021, publication_status: "published", verified_entity_count: 91, character_count: 26, chapter_count: 23, event_count: 145, relation_count: 98, coverage: 0.58, coverage_status: "growing", gap_count: 24, quality_issue_count: 6, maturity_level: "growing", updated_at: "2026-11-18T14:37:00+08:00" },
  { work_id: "w-mushoku", title: "无职转生", original_title: "無職転生", work_type: "TV 动画", release_year: 2021, publication_status: "published", verified_entity_count: 158, character_count: 41, chapter_count: 47, event_count: 289, relation_count: 187, coverage: 0.72, coverage_status: "established", gap_count: 19, quality_issue_count: 7, maturity_level: "established", updated_at: "2026-11-22T10:26:00+08:00" },
  { work_id: "w-kimetsu", title: "鬼灭之刃", original_title: "鬼滅の刃", work_type: "TV 动画", release_year: 2019, publication_status: "published", verified_entity_count: 176, character_count: 38, chapter_count: 44, event_count: 268, relation_count: 196, coverage: 0.87, coverage_status: "established", gap_count: 8, quality_issue_count: 3, maturity_level: "established", updated_at: "2026-11-24T09:18:00+08:00" },
  { work_id: "w-witch-mercury", title: "机动战士高达 水星的魔女", work_type: "TV 动画", release_year: 2022, publication_status: "published", verified_entity_count: 84, character_count: 27, chapter_count: 24, event_count: 118, relation_count: 92, coverage: 0.49, coverage_status: "behind", gap_count: 29, quality_issue_count: 11, maturity_level: "growing", updated_at: "2026-11-17T21:44:00+08:00" },
  { work_id: "w-lycoris", title: "莉可丽丝", original_title: "リコリス・リコイル", work_type: "TV 动画", release_year: 2022, publication_status: "published", verified_entity_count: 72, character_count: 16, chapter_count: 13, event_count: 96, relation_count: 58, coverage: 0.63, coverage_status: "growing", gap_count: 16, quality_issue_count: 4, maturity_level: "growing", updated_at: "2026-11-16T18:29:00+08:00" },
  { work_id: "w-slow-loop", title: "Slow Loop", work_type: "TV 动画", release_year: 2022, publication_status: "archived", verified_entity_count: 34, character_count: 9, chapter_count: 12, event_count: 41, relation_count: 18, coverage: 0.44, coverage_status: "behind", gap_count: 22, quality_issue_count: 1, maturity_level: "seed", updated_at: "2026-11-10T12:03:00+08:00" },
  { work_id: "w-ao-haru", title: "青春猪头少年不会梦到兔女郎学姐", work_type: "剧场版", release_year: 2019, publication_status: "published", verified_entity_count: 67, character_count: 14, chapter_count: 3, event_count: 82, relation_count: 49, coverage: 0.61, coverage_status: "growing", gap_count: 13, quality_issue_count: 2, maturity_level: "growing", updated_at: "2026-11-15T20:51:00+08:00" },
  { work_id: "w-suzume", title: "铃芽之旅", original_title: "すずめの戸締まり", work_type: "剧场版", release_year: 2022, publication_status: "published", verified_entity_count: 58, character_count: 11, chapter_count: 1, event_count: 64, relation_count: 37, coverage: 0.77, coverage_status: "established", gap_count: 6, quality_issue_count: 1, maturity_level: "established", updated_at: "2026-11-14T17:36:00+08:00" },
  { work_id: "w-kny-mugen", title: "鬼灭之刃 无限城篇", work_type: "剧场版", release_year: 2025, publication_status: "draft", verified_entity_count: 19, character_count: 14, chapter_count: 1, event_count: 22, relation_count: 13, coverage: 0.28, coverage_status: "behind", gap_count: 26, quality_issue_count: 3, maturity_level: "seed", updated_at: "2026-11-25T06:12:00+08:00" },
  { work_id: "w-lookback", title: "蓦然回首", original_title: "ルックバック", work_type: "剧场版", release_year: 2024, publication_status: "published", verified_entity_count: 23, character_count: 4, chapter_count: 1, event_count: 18, relation_count: 9, coverage: 0.82, coverage_status: "established", gap_count: 3, quality_issue_count: 0, maturity_level: "established", updated_at: "2026-11-13T11:22:00+08:00" },
  { work_id: "w-umamusume", title: "赛马娘 Pretty Derby", original_title: "ウマ娘 プリティーダービー", work_type: "TV 动画", release_year: 2018, publication_status: "published", verified_entity_count: 112, character_count: 48, chapter_count: 25, event_count: 156, relation_count: 134, coverage: 0.64, coverage_status: "growing", gap_count: 20, quality_issue_count: 5, maturity_level: "growing", updated_at: "2026-11-21T08:47:00+08:00" },
  { work_id: "w-dandadan", title: "胆大党", original_title: "ダンダダン", work_type: "TV 动画", release_year: 2024, publication_status: "published", verified_entity_count: 76, character_count: 19, chapter_count: 24, event_count: 121, relation_count: 83, coverage: 0.57, coverage_status: "growing", gap_count: 23, quality_issue_count: 6, maturity_level: "growing", updated_at: "2026-11-24T16:58:00+08:00" },
];

// —— 决策收件箱 ——
export const DECISIONS: DecisionItem[] = [
  {
    id: "d-1042",
    title: "合并「芙莉莲」重复角色实体（3 → 1）",
    description: "第二季采集引入了 3 个疑似重复的角色实体，建议按 Identity Registry 合并为规范实体，并迁移全部关联引用。",
    status: "pending",
    risk_level: "L3",
    action_type: "entity.merge",
    proposal: { canonical: "char:frieren", merge: ["char:frieren-s2-a", "char:frieren-dup-02"], migrate_refs: 214 },
    expected_revision: 7,
    confidence: 0.91,
    affected_works: 2,
    affected_entities: 3,
    affected_records: 214,
    evidence_count: 6,
    rollback_available: true,
    rollback_summary: "合并快照保留 30 天，可按 Registry 工作副本回滚。",
    created_at: "2026-11-24T21:36:00+08:00",
    expires_at: "2026-11-27T21:36:00+08:00",
    assessment: "三个实体在名称、罗马音、声优、出场作品四个维度完全一致；差异仅出现在第二季新增字段（登场集数）。合并后引用完整性提升，未发现 Cannot-Link 约束冲突。置信度 0.91，但影响 214 条引用记录，按策略需人工确认。",
    diff: [
      { field: "entity.canonical_name", kind: "mod", before: "芙莉莲（3 个实体）", after: "芙莉莲（1 个规范实体）" },
      { field: "entity.aliases", kind: "add", after: "+ フリーレン / Frieren（合并自 dup-02）" },
      { field: "refs.appearances", kind: "mod", before: "分散在 3 实体", after: "214 条全部迁移至 char:frieren" },
      { field: "entity.season2.debut_episode", kind: "add", after: "EP01（保留自 s2-a）" },
    ],
    work_id: "w-frieren-s2",
  },
  {
    id: "d-1041",
    title: "发布「药屋少女的呢喃」知识版本 v14",
    description: "将当前 Registry 工作副本（+47 实体 / +89 关系）原子发布为 v14，替换线上 v13。",
    status: "pending",
    risk_level: "L2",
    action_type: "knowledge.publish",
    proposal: { version: "v14", base: "v13", entities_added: 47, relations_added: 89 },
    expected_revision: 3,
    confidence: 0.97,
    affected_works: 1,
    affected_entities: 47,
    affected_records: 136,
    evidence_count: 4,
    rollback_available: true,
    rollback_summary: "v13 保留为只读快照，支持秒级回切。",
    created_at: "2026-11-24T18:20:00+08:00",
    expires_at: "2026-11-28T18:20:00+08:00",
    assessment: "工作副本通过全部 Cannot-Link 约束与引用完整性校验；新增内容证据覆盖率 96%。变更集与 v13 无字段冲突，发布风险低。",
    diff: [
      { field: "version.published", kind: "mod", before: "v13", after: "v14" },
      { field: "entities", kind: "add", after: "+47（猫猫相关配角群）" },
      { field: "relations", kind: "add", after: "+89（宫廷关系补全）" },
      { field: "quality.open_issues", kind: "del", before: "5", after: "3" },
    ],
    work_id: "w-kusuriya",
  },
  {
    id: "d-1039",
    title: "按新口径重算 12 部作品的章节覆盖率",
    description: "章节口径从「播出集数」改为「原作章节映射」，影响 12 部作品的 coverage 指标（含 3 部已发布作品）。",
    status: "pending",
    risk_level: "L2",
    action_type: "metric.recompute",
    proposal: { scope: 12, from: "aired_episodes", to: "source_chapters" },
    expected_revision: 2,
    confidence: 0.88,
    affected_works: 12,
    affected_records: 12,
    evidence_count: 3,
    rollback_available: true,
    rollback_summary: "口径变更记录可逆，旧口径指标保留 90 天。",
    created_at: "2026-11-23T15:44:00+08:00",
    assessment: "新口径与知识生产计划的对齐度更高；3 部已发布作品 coverage 预计下降 4-9pt（分母变大），属预期内的口径修正而非质量回退。",
    diff: [
      { field: "coverage.denominator", kind: "mod", before: "播出集数", after: "原作章节映射" },
      { field: "works[jjk].coverage", kind: "mod", before: "0.94", after: "0.88" },
      { field: "works[kimetsu].coverage", kind: "mod", before: "0.93", after: "0.87" },
    ],
  },
  {
    id: "d-1036",
    title: "清理 86 条孤儿引用（无目标实体的关系边）",
    description: "历史迁移残留的关系边指向已删除实体，建议标记为 archived 而非物理删除。",
    status: "snoozed",
    risk_level: "L1",
    action_type: "refs.cleanup",
    proposal: { count: 86, mode: "archive" },
    expected_revision: 1,
    confidence: 0.99,
    affected_works: 9,
    affected_records: 86,
    evidence_count: 2,
    rollback_available: true,
    created_at: "2026-11-21T10:12:00+08:00",
    resolution_note: "等待本周发布窗口一起处理",
  },
  {
    id: "d-1033",
    title: "「咒术回战」角色关系批量修正（12 条）",
    description: "死灭回游篇关系标注错误批量修正，证据来自公式书与原作章节对照。",
    status: "approved",
    risk_level: "L2",
    action_type: "relation.batch_fix",
    proposal: { fixes: 12 },
    confidence: 0.93,
    affected_works: 1,
    affected_entities: 9,
    affected_records: 12,
    evidence_count: 8,
    rollback_available: true,
    created_at: "2026-11-20T14:08:00+08:00",
    resolution_note: "已批准，执行回执 r-2617",
    run_id: "r-2617",
  },
  {
    id: "d-1030",
    title: "「水星的魔女」时间线异常修复",
    description: "EP12 与 EP13 之间存在事件时序矛盾（学园祭日期），AI 建议按官方设定集修正。",
    status: "rejected",
    risk_level: "L1",
    action_type: "timeline.fix",
    proposal: { events: 2 },
    confidence: 0.72,
    affected_works: 1,
    affected_entities: 2,
    affected_records: 4,
    evidence_count: 3,
    rollback_available: true,
    created_at: "2026-11-18T19:25:00+08:00",
    resolution_note: "证据不足：设定集页码无法核验，已退回 AI 补充来源",
  },
  {
    id: "d-1027",
    title: "批量补全 20 部作品的角色声优字段",
    status: "expired",
    risk_level: "L1",
    action_type: "entity.backfill",
    proposal: { works: 20, field: "character.cv" },
    confidence: 0.95,
    affected_works: 20,
    affected_records: 312,
    evidence_count: 1,
    rollback_available: true,
    created_at: "2026-11-10T09:00:00+08:00",
    expires_at: "2026-11-17T09:00:00+08:00",
  },
];

// —— 执行记录 ——
export const RUNS: AgentRunSummary[] = [
  { run_id: "r-2641", task_name: "第二季作品目录初始化", task_type: "knowledge.bootstrap", status: "completed", started_at: "2026-11-25T08:32:00+08:00", finished_at: "2026-11-25T08:41:00+08:00", duration_ms: 540000, input_tokens: 48200, output_tokens: 12900, cost: 0.86, currency: "USD", tool_count: 7, related_work_id: "w-frieren-s2", result_summary: "建立 21 个验证实体、4 章映射；识别 34 个知识缺口" },
  { run_id: "r-2638", task_name: "Bangumi 同步（增量）", task_type: "sync.incremental", status: "failed", started_at: "2026-11-25T06:00:00+08:00", finished_at: "2026-11-25T06:04:00+08:00", duration_ms: 240000, input_tokens: 3100, output_tokens: 800, cost: 0.05, currency: "USD", tool_count: 2, error_summary: "HTTP 429：连续 4 次限流后退避失败" },
  { run_id: "r-2634", task_name: "全库引用完整性校验", task_type: "audit.integrity", status: "completed", started_at: "2026-11-24T23:00:00+08:00", finished_at: "2026-11-24T23:18:00+08:00", duration_ms: 1080000, input_tokens: 96400, output_tokens: 8200, cost: 1.42, currency: "USD", tool_count: 5, result_summary: "校验 39,214 作品目录；发现 86 条孤儿引用（已提案 d-1036）" },
  { run_id: "r-2629", task_name: "「药屋少女」v14 发布预检", task_type: "publish.precheck", status: "completed", started_at: "2026-11-24T18:02:00+08:00", finished_at: "2026-11-24T18:11:00+08:00", duration_ms: 540000, input_tokens: 22100, output_tokens: 5600, cost: 0.38, currency: "USD", tool_count: 4, related_decision_id: "d-1041", related_work_id: "w-kusuriya", result_summary: "预检通过：约束 0 冲突，证据覆盖 96%" },
  { run_id: "r-2624", task_name: "「胆大党」第 1-8 集知识抽取", task_type: "knowledge.extract", status: "completed", started_at: "2026-11-24T15:30:00+08:00", finished_at: "2026-11-24T16:12:00+08:00", duration_ms: 2520000, input_tokens: 187000, output_tokens: 31400, cost: 2.91, currency: "USD", tool_count: 11, related_work_id: "w-dandadan", result_summary: "新增 19 实体 / 41 关系；证据锚定到分镜时间码" },
  { run_id: "r-2619", task_name: "章节口径迁移影响分析", task_type: "analysis.impact", status: "completed", started_at: "2026-11-23T15:20:00+08:00", finished_at: "2026-11-23T15:44:00+08:00", duration_ms: 1440000, input_tokens: 64800, output_tokens: 9800, cost: 0.97, currency: "USD", tool_count: 6, related_decision_id: "d-1039", result_summary: "12 部作品受影响，coverage 预计变动 -9~+2pt" },
  { run_id: "r-2617", task_name: "「咒术回战」关系批量修正执行", task_type: "knowledge.batch_fix", status: "completed", started_at: "2026-11-20T14:20:00+08:00", finished_at: "2026-11-20T14:26:00+08:00", duration_ms: 360000, input_tokens: 12400, output_tokens: 2100, cost: 0.21, currency: "USD", tool_count: 3, related_decision_id: "d-1033", related_work_id: "w-jjk", result_summary: "12 条关系修正完成，revision 校验通过" },
  { run_id: "r-2612", task_name: "「水星的魔女」时间线诊断", task_type: "analysis.diagnose", status: "completed", started_at: "2026-11-18T19:02:00+08:00", finished_at: "2026-11-18T19:24:00+08:00", duration_ms: 1320000, input_tokens: 41200, output_tokens: 11600, cost: 0.68, currency: "USD", tool_count: 5, related_work_id: "w-witch-mercury", related_decision_id: "d-1030", result_summary: "定位 2 处时序矛盾；提案因证据不足被驳回" },
  { run_id: "r-2601", task_name: "声优字段批量补全（20 部）", task_type: "knowledge.backfill", status: "cancelled", started_at: "2026-11-11T10:00:00+08:00", finished_at: "2026-11-11T10:02:00+08:00", duration_ms: 120000, input_tokens: 2400, output_tokens: 300, cost: 0.04, currency: "USD", tool_count: 1, error_summary: "审批过期（d-1027 expired），任务自动取消" },
];

export const RUN_EVENTS: Record<string, AgentRunEvent[]> = {
  "r-2638": [
    { event_id: "e-1", run_id: "r-2638", sequence: 1, type: "thinking", timestamp: "2026-11-25T06:00:04+08:00", summary: "读取同步窗口：自 2026-11-24T06:00 以来的 Bangumi 变更" },
    { event_id: "e-2", run_id: "r-2638", sequence: 2, type: "tool_call", tool_name: "bangumi.fetch_changes", status: "failed", timestamp: "2026-11-25T06:00:11+08:00", summary: "GET /v0/changes → HTTP 429（rate limit）", duration_ms: 6400 },
    { event_id: "e-3", run_id: "r-2638", sequence: 3, type: "tool_call", tool_name: "bangumi.fetch_changes", status: "retrying", timestamp: "2026-11-25T06:01:02+08:00", summary: "退避 30s 后重试 1/4 → HTTP 429", duration_ms: 6100 },
    { event_id: "e-4", run_id: "r-2638", sequence: 4, type: "tool_call", tool_name: "bangumi.fetch_changes", status: "retrying", timestamp: "2026-11-25T06:02:15+08:00", summary: "退避 60s 后重试 2/4 → HTTP 429", duration_ms: 5900 },
    { event_id: "e-5", run_id: "r-2638", sequence: 5, type: "tool_call", tool_name: "bangumi.fetch_changes", status: "retrying", timestamp: "2026-11-25T06:03:20+08:00", summary: "退避 120s 后重试 3/4 → HTTP 429", duration_ms: 6200 },
    { event_id: "e-6", run_id: "r-2638", sequence: 6, type: "error", timestamp: "2026-11-25T06:04:01+08:00", summary: "重试 4/4 仍 429，按策略终止。建议：检查共享出口 IP 的配额占用" },
  ],
  "r-2641": [
    { event_id: "e-1", run_id: "r-2641", sequence: 1, type: "thinking", timestamp: "2026-11-25T08:32:05+08:00", summary: "解析任务：为「葬送的芙莉莲 第二季」建立知识目录骨架" },
    { event_id: "e-2", run_id: "r-2641", sequence: 2, type: "tool_call", tool_name: "works.fetch_metadata", status: "ok", timestamp: "2026-11-25T08:32:20+08:00", summary: "读取作品元数据（Bangumi / 官方站点）", duration_ms: 14800 },
    { event_id: "e-3", run_id: "r-2641", sequence: 3, type: "tool_call", tool_name: "knowledge.init_entities", status: "ok", timestamp: "2026-11-25T08:35:41+08:00", summary: "初始化 21 个验证实体（角色 12 / 组织 5 / 地点 4）", duration_ms: 201000 },
    { event_id: "e-4", run_id: "r-2641", sequence: 4, type: "tool_call", tool_name: "chapters.map_source", status: "ok", timestamp: "2026-11-25T08:38:12+08:00", summary: "建立原作章节映射 4 章", duration_ms: 151000 },
    { event_id: "e-5", run_id: "r-2641", sequence: 5, type: "tool_call", tool_name: "gaps.detect", status: "ok", timestamp: "2026-11-25T08:40:33+08:00", summary: "识别知识缺口 34 项（角色关系 18 / 事件 9 / 场景 7）", duration_ms: 141000 },
    { event_id: "e-6", run_id: "r-2641", sequence: 6, type: "decision", timestamp: "2026-11-25T08:41:00+08:00", summary: "检出 3 个疑似重复角色实体 → 生成提案 d-1042（L3）", artifact_refs: ["d-1042"] },
  ],
  "r-2624": [
    { event_id: "e-1", run_id: "r-2624", sequence: 1, type: "thinking", timestamp: "2026-11-24T15:30:06+08:00", summary: "目标：抽取「胆大党」EP01-EP08 的角色/事件/关系" },
    { event_id: "e-2", run_id: "r-2624", sequence: 2, type: "tool_call", tool_name: "video.load_episodes", status: "ok", timestamp: "2026-11-24T15:31:40+08:00", summary: "加载 8 集分镜索引（共 11,204 镜头）", duration_ms: 94000 },
    { event_id: "e-3", run_id: "r-2624", sequence: 3, type: "tool_call", tool_name: "extract.characters", status: "ok", timestamp: "2026-11-24T15:48:12+08:00", summary: "识别角色 19（新增 6），证据锚定时间码", duration_ms: 992000 },
    { event_id: "e-4", run_id: "r-2624", sequence: 4, type: "tool_call", tool_name: "extract.events", status: "ok", timestamp: "2026-11-24T16:02:45+08:00", summary: "抽取剧情事件 31 条", duration_ms: 873000 },
    { event_id: "e-5", run_id: "r-2624", sequence: 5, type: "tool_call", tool_name: "extract.relations", status: "ok", timestamp: "2026-11-24T16:10:58+08:00", summary: "建立关系 41 条（Cannot-Link 校验通过）", duration_ms: 493000 },
    { event_id: "e-6", run_id: "r-2624", sequence: 6, type: "note", timestamp: "2026-11-24T16:12:00+08:00", summary: "写入 Registry 工作副本；覆盖率 0.51 → 0.57" },
  ],
};

// —— 今日简报 ——
export const BRIEFING: Briefing = {
  generated_at: "2026-11-25T09:12:00+08:00",
  data_until: "2026-11-25T06:00:00+08:00",
  summary_tokens:
    "过去 24 小时系统整体健康。完成 4 项知识生产任务，新增 66 个验证实体与 130 条关系，「葬送的芙莉莲 第二季」目录初始化完成。Bangumi 增量同步连续 429 失败，尚未影响发布链路，但今晚的全量窗口存在风险。3 项决策等待人工确认，其中 1 项为 L3 实体合并，涉及 214 条引用迁移。".split(
      /(?<=，|。|：)/,
    ),
  metrics: [
    { key: "active_works", label: "活跃作品", value: 24, delta: "+2", deltaGood: true, note: "近 30 天有知识变更的目录作品", drillTo: { page: "knowledge" } },
    { key: "published_worlds", label: "已发布知识版本", value: 17, note: "处于 published 状态的作品知识版本" },
    { key: "verified", label: "已验证知识项", value: 2268, delta: "+66", deltaGood: true, note: "通过证据校验的实体+关系总数", drillTo: { page: "knowledge" } },
    { key: "pending_decisions", label: "待决策", value: 3, delta: "1 项 L3", deltaGood: false, note: "命中审批策略、等待人工确认的提案", drillTo: { page: "inbox" } },
    { key: "auto_completed", label: "AI 自动完成", value: 4, note: "过去 24h 内无需人工介入完成的任务", drillTo: { page: "activity" } },
    { key: "coverage", label: "全库知识覆盖率", value: null, note: "分母口径迁移中（d-1039），暂不展示" },
  ],
  risks: [
    { id: "risk-1", level: "high", title: "Bangumi 同步连续限流", detail: "今日 06:00 增量同步 4 次重试全部 429。今晚 23:00 全量窗口若仍受限，将延迟 6 部新番的目录更新。" },
    { id: "risk-2", level: "mid", title: "L3 实体合并待确认", detail: "「芙莉莲」3 → 1 合并涉及 214 条引用迁移，48 小时后过期。", decision_id: "d-1042" },
    { id: "risk-3", level: "low", title: "章节口径迁移影响 12 部作品指标", detail: "coverage 口径切换期间，趋势图会出现口径断层，已在图例标注。", decision_id: "d-1039" },
  ],
  actions: [
    { id: "act-1", title: "诊断 Bangumi 限流根因", rationale: "连续 429 指向共享出口配额，而非 Bangumi 侧封禁；先诊断再调整。", intent: "诊断 Bangumi 同步连续 429 的原因，先不要改配置" },
    { id: "act-2", title: "确认「芙莉莲」实体合并", rationale: "置信度 0.91 且证据充分，但影响面 214 条引用，需要人工最终确认。", decision_id: "d-1042", intent: "解释 d-1042 的合并依据和影响范围" },
    { id: "act-3", title: "为第二季新番制定补全计划", rationale: "「芙莉莲 S2」覆盖率 31%，本周播出 EP05，建议在播出前完成前 4 集补全。", intent: "为葬送的芙莉莲第二季制定本周知识补全计划，预算控制在 8 美元内" },
  ],
};

// —— 作品详情（Gaps / Recommendations / Coverage） ——
export const WORK_GAPS: Record<string, WorkGap[]> = {
  "w-frieren-s2": [
    { id: "g-1", kind: "incomplete_relation", label: "角色关系 18 项未建立", detail: "新登场角色「ゼーリエの弟子」与现有魔法协会体系的关系缺失", severity: "high" },
    { id: "g-2", kind: "missing_entity", label: "剧情事件 9 项缺失", detail: "EP02-EP04 的考试篇关键事件未抽取", severity: "high" },
    { id: "g-3", kind: "missing_entity", label: "场景 7 处未收录", detail: "一级魔法使考试会场及周边地理", severity: "mid" },
    { id: "g-4", kind: "missing_image", label: "4 名新角色无设定图", detail: "官方 X 账号已发布，待采集", severity: "mid" },
    { id: "g-5", kind: "weak_evidence", label: "2 条角色译名证据不足", detail: "仅有社区译名，无官方来源", severity: "low" },
    { id: "g-6", kind: "episode_range", label: "分集覆盖 · 6–8", detail: "共 3 集缺少公开分集内容。", detail_human: "第 6–8 集暂无已验证的分集内容。", count: 3, severity: "high" },
  ],
  "w-kusuriya": [
    { id: "g-1", kind: "incomplete_relation", label: "宫廷关系 6 项待验证", detail: "壬氏与皇族关系的多来源冲突未裁决", severity: "high" },
    { id: "g-2", kind: "source_conflict", label: "2 处来源冲突", detail: "小说与动画对「子翠」身份描述不一致", severity: "mid" },
    { id: "g-3", kind: "timeline_anomaly", label: "1 处时间线异常", detail: "EP36 与 EP37 之间节日日期矛盾", severity: "low" },
  ],
  default: [
    { id: "g-1", kind: "missing_entity", label: "次要角色未收录", detail: "出场不足 2 集的配角群未建立实体", severity: "low" },
    { id: "g-2", kind: "weak_evidence", label: "部分事件缺少来源锚点", detail: "早期批次事件未回链到具体章节", severity: "mid" },
    { id: "g-3", kind: "missing_image", label: "封面图分辨率不足", detail: "历史采集的 300px 版本，建议替换", severity: "low" },
  ],
};

export const WORK_RECS: Record<string, WorkRecommendation[]> = {
  "w-frieren-s2": [
    { id: "rec-1", action: "抽取 EP02-EP04 剧情事件", rationale: "考试篇是第二季主线，9 项缺失事件全部集中于此；官方分镜表已发布，证据充分。", estimated_cost: 2.4, currency: "USD" },
    { id: "rec-2", action: "建立新角色与魔法协会的关系", rationale: "18 项关系缺口中 12 项可在事件抽取后自动推导，剩余 6 项需要公式书来源。", estimated_cost: 1.1, currency: "USD" },
    { id: "rec-3", action: "采集官方角色设定图", rationale: "官方 X 账号 11-20 发布 4 张设定图，采集成本低，可直接关闭 missing_image 缺口。", estimated_cost: 0.2, currency: "USD" },
  ],
  default: [
    { id: "rec-1", action: "补齐次要角色实体", rationale: "按出场频次排序，优先建立出场 ≥2 集的配角。", estimated_cost: 0.8, currency: "USD" },
    { id: "rec-2", action: "回链历史事件证据", rationale: "早期批次事件可批量锚定到章节，提升证据覆盖率。", estimated_cost: 0.5, currency: "USD" },
  ],
};

// —— 证据 ——
export const EVIDENCE: EvidenceItem[] = [
  { id: "ev-1", kind: "query", title: "works_coverage 聚合查询", detail: "SELECT work_id, verified/(expected) FROM knowledge_coverage WHERE …（24 行，2.1s）", timestamp: "2026-11-25T09:11:32+08:00" },
  { id: "ev-2", kind: "api", title: "bangumi.fetch_changes 调用回执", detail: "GET /v0/changes?since=… → HTTP 429 ×4（r-2638）", ref: "r-2638", timestamp: "2026-11-25T06:04:01+08:00" },
  { id: "ev-3", kind: "receipt", title: "r-2634 完整性校验报告", detail: "39,214 作品目录校验通过；86 条孤儿引用 → d-1036", ref: "r-2634", timestamp: "2026-11-24T23:18:00+08:00" },
  { id: "ev-4", kind: "source", title: "《葬送的芙莉莲》官方设定集 vol.2", detail: "p.44-47：一级魔法使考试篇角色设定（实体合并证据 3/6）", ref: "d-1042" },
  { id: "ev-5", kind: "file", title: "registry-diff-w-kusuriya-v13-v14.json", detail: "v13→v14 工作副本差异（+47 实体 / +89 关系）", ref: "d-1041" },
];

// —— 知识计划（Plan Artifact） ——
export const PLAN: KnowledgePlan = {
  plan_id: "p-2026w48-frieren",
  title: "「葬送的芙莉莲 第二季」本周知识补全计划",
  status: "draft",
  objective: "在 EP05 播出（11-29）前完成 EP01-EP04 的知识补全，覆盖率 31% → 65%+",
  target_work_ids: ["w-frieren-s2"],
  estimated_cost: 7.6,
  currency: "USD",
  milestones: [
    { title: "事件抽取完成（EP02-EP04）", due_at: "2026-11-27T12:00:00+08:00", status: "pending" },
    { title: "角色关系建立完成", due_at: "2026-11-28T18:00:00+08:00", status: "pending" },
    { title: "EP05 播出前预检通过", due_at: "2026-11-29T10:00:00+08:00", status: "pending" },
  ],
  tasks: [
    { task_id: "t-1", title: "抽取 EP02-EP04 剧情事件（9 项缺口）", priority: "high", estimated_cost: 2.4, status: "pending" },
    { task_id: "t-2", title: "建立新角色与魔法协会关系（12 项可推导）", priority: "high", estimated_cost: 1.1, status: "pending", dependencies: ["t-1"] },
    { task_id: "t-3", title: "采集官方设定图 4 张", priority: "mid", estimated_cost: 0.2, status: "pending" },
    { task_id: "t-4", title: "公式书来源核验（6 项关系 + 2 条译名）", priority: "mid", estimated_cost: 1.6, status: "pending", dependencies: ["t-1"] },
    { task_id: "t-5", title: "发布预检与覆盖率复算", priority: "low", estimated_cost: 2.3, status: "pending", dependencies: ["t-2", "t-4"] },
  ],
  expected_revision: 1,
};

// —— 趋势数据（InsightCards / 图表；time 为相对序号，对应 11-19 → 11-25） ——
export const TREND_KNOWLEDGE = [42, 45, 43, 58, 61, 55, 66].map((value, time) => ({ time, value }));

export const TREND_COST = [0.62, 0.58, 0.74, 0.97, 1.21, 0.88, 1.33].map((value, time) => ({ time, value }));
