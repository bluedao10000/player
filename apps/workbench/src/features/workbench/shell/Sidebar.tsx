import { Activity, Bot, Inbox, Library, LogOut, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Switch, SwitchThumb } from "@/ui";
import { useTheme } from "@/theme/ThemeProvider";
import { fetchDecisions } from "../data/api";
import { usesWorkbenchSession } from "../data/client";
import { useWorkbench } from "../context/WorkbenchContext";
import type { PageId } from "../types";

const NAV: Array<{ id: PageId; label: string; icon: typeof Activity }> = [
  { id: "today", label: "今日简报", icon: Sun },
  { id: "inbox", label: "决策收件箱", icon: Inbox },
  { id: "knowledge", label: "作品知识", icon: Library },
  { id: "activity", label: "执行记录", icon: Activity },
  { id: "chat", label: "AI 工作区", icon: Bot },
];

export function Sidebar() {
  const { route, dataVersion } = useWorkbench();
  const { theme, toggle } = useTheme();
  const [pending, setPending] = useState(0);

  // 待决数量来自数据层（规格书 §1.4）；决策变化时刷新
  useEffect(() => {
    fetchDecisions({ status: "pending" })
      .then((items) => setPending(items.length))
      .catch(() => setPending(0));
  }, [dataVersion]);

  return (
    <aside className="wb-sidebar folio-sidebar">
      <div className="wb-brand">
        <div className="wb-brand-mark" />
        <span>Folio</span>
      </div>
      <div className="wb-nav-group">WORKSPACE</div>
      {NAV.map((item) => (
        <a
          key={item.id}
          className="wb-nav-item"
          data-active={route.page === item.id || undefined}
          aria-current={route.page === item.id ? "page" : undefined}
          aria-label={item.label}
          href={`#/workbench/${item.id}`}
        >
          <item.icon aria-hidden />
          <span className="wb-nav-label">{item.label}</span>
          {item.id === "inbox" && pending > 0 && (
            <span className="wb-nav-badge">{pending}</span>
          )}
        </a>
      ))}
      <div className="wb-nav-spacer" />
      {usesWorkbenchSession && (
        <form method="post" action="/logout">
          <button className="wb-nav-item wb-logout" type="submit" aria-label="退出登录">
            <LogOut aria-hidden />
            <span className="wb-nav-label">退出登录</span>
          </button>
        </form>
      )}
      <div className="wb-user">
        <div>深色主题</div>
        <Switch
          className="wb-switch"
          checked={theme === "dark"}
          onCheckedChange={() => toggle()}
          aria-label="切换明暗主题"
        >
          <SwitchThumb className="wb-switch-thumb" />
        </Switch>
      </div>
    </aside>
  );
}
