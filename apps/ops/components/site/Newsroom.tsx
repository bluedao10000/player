"use client";
import { decisionAdvice, decisionSummary } from "./decisionAdvice";
import { useState, useEffect, useRef } from "react";
type Item = {
  work: string;
  chapter: string;
  series: string;
  title?: string;
  version: number;
  episode: number;
  stage: string;
  attempts: number;
  issue?: string;
  visual?: number;
  writing?: number;
  metrics: Record<string, number>;
};
type State = {
  plan?: string;
  policy: {
    rollout: boolean;
    paused: boolean;
    calls: number;
    images: number;
    daily_images: number;
    daily_calls: number;
  };
  rows: Item[];
  history: {
    work: string;
    chapter: string;
    created: string;
    action: string;
    note?: string;
  }[];
};
const label: Record<string, string> = {
  decision: "需要决策",
  deferred: "已暂缓",
  verified: "已验收",
  queued: "等待编辑",
  art: "配图中",
  ready: "等待发布",
  staged: "线上验收中",
  review: "文稿审核",
  visual: "视觉审核",
  retry: "重新处理",
  master: "图片已入库",
  restore: "恢复旧版",
  defer: "暂缓",
  plan: "选题建议",
  experiment: "标题实验",
  health: "巡检",
  refresh: "资料更新",
  winner: "实验结论",
  retain: "保留原标题",
  alert: "已通知",
  prompt2: "调整提问",
  prompt3: "调整提问",
};
function keyOf(x: Item) {
  return JSON.stringify([x.work, x.chapter, x.version, x.stage]);
}
function target({ work, chapter, version, stage }: Item) {
  return { work, chapter, version, stage };
}
export function Newsroom() {
  const [selected, select] = useState<string[]>([]);
  const [notice, notify] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const sequence = useRef(0);
  const [visible, setVisible] = useState(5);
  const [data, set] = useState<State | null>(null),
    [error, fail] = useState(false),
    [filter, choose] = useState("all");
  async function load() {
    const seq = ++sequence.current;
    try {
      const r = await fetch("/api/newsroom", { cache: "no-store" });
      if (!r.ok) throw Error();
      const latest = await r.json();
      if (seq !== sequence.current) return;
      set(latest);
      fail(false);
    } catch {
      if (seq === sequence.current) fail(true);
    }
  }
  useEffect(() => {
    void load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, []);
  async function act(input: Item | Item[], action: "retry" | "defer" | "restore") {
    const batch = Array.isArray(input);
    const items = batch ? input : [input];
    if (lock.current || !items.length) return;
    if (action === "restore" && !window.confirm("恢复上一版？没有历史版本时将回到原始章节。")) return;
    if (
      batch &&
      !window.confirm(
        action === "retry"
          ? "将所选 " + items.length + " 集送回制作队列？将按现有额度和运营设置执行。"
          : "暂缓所选 " + items.length + " 集？之后可在已暂缓中重新制作。",
      )
    )
      return;
    lock.current = true;
    setBusy(true);
    notify("");
    try {
      const r = await fetch("/api/newsroom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(batch ? { action, items: items.map(target) } : { action, ...target(input) }),
      });
      if (r.ok) {
        const done = new Set(items.map(keyOf));
        select((old) => old.filter((key) => !done.has(key)));
        notify(
          action === "retry"
            ? items.length + " 集已加入制作队列"
            : action === "defer"
              ? "已暂缓 " + items.length + " 集"
              : "已请求恢复旧版",
        );
      } else if (r.status === 409) {
        notify("分集状态有变化，本次未处理，请核对后重选。");
        select([]);
      } else notify("提交失败，请刷新后重试。");
    } catch {
      notify("连接中断，请核对最新状态后再试。");
    } finally {
      await load();
      lock.current = false;
      setBusy(false);
    }
  }
  if (!data) return error ? <p>编辑部暂时无法连接</p> : null;
  const { policy: p, rows, history } = data;
  const categories = Array.from(
    new Set(rows.filter((x) => x.stage === "decision").map((x) => decisionAdvice(x.issue)[0])),
  );
  const filtered = rows.filter(
    (x) =>
      filter === "all" ||
      filter === x.stage ||
      (x.stage === "decision" && filter === "issue:" + decisionAdvice(x.issue)[0]),
  );
  const eligible = filtered.filter((x) => x.stage === "decision" || x.stage === "deferred");
  const picked = eligible.filter((x) => selected.includes(keyOf(x)));
  const stale = picked.length !== selected.length;
  function resetFilter(value: string) {
    choose(value);
    setVisible(5);
    select([]);
    notify("");
  }
  const count = (name: string) => rows.filter((x) => x.stage === name).length;
  const pending = count("decision");
  return (
    <section className="newsroom">
      <h2>
        AI 编辑部　
        <small>{p.paused ? "已暂停" : p.rollout ? "自动运营" : "样板验收中"}</small>
      </h2>
      <p>
        已验收 {count("verified")} / {rows.length} 集　·　待决策 {pending}
        　·　今日文字与审校 {p.calls}/{p.daily_calls}　·　出图任务 {p.images}/{p.daily_images}
      </p>
      {error && <p role="alert">请求失败或版本变化，请刷新重试。</p>}
      {pending > 0 && <p>待决策分类　{decisionSummary(rows)}</p>}
      {data.plan && <p>选题建议　{data.plan}</p>}
      {notice && <p role="status">{notice}</p>}
      <details open={pending > 0 || !!selected.length}>
        <summary>内容进度与近七日表现</summary>
        <select
          aria-label="内容筛选"
          value={filter}
          disabled={busy}
          onChange={(e) => resetFilter(e.target.value)}
        >
          <option value="all">全部作品</option>
          {!filtered.length && filter !== "all" && (
            <option value={filter}>{label[filter] ?? filter.slice(6)}（0）</option>
          )}
          {Array.from(new Set(rows.map((x) => x.stage))).map((k) => (
            <option key={k} value={k}>
              {label[k]} ({count(k)})
            </option>
          ))}
          {categories.map((name) => (
            <option key={name} value={"issue:" + name}>
              待决策 · {name}
            </option>
          ))}
        </select>
        {eligible.length > 0 && (
          <button disabled={busy} onClick={() => select(eligible.map(keyOf))}>
            全选可处理项（{eligible.length}）
          </button>
        )}
        {selected.length > 0 && (
          <div className="edition-bulk">
            <strong>已选 {picked.length} 集</strong>
            <button disabled={busy} onClick={() => select([])}>
              清空
            </button>
            <button disabled={busy || stale} onClick={() => void act(picked, "retry")}>
              批量重新制作
            </button>
            <button
              disabled={busy || stale || picked.some((x) => x.stage !== "decision")}
              onClick={() => void act(picked, "defer")}
            >
              批量暂缓
            </button>
            {stale ? (
              <small>状态已变化，请清空后重选。</small>
            ) : (
              picked.some((x) => x.stage === "deferred") && <small>已暂缓的分集只能重新制作。</small>
            )}
          </div>
        )}
        {filtered.slice(0, visible).map((x) => (
          <div className="edition-row" key={keyOf(x)}>
            <label>
              {(x.stage === "decision" || x.stage === "deferred") && (
                <input
                  type="checkbox"
                  aria-label={`选择${x.series}第${x.episode}集`}
                  disabled={busy}
                  checked={selected.includes(keyOf(x))}
                  onChange={(e) =>
                    select(
                      e.target.checked ? [...selected, keyOf(x)] : selected.filter((k) => k !== keyOf(x)),
                    )
                  }
                />
              )}
              <b>
                {x.series} · {x.episode}　{label[x.stage]}
              </b>
            </label>
            <div>
              {x.title}　v{x.version}　文稿 {x.writing || "—"}　画面 {x.visual || "—"}
            </div>
            <small>
              访问 {x.metrics.chapter_view || 0}　读完 {x.metrics.chapter_complete || 0}　开聊{" "}
              {x.metrics.turn1 || 0}
              　两轮 {x.metrics.turn2 || 0}（每日去重累加）
            </small>
            {x.stage === "decision" && (
              <p>
                <strong>{decisionAdvice(x.issue)[0]}　</strong>
                {decisionAdvice(x.issue)[1]}
              </p>
            )}
            {x.issue && <p>{x.issue}</p>}
            {x.stage === "verified" ? (
              <button disabled={busy} onClick={() => act(x, "restore")}>
                恢复旧版
              </button>
            ) : (
              ["decision", "deferred"].includes(x.stage) && (
                <>
                  <button disabled={busy} onClick={() => act(x, "retry")}>
                    重新制作
                  </button>
                  {x.stage === "decision" && (
                    <button disabled={busy} onClick={() => act(x, "defer")}>
                      暂缓
                    </button>
                  )}
                </>
              )
            )}
          </div>
        ))}
        {visible < filtered.length && (
          <button type="button" onClick={() => setVisible((n) => n + 10)}>
            再显示 {Math.min(10, filtered.length - visible)} 集（剩余 {filtered.length - visible} 集）
          </button>
        )}
      </details>
      <details>
        <summary>最近执行记录</summary>
        {history.map((x, i) => (
          <p key={i}>
            {new Date(x.created).toLocaleTimeString("zh-CN")}　{label[x.action] || x.action} · {x.work}/
            {x.chapter}　{x.note}
          </p>
        ))}
      </details>
    </section>
  );
}
