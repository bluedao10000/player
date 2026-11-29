import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, Tabs, TabsList, TabsTab } from "@/ui";
import { RecordsTable } from "@/components/data/RecordsTable";
import type { TableColumn } from "@/components/data/RecordsTable";
import { useWorkbench } from "../../context/WorkbenchContext";
import { isMockApi } from "../../data/client";
import { fetchWork, fetchWorkGaps, fetchWorks, fetchOverviewStats } from "../../data/api";
import { WORKS } from "../../data/fixtures";
import { PageHead, Pill, fmtTime } from "../../components/bits";
import type { OverviewStats, WorkGap, WorkKnowledgeSummary } from "../../types";

const SEV_TONE = { high: "red", mid: "orange", low: "info" } as const;

const MATURITY_CN: Record<string, string> = {
  seed: "起步",
  growing: "成长",
  established: "成熟",
  reference: "典藏",
};

const SEV_RANK: Record<WorkGap["severity"], number> = { high: 0, mid: 1, low: 2 };

interface GapGroup {
  label: string;
  total: number;
  high: number;
  items: WorkGap[];
}

/** gap detail 人话映射（#18 过渡：后端 detail_human 就绪前的前端模板；原文保留在 tooltip） */
const DETAIL_HUMAN: Array<[RegExp, string]> = [
  [/^尚无当前版本的公开分集内容$/, "该集暂无已验证的分集内容（梗概/出场角色），待来源同步补齐"],
  [/^缺少可追溯来源证据$/, "该字段已有内容，但缺少可追溯的来源证据"],
  [/^缺少独立人物简介$/, "该角色缺少独立的人物简介"],
];

function humanDetail(detail: string): string {
  for (const [re, text] of DETAIL_HUMAN) if (re.test(detail)) return text;
  return detail;
}

/** 同前缀数字后缀缺口（如「分集覆盖 · 115」）≥10 条时折叠为范围摘要行（#16 过渡：客户端聚合） */
const NUM_SUFFIX = /^(.*) · (\d+)$/;
const FOLD_THRESHOLD = 10;

type GapRow = { type: "single"; gap: WorkGap } | { type: "range"; prefix: string; items: WorkGap[]; min: number; max: number };

function foldNumericRows(items: WorkGap[]): GapRow[] {
  const byPrefix = new Map<string, WorkGap[]>();
  const rows: GapRow[] = [];
  for (const g of items) {
    const m = g.label.match(NUM_SUFFIX);
    if (!m) {
      rows.push({ type: "single", gap: g });
      continue;
    }
    const arr = byPrefix.get(m[1]) ?? [];
    arr.push(g);
    byPrefix.set(m[1], arr);
  }
  for (const [prefix, arr] of byPrefix) {
    const sorted = [...arr].sort(
      (a, b) => Number(a.label.match(NUM_SUFFIX)![2]) - Number(b.label.match(NUM_SUFFIX)![2]),
    );
    if (sorted.length >= FOLD_THRESHOLD) {
      rows.push({
        type: "range",
        prefix,
        items: sorted,
        min: Number(sorted[0].label.match(NUM_SUFFIX)![2]),
        max: Number(sorted[sorted.length - 1].label.match(NUM_SUFFIX)![2]),
      });
    } else {
      for (const g of sorted) rows.push({ type: "single", gap: g });
    }
  }
  return rows;
}

/** 缺口按知识类别分组（label 的中文前缀即类别，如「人物介绍 · iruka」→ 人物介绍） */
function groupGaps(gaps: WorkGap[]): GapGroup[] {
  const map = new Map<string, GapGroup>();
  for (const g of gaps) {
    const cat = g.label.split(" · ")[0]?.trim() || "其他";
    const gr = map.get(cat) ?? { label: cat, total: 0, high: 0, items: [] };
    const count = g.count ?? 1;
    gr.total += count;
    if (g.severity === "high") gr.high += count;
    gr.items.push(g);
    map.set(cat, gr);
  }
  for (const gr of map.values()) gr.items.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]);
  return [...map.values()].sort((a, b) => b.high - a.high || b.total - a.total);
}

function WorkDrawer({
  work,
  onClose,
}: {
  work: WorkKnowledgeSummary | null;
  onClose: () => void;
}) {
  const { sendIntent } = useWorkbench();
  const [gaps, setGaps] = useState<WorkGap[]>([]);
  const [gapsLoaded, setGapsLoaded] = useState(false);

  useEffect(() => {
    if (work) {
      setGapsLoaded(false);
      fetchWorkGaps(work.work_id)
        .then((g) => {
          setGaps(g);
          setGapsLoaded(true);
        })
        .catch(() => {
          setGaps([]);
          setGapsLoaded(true);
        });
    }
  }, [work]);

  const groups = useMemo(() => groupGaps(gaps), [gaps]);

  const gapTotal = groups.reduce((total, group) => total + group.total, 0);

  const completeness = work ? (work.completeness ?? work.coverage ?? null) : null;
  const pct = completeness != null ? Math.round(completeness * 100) : null;
  const topGroups = groups.slice(0, 2);
  const summarySentence = work
    ? [
        `已验证 ${work.verified_entity_count ?? 0} 个知识实体、${work.relation_count ?? 0} 条关系`,
        work.chapter_count ? `，收录 ${work.chapter_count} 个章节` : "",
        groups.length
          ? `；${gapTotal} 项缺口主要集中在${topGroups.map((g) => `「${g.label}」`).join("和")}`
          : gapsLoaded
            ? "；暂无未解决缺口"
            : "",
        "。",
      ].join("")
    : "";

  return (
    <Drawer open={work != null} onOpenChange={(o) => !o && onClose()}>
      <DrawerBackdrop className="wb-backdrop" />
      <DrawerContent className="wb-drawer" aria-label="作品详情">
        {work && (
          <>
            <div className="wb-drawer-head">
              <div>
                <div className="wb-drawer-title">{work.title}</div>
                <div className="wb-drawer-sub">
                  {work.original_title ? `${work.original_title} · ` : ""}
                  {work.work_type} · {work.release_year} ·{" "}
                  {work.publication_status === "published" ? "已发布" : work.publication_status === "draft" ? "草稿" : "已归档"}
                </div>
              </div>
              <DrawerClose
                className="wb-icon-btn"
                aria-label="关闭作品详情"
                style={{ marginLeft: "auto" }}
                render={(props) => (
                  <button {...props} type="button">
                    <X aria-hidden />
                  </button>
                )}
              />
            </div>
            <div className="wb-drawer-body">
              {/* 一、知识画像：完整度 + 一句话看懂这部作品 */}
              <div className="wb-card wb-profile-summary">
                <div className="wb-profile-score">
                  <span className="wb-profile-pct" data-na={pct == null || undefined}>
                    {pct != null ? `${pct}%` : "N/A"}
                  </span>
                  <span className="wb-profile-pct-label">知识完整度</span>
                </div>
                <div className="wb-profile-meta">
                  <span title="成熟度=来源数据覆盖深度（后端口径）；完整度=知识检查项通过率。两者口径不同，后端核对中（#17）">
                    <Pill tone="blue">{MATURITY_CN[work.maturity_level ?? ""] ?? work.maturity_level ?? "—"}</Pill>
                  </span>
                  <span className="wb-profile-sentence">{summarySentence}</span>
                </div>
                <div className="wb-profile-bar">
                  <div className="wb-profile-bar-fill" style={{ width: `${pct ?? 0}%` }} />
                </div>
              </div>

              {/* 二、知识资产 */}
              <div className="wb-drawer-section-title">知识资产</div>
              <div className="wb-kv-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
                <div className="wb-kv"><b>验证实体</b><span>{work.verified_entity_count ?? "—"}</span></div>
                <div className="wb-kv"><b>有据关系</b><span>{work.relation_count ?? "—"}</span></div>
                <div className="wb-kv"><b>章节</b><span>{work.chapter_count ?? "—"}</span></div>
                <div className="wb-kv"><b>剧情事件</b><span>{work.event_count ?? "—"}</span></div>
                <div className="wb-kv"><b>质量问题</b><span>{work.quality_issue_count ?? 0}</span></div>
                <div className="wb-kv"><b>更新时间</b><span style={{ fontSize: 12 }}>{fmtTime(work.updated_at, true)}</span></div>
              </div>

              {/* 三、缺口结构：缺在哪类知识，一眼可见 */}
              {groups.length > 0 && (
                <>
                  <div className="wb-drawer-section-title">缺口结构 · {gapTotal} 项</div>
                  <div className="wb-card" style={{ padding: "10px 14px" }}>
                    {groups.slice(0, 6).map((gr) => {
                      const share = Math.round((gr.total / gapTotal) * 100);
                      return (
                        <div key={gr.label} className="wb-coverage-row">
                          <span>{gr.label}</span>
                          <div className="wb-coverage-bar">
                            <div
                              className="wb-coverage-fill"
                              data-warn={gr.high > 0 || undefined}
                              style={{ width: `${share}%` }}
                            />
                          </div>
                          <span className="wb-mono" style={{ textAlign: "right", fontSize: 11.5 }}>
                            {gr.total}
                            {gr.high > 0 ? `（${gr.high} 高危）` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* 四、缺口明细：分组折叠，默认展开最高危的一组 */}
                  <div className="wb-drawer-section-title">缺口明细</div>
                  {groups.map((gr, i) => (
                    <details key={gr.label} className="wb-gap-group" open={i === 0}>
                      <summary>
                        <span className="wb-gap-group-label">{gr.label}</span>
                        <span className="wb-gap-group-count wb-mono">
                          {gr.total} 项{gr.high > 0 ? ` · ${gr.high} 高危` : ""}
                        </span>
                      </summary>
                      <div className="wb-card" style={{ marginTop: 6 }}>
                        {foldNumericRows(gr.items).map((row) =>
                          row.type === "single" ? (
                            <div key={row.gap.id} className="wb-gap-row">
                              <Pill tone={SEV_TONE[row.gap.severity]}>
                                {row.gap.severity === "high" ? "高" : row.gap.severity === "mid" ? "中" : "低"}
                              </Pill>
                              <div>
                                <div style={{ fontWeight: 550 }}>{row.gap.label}</div>
                                <div className="wb-gap-detail" title={row.gap.detail}>
                                  {row.gap.detail_human ?? humanDetail(row.gap.detail)}
                                </div>
                              </div>
                            </div>
                          ) : (
                            <details key={row.prefix} className="wb-gap-range">
                              <summary className="wb-gap-row">
                                <Pill tone={SEV_TONE[row.items[0].severity]}>
                                  {row.items[0].severity === "high" ? "高" : row.items[0].severity === "mid" ? "中" : "低"}
                                </Pill>
                                <div>
                                  <div style={{ fontWeight: 550 }}>
                                    {row.prefix} · 第 {row.min}–{row.max} 集
                                    <span className="wb-gap-range-count">（{row.items.length} 项，点击展开单集）</span>
                                  </div>
                                  <div className="wb-gap-detail" title={row.items[0].detail}>
                                    {humanDetail(row.items[0].detail)}
                                  </div>
                                </div>
                              </summary>
                              {row.items.map((g) => (
                                <div key={g.id} className="wb-gap-row wb-gap-row-nested">
                                  <span className="wb-gap-range-num wb-mono">#{g.label.match(NUM_SUFFIX)![2]}</span>
                                  <div className="wb-gap-detail" title={g.detail}>
                                    {humanDetail(g.detail)}
                                  </div>
                                </div>
                              ))}
                            </details>
                          ),
                        )}
                      </div>
                    </details>
                  ))}

                  {/* 五、建议行动：按类别聚合，而不是 227 条机械清单 */}
                  <div className="wb-drawer-section-title">建议行动</div>
                  <div className="wb-card">
                    {groups.slice(0, 3).map((gr) => (
                      <div key={gr.label} className="wb-rec-row">
                        <div className="wb-rec-head">补齐「{gr.label}」</div>
                        <div className="wb-rec-rationale">
                          {gr.total} 项缺口{gr.high > 0 ? `，含 ${gr.high} 项高危` : ""}
                          {gr.items[0] ? `；如：${gr.items[0].label}` : ""}
                        </div>
                      </div>
                    ))}
                    <div style={{ padding: 12 }}>
                      <button
                        className="wb-btn"
                        data-variant="primary"
                        onClick={() =>
                          sendIntent(
                            `为${work.title}制定知识补全计划（完整度 ${pct != null ? `${pct}%` : "N/A"}，优先「${groups[0].label}」${groups[0].total} 项缺口）`,
                          )
                        }
                      >
                        让 AI 制定补全计划
                      </button>
                    </div>
                  </div>
                </>
              )}
              {gapsLoaded && groups.length === 0 && (
                <div className="wb-card" style={{ padding: 16, fontSize: 12.5, color: "var(--folio-ink-3)" }}>
                  暂无未解决缺口，这部作品的知识已趋于完备。
                </div>
              )}
            </div>
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}

/** 页面三：作品知识（规格书 §5） */
export function KnowledgePage() {
  const { route } = useWorkbench();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  // real 模式默认只看已处理作品（契约 §4 processed=true；后端 #15）
  const [processedOnly, setProcessedOnly] = useState(true);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ rows: WorkKnowledgeSummary[]; total: number } | null>(null);
  const [active, setActive] = useState<WorkKnowledgeSummary | null>(null);
  const [overview, setOverview] = useState<OverviewStats | null>(null);

  const reload = useCallback(() => {
    fetchWorks({
      search,
      status,
      sort: "gap",
      page,
      pageSize: 10,
      processed: !isMockApi && processedOnly ? true : undefined,
    })
      .then(setData)
      .catch(() => setData({ rows: [], total: 0 }));
  }, [search, status, page, processedOnly]);
  useEffect(reload, [reload]);

  // 概览统计：real 模式取 GET /stats/overview（契约 §11）
  useEffect(() => {
    if (isMockApi) return;
    fetchOverviewStats()
      .then(setOverview)
      .catch(() => undefined);
  }, []);

  // 路由参数 ?work_id= 直达详情（real 模式从后端取，mock 模式查 fixtures）
  useEffect(() => {
    const id = route.params.work_id;
    if (!id) return;
    if (isMockApi) {
      const w = WORKS.find((x) => x.work_id === id);
      if (w) setActive(w);
    } else {
      fetchWork(id)
        .then((w) => w && setActive(w))
        .catch(() => undefined);
    }
  }, [route.params.work_id]);

  const columns: TableColumn<WorkKnowledgeSummary>[] = [
    {
      key: "title",
      title: "作品",
      sortable: true,
      render: (w) => (
        <div>
          <button
            type="button"
            className="wb-work-title"
            onClick={(event) => {
              event.stopPropagation();
              setActive(w);
            }}
          >
            {w.title}
          </button>
          <div style={{ fontSize: 11, color: "var(--folio-ink-3)" }}>{w.work_type} · {w.release_year}</div>
        </div>
      ),
    },
    {
      key: "coverage",
      title: "完整度",
      align: "right",
      mono: true,
      sortable: true,
      render: (w) => {
        // 完整度 = 当前发布版可测检查项完成率（契约 §11.1）；mock fixtures 用 coverage 字段演示
        const v = isMockApi ? w.coverage : w.completeness;
        return v != null ? (
          <Pill tone={v >= 0.7 ? "green" : v >= 0.45 ? "orange" : "red"}>
            {Math.round(v * 100)}%
          </Pill>
        ) : (
          "N/A"
        );
      },
    },
    { key: "verified_entity_count", title: "验证实体", align: "right", mono: true, sortable: true, render: (w) => w.verified_entity_count ?? "—" },
    { key: "gap_count", title: "缺口", align: "right", mono: true, sortable: true, render: (w) => w.gap_count ?? "—" },
    {
      key: "status",
      title: "状态",
      render: (w) => (
        <Pill tone={w.publication_status === "published" ? "green" : w.publication_status === "draft" ? "blue" : "neutral"}>
          {w.publication_status === "published" ? "已发布" : w.publication_status === "draft" ? "草稿" : "归档"}
        </Pill>
      ),
    },
    { key: "updated_at", title: "更新", align: "right", mono: true, sortable: true, render: (w) => fmtTime(w.updated_at, true) },
  ];

  // 概览统计：mock 用 fixtures 聚合；real 用 GET /stats/overview + /works 总数
  const published = WORKS.filter((w) => w.publication_status === "published").length;
  const totalGaps = WORKS.reduce((s, w) => s + (w.gap_count ?? 0), 0);
  const ov = (v: number | null | undefined) => (v == null ? "N/A" : v.toLocaleString());
  const stats: Array<{ value: string; label: string }> = isMockApi
    ? [
        { value: String(WORKS.length), label: "活跃目录作品" },
        { value: String(published), label: "已发布知识版本" },
        { value: WORKS.reduce((s, w) => s + (w.verified_entity_count ?? 0), 0).toLocaleString(), label: "已验证知识项" },
        { value: String(totalGaps), label: "开放知识缺口" },
        { value: String(WORKS.reduce((s, w) => s + (w.quality_issue_count ?? 0), 0)), label: "质量问题（≠事实错误）" },
      ]
    : [
        { value: data ? data.total.toLocaleString() : "…", label: "目录作品（后端口径）" },
        { value: ov(overview?.published_versions), label: "已发布知识版本" },
        { value: ov(overview?.verified_items), label: "已验证知识项" },
        { value: ov(overview?.open_gaps), label: "开放知识缺口" },
        { value: ov(overview?.quality_issues), label: "质量问题（≠事实错误）" },
      ];

  return (
    <div className="wb-page">
      <PageHead title="作品知识" sub="全库知识资产与缺口 · 点击行打开作品详情" />

      <div className="wb-card wb-knw-overview">
        {stats.map((s) => (
          <div key={s.label} className="wb-knw-stat">
            <b>{s.value}</b>
            <span>{s.label}</span>
          </div>
        ))}
      </div>

      <div className="wb-knw-filters">
        <input
          className="wb-search"
          placeholder="搜索作品名称…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
          aria-label="搜索作品"
        />
        <Tabs value={status} onValueChange={(v) => { if (v) { setStatus(v); setPage(0); } }}>
          <TabsList className="wb-panel-tabs" style={{ padding: 0 }} aria-label="发布状态">
            <TabsTab className="wb-panel-tab" value="all">全部</TabsTab>
            <TabsTab className="wb-panel-tab" value="published">已发布</TabsTab>
            <TabsTab className="wb-panel-tab" value="draft">草稿</TabsTab>
          </TabsList>
        </Tabs>
        {!isMockApi && (
          <label className="wb-processed-toggle">
            <input
              type="checkbox"
              checked={processedOnly}
              onChange={(e) => {
                setProcessedOnly(e.target.checked);
                setPage(0);
              }}
            />
            仅看已处理作品
          </label>
        )}
      </div>

      <RecordsTable
        columns={columns}
        rows={data?.rows ?? []}
        keyOf={(w) => w.work_id}
        loading={data == null}
        onRowClick={setActive}
        emptyState={<span>没有匹配的作品。调整搜索或筛选条件试试。</span>}
      />

      <div className="wb-pager">
        <span className="wb-mono">{page * 10 + 1}–{Math.min((page + 1) * 10, data?.total ?? 0)} / {data?.total ?? "…"}</span>
        <button className="wb-btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>上一页</button>
        <button className="wb-btn" disabled={(page + 1) * 10 >= (data?.total ?? 0)} onClick={() => setPage((p) => p + 1)}>下一页</button>
      </div>

      <WorkDrawer work={active} onClose={() => setActive(null)} />
    </div>
  );
}
