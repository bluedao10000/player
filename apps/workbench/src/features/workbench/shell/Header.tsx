import { PanelRight, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkbench } from "../context/WorkbenchContext";
import { fetchBriefing } from "../data/api";
import { isMockApi } from "../data/client";
import { BRIEFING } from "../data/fixtures";
import { fmtTime } from "../components/bits";
import type { PageId } from "../types";

const PAGE_TITLE: Record<PageId, string> = {
  today: "今日简报",
  inbox: "决策收件箱",
  knowledge: "作品知识",
  activity: "执行记录",
  chat: "AI 工作区",
};

export function Header() {
  const { route, panelOpen, togglePanel } = useWorkbench();
  const [dataUntil, setDataUntil] = useState<string | null>(isMockApi ? BRIEFING.data_until : null);

  // real 模式：数据截止时间取自真实简报；失败时不展示（不显示 fixtures 的假时间）
  useEffect(() => {
    if (isMockApi) return;
    fetchBriefing()
      .then((b) => setDataUntil(b.data_until))
      .catch(() => undefined);
  }, []);

  return (
    <header className="wb-header">
      <div className="wb-header-title">{PAGE_TITLE[route.page]}</div>
      <div className="wb-header-ws">内容运营工作区</div>
      <div className="wb-header-meta">
        {isMockApi && <span>演示数据</span>}
        {dataUntil && <span title="数据截止时间">数据截至 {fmtTime(dataUntil)}</span>}
        <button className="wb-icon-btn" aria-label="刷新" onClick={() => window.location.reload()}>
          <RefreshCw aria-hidden />
        </button>
        <button
          className="wb-icon-btn"
          aria-label={panelOpen ? "收起上下文面板" : "展开上下文面板"}
          aria-expanded={panelOpen}
          data-active={panelOpen || undefined}
          onClick={togglePanel}
        >
          <PanelRight aria-hidden />
        </button>
      </div>
    </header>
  );
}
