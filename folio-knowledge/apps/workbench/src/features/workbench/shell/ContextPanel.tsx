import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { Tabs, TabsList, TabsTab } from "@/ui";
import { fetchEvidence, fetchRuns } from "../data/api";
import { useWorkbench } from "../context/WorkbenchContext";
import { Pill, RUN_STATUS, fmtTime } from "../components/bits";
import type { AgentRunSummary, EvidenceItem } from "../types";

/** AI Context Panel —— Context / Evidence / Activity 三 Tab（规格书 §2.1） */
export function ContextPanel() {
  const { contextTags, removeTag, openEvidence, dataVersion } = useWorkbench();
  const [tab, setTab] = useState("context");
  const [evidence, setEvidence] = useState<EvidenceItem[]>([]);
  const [runs, setRuns] = useState<AgentRunSummary[]>([]);

  useEffect(() => {
    if (tab === "evidence") fetchEvidence().then(setEvidence).catch(() => setEvidence([]));
    if (tab === "activity") fetchRuns().then((l) => setRuns(l.slice(0, 6))).catch(() => setRuns([]));
  }, [tab, dataVersion]);

  return (
    <div className="wb-panel" aria-hidden={false}>
      <Tabs value={tab} onValueChange={(v) => v && setTab(v)}>
        <TabsList className="wb-panel-tabs" aria-label="上下文面板">
          <TabsTab className="wb-panel-tab" value="context">
            Context
          </TabsTab>
          <TabsTab className="wb-panel-tab" value="evidence">
            Evidence
          </TabsTab>
          <TabsTab className="wb-panel-tab" value="activity">
            Activity
          </TabsTab>
        </TabsList>
      </Tabs>
      <div className="wb-panel-body">
        {tab === "context" &&
          (contextTags.length > 0 ? (
            contextTags.map((tag) => (
              <div key={tag.id} className="wb-ctx-tag">
                <b>{tag.label}</b>
                <span>{tag.value}</span>
                {tag.removable && (
                  <button
                    aria-label={`移除上下文 ${tag.label}`}
                    onClick={() => removeTag(tag.id)}
                  >
                    <X size={10} aria-hidden />
                  </button>
                )}
              </div>
            ))
          ) : (
            <div className="wb-panel-empty">当前没有附带的筛选条件</div>
          ))}
        {tab === "evidence" &&
          (evidence.length > 0 ? (
            evidence.map((ev) => (
              <button
                key={ev.id}
                className="wb-ev-item"
                onClick={() => openEvidence(ev)}
              >
                <span className="wb-ev-kind">{ev.kind}</span>
                {ev.title}
                <span className="wb-ev-detail">{ev.detail}</span>
              </button>
            ))
          ) : (
            <div className="wb-panel-empty">当前回答没有引用证据</div>
          ))}
        {tab === "activity" &&
          runs.map((r) => (
            <div key={r.run_id} className="wb-ev-item" style={{ cursor: "default" }}>
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Pill tone={RUN_STATUS[r.status].tone}>
                  {RUN_STATUS[r.status].label}
                </Pill>
                <span className="wb-mono" style={{ fontSize: 11, color: "var(--folio-ink-3)" }}>
                  {r.run_id}
                </span>
              </span>
              {r.task_name}
              <span className="wb-ev-detail">
                {fmtTime(r.started_at, true)} · {r.tool_count} 个工具
              </span>
            </div>
          ))}
      </div>
    </div>
  );
}
