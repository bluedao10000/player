import { ArrowRight, Calendar, CheckCircle, Link, Sparks, WarningCircle } from "iconoir-react";
import { guidance, lanes, routeReview, type Lane } from "@/src/contracts/triage";
import type { Task } from "@/src/contracts/discovery";
import type { DiscoveryBoard } from "./useDiscovery";

const statusLabels: Record<Task["status"], string> = {
  pending: "待领取", review: "待核实", claimed: "编辑中", published: "已发布", ignored: "已忽略", withdrawn: "已撤回",
};

export function taskStatus(task: Task) {
  if (routeReview(task)) return "自动管理";
  return task.status === "published" && task.kind !== "episode"
    ? task.kind === "hot" ? "已收录" : "已绑定"
    : statusLabels[task.status];
}

export function taskRank(task: Task) {
  if (!task.rank) return;
  const rise = task.rankDelta ?? 0;
  return `Bangumi 第 ${task.rank} 名${rise ? ` · ${rise > 0 ? "上升" : "下降"} ${Math.abs(rise)} 位` : ""}`;
}

export function shanghaiTime(raw?: string) {
  if (!raw || !Number.isFinite(Date.parse(raw))) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(raw));
}

export function sourceLink(raw?: string) {
  if (!raw?.startsWith("https://")) return;
  try {
    const link = new URL(raw);
    if (!link.username && !link.password) return link.href;
  } catch {}
}

export function taskTitle(task: Task) {
  return task.episode ? `${task.title} · 第 ${task.episode} 集` : task.title;
}

const groups = [
  { id: "updates", label: "待更新", icon: Calendar, keep: (task: Task) => task.kind === "episode" && ["pending", "claimed"].includes(task.status) },
  { id: "hot", label: "热门候选", icon: Sparks, keep: (task: Task) => task.kind === "hot" && ["pending", "claimed"].includes(task.status) },
  { id: "review", label: "需要决策", icon: WarningCircle, keep: (task: Task) => task.status === "review" && task.kind !== "mapping" && task.kind !== "hot" },
  { id: "mapping", label: "待绑定作品", icon: Link, keep: (task: Task) => task.kind === "mapping" && ["pending", "review", "claimed"].includes(task.status) },
  { id: "history", label: "已处理", icon: CheckCircle, keep: (task: Task) => ["published", "withdrawn", "ignored"].includes(task.status) },
] as const;

function TaskCard({ task, open }: { task: Task; open(id: string): void }) {
  const title = taskTitle(task);
  const time = shanghaiTime(task.airedAt);
  const details = task.automationError ?? (task.status === "published" && task.japanDate ? "日本 " + task.japanDate + (time ? " · 国内 " + time : " · 国内待核实") : undefined) ?? guidance(task) ?? taskRank(task) ?? (time ? `${time} · 国内播出`
    : task.kind === "mapping" ? "核对 Bangumi 对应季度" : "核对正片分集来源");
  return (
    <a className="ops-discovery-card" data-testid="discovery-task" data-task-id={task.id} data-status={routeReview(task) ?? task.status}
      href={`?task=${encodeURIComponent(task.id)}`}
      onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        open(task.id);
      }}>
      <div><strong>{title}</strong><small>{details}{task.assignee && ` · ${task.assignee}`}</small></div>
      <span className="ops-discovery-task-status">{taskStatus(task)}</span>
      <ArrowRight width={15} height={15} aria-hidden="true" />
    </a>
  );
}

export function DiscoveryCards({ board, issue, onOpen, onRefresh }: {
  board?: DiscoveryBoard; issue: string; onOpen(id: string): void; onRefresh(): void;
}) {
  if ((!board || board.mode === "off") && !issue) return null;
  const automatic = new Map<Lane, Map<string, Task[]>>();
  const manual = (board?.tasks ?? []).filter(task => {
    const lane = routeReview(task);
    if (!lane) return true;
    const works = automatic.get(lane) ?? new Map<string, Task[]>();
    const key = task.work ?? task.id;
    const rows = works.get(key) ?? [];
    rows.push(task);
    works.set(key, rows);
    automatic.set(lane, works);
    return false;
  });
  const count = (board?.tasks.length ?? 0) - manual.length;
  const batches = groups.map(group => ({ ...group, tasks: manual.filter(group.keep) }));
  const decisions = manual.filter(t => t.status === "review" || t.kind === "hot" && t.status === "pending").length;
  return (
    <section className="ops-discovery-board" aria-labelledby="discovery-board-title" data-testid="discovery-board">
      <div className="ops-discovery-heading">
        <div><h2 id="discovery-board-title">剧集待办</h2>
          {board?.lastSuccessAt && <p>最近对账 {shanghaiTime(board.lastSuccessAt)}</p>}
        </div>
        <button type="button" className="ops-button ops-secondary" onClick={onRefresh}>刷新待办</button>
      </div>
      {board?.mode === "shadow" && <p className="ops-discovery-notice">试运行中 · 自动核对来源，不发布内容或发送邮件。</p>}
      {[issue, ...board?.warnings ?? []].filter(Boolean).map((message, index) => (
        <p className="ops-discovery-notice" role="status" key={index}><WarningCircle width={15} height={15} />{message}</p>
      ))}
      {count > 0 && <p className="ops-routing-summary">自动管理 {count} 条 · 需要决策 {decisions} 条</p>}
      {!count && batches.every(({ tasks }) => !tasks.length) && !issue && <p className="ops-list-empty">暂无剧集待办。</p>}
      {batches.filter(({ tasks }) => tasks.length).map(({ id, tasks, label, icon: Icon }) => (
        <details className="ops-discovery-group" key={id} open={id === "history" ? undefined : true}>
          <summary><Icon width={16} height={16} aria-hidden="true" />{label} <span>{tasks.length}</span></summary>
          <div className="ops-discovery-cards">{tasks.map(task => <TaskCard key={task.id} task={task} open={onOpen} />)}</div>
        </details>
      ))}
      {(Object.keys(lanes) as Lane[]).map(lane => {
        const works = automatic.get(lane);
        if (!works) return null;
        const rows = [...works.values()];
        return <details key={lane} className="ops-discovery-group">
          <summary>{lanes[lane]} <span>{works.size} 部 · {rows.reduce((n, group) => n + group.length, 0)} 条</span></summary>
          <p className="ops-routing-help">{guidance(rows[0][0])}</p>
          {rows.map(tasks => <details className="ops-discovery-subsection" key={tasks[0].work}>
            <summary>{tasks[0].title} · {tasks.length} 条</summary>
            <div className="ops-discovery-cards">{tasks.sort((a,b) => (a.episode ?? 0) - (b.episode ?? 0)).map(task =>
              <TaskCard key={task.id} task={task} open={onOpen} />)}</div>
          </details>)}
        </details>;
      })}
    </section>
  );
}
