import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent } from "@/ui";
import { X } from "lucide-react";
import { WorkbenchProvider, useWorkbench } from "../context/WorkbenchContext";
import { Sidebar } from "./Sidebar";
import { Header } from "./Header";
import { ContextPanel } from "./ContextPanel";
import { GlobalPromptBar } from "./GlobalPromptBar";
import { TodayPage } from "../pages/today/TodayPage";
import { InboxPage } from "../pages/inbox/InboxPage";
import { KnowledgePage } from "../pages/knowledge/KnowledgePage";
import { ActivityPage } from "../pages/activity/ActivityPage";
import { ChatPage } from "../pages/chat/ChatPage";
import "../workbench.css";
import "../pages/pages.css";

const PAGES = {
  today: TodayPage,
  inbox: InboxPage,
  knowledge: KnowledgePage,
  activity: ActivityPage,
  chat: ChatPage,
} as const;

const EV_KIND_LABEL: Record<string, string> = {
  query: "数据查询",
  api: "业务 API",
  source: "来源记录",
  file: "文件",
  receipt: "执行回执",
};

/** 全局 Evidence Drawer（规格书 §2.1：点击证据打开详情） */
function EvidenceDrawer() {
  const { evidenceItem, closeEvidence } = useWorkbench();
  return (
    <Drawer open={evidenceItem != null} onOpenChange={(o) => !o && closeEvidence()}>
      <DrawerBackdrop className="wb-backdrop" />
      <DrawerContent className="wb-drawer" aria-label="证据详情">
        {evidenceItem && (
          <>
            <div className="wb-drawer-head">
              <div>
                <div className="wb-drawer-title">{evidenceItem.title}</div>
                <div className="wb-drawer-sub">
                  {EV_KIND_LABEL[evidenceItem.kind] ?? evidenceItem.kind}
                  {evidenceItem.timestamp && ` · ${evidenceItem.timestamp}`}
                </div>
              </div>
              <DrawerClose
                className="wb-icon-btn"
                aria-label="关闭证据详情"
                style={{ marginLeft: "auto" }}
                render={(props) => (
                  <button {...props} type="button">
                    <X aria-hidden />
                  </button>
                )}
              />
            </div>
            <div className="wb-drawer-body">
              <div className="wb-card" style={{ padding: 14, fontSize: 13, lineHeight: 1.7 }}>
                {evidenceItem.detail}
              </div>
              {evidenceItem.ref && (
                <div style={{ fontSize: 12, color: "var(--folio-ink-3)" }}>
                  关联对象：<span className="wb-mono">{evidenceItem.ref}</span>
                </div>
              )}
            </div>
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}

function Shell() {
  const { route, panelOpen } = useWorkbench();
  const Page = PAGES[route.page];
  return (
    <div className="wb-app" data-panel={panelOpen ? "open" : "closed"}>
      <Sidebar />
      <Header />
      <main className="wb-main">
        <Page />
      </main>
      <GlobalPromptBar />
      <ContextPanel />
      <EvidenceDrawer />
    </div>
  );
}

export function WorkbenchApp() {
  return (
    <WorkbenchProvider>
      <Shell />
    </WorkbenchProvider>
  );
}
