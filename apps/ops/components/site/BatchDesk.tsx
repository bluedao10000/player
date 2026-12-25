"use client";

import { useEffect, useRef, useState } from "react";
import { channelLabels, mediaPath } from "./ops-data";
import type { Brief, Channel, ChatRequest, Episode, Pack, PackChange } from "@/src/contracts/ops-types";
import type { Task } from "@/src/contracts/discovery";
import {
  eligibleTask,
  matchEpisode,
  episodeKey,
  pictures,
  problem,
  toggleGroup,
  variants,
  type TopicGroup,
} from "@/src/contracts/batch";
import { sourceLink, taskTitle } from "./DiscoveryCards";
import type { useBatch } from "./useBatch";

type Props = {
  batch: ReturnType<typeof useBatch>;
  channel: Channel;
  onChannel: (channel: Channel) => void;
  brief?: Brief;
  packs: Pack[];
  tasks: Task[];
  models: ChatRequest["models"];
  busy: boolean;
  save: (changes: PackChange[]) => Promise<boolean>;
  open: (pack: Pack) => void;
  openTask: (id: string) => void;
};

function GroupCheck({
  ids,
  selected,
  label,
  change,
  disabled,
}: {
  ids: string[];
  selected: string[];
  label: string;
  change: (next: string[]) => void;
  disabled: boolean;
}) {
  const count = ids.filter((id) => selected.includes(id)).length;
  return (
    <label>
      <input
        type="checkbox"
        disabled={disabled || !ids.length}
        checked={!!count && count === ids.length}
        ref={(el) => {
          if (el) el.indeterminate = !!count && count < ids.length;
        }}
        onChange={(e) => change(toggleGroup(selected, ids, e.target.checked))}
      />
      {label} · {count}/{ids.length}
    </label>
  );
}

function Source({ task, episode, material }: { task?: Task; episode?: Episode; material?: string }) {
  const url = sourceLink(task?.sourceUrl);
  return (
    <details>
      <summary>查看来源</summary>
      <p>{episode?.hook || task?.summary || "来源为 Folio 剧集目录"}</p>
      {material && <p>配图依据　{material}</p>}
      {url && (
        <a href={url} target="_blank" rel="noreferrer">
          打开原始资料 ↗
        </a>
      )}
    </details>
  );
}

export function BatchDesk({ batch: b, channel, onChannel, brief, packs, tasks, models, busy, save, open, openTask }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previousTab = useRef(b.tab);
  useEffect(() => {
    if (previousTab.current !== b.tab && heading.current && heading.current.getBoundingClientRect().top < 0) {
      heading.current.scrollIntoView({ block: "start" });
      heading.current.focus({ preventScroll: true });
    }
    previousTab.current = b.tab;
  }, [b.tab]);
  const [versions, setVersions] = useState(2);
  const [planning, setPlanning] = useState(false);
  const [checked, check] = useState<string[]>([]);
  const [images, setImages] = useState<Record<string, boolean>>({});
  const [preview, show] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const planner = useRef<AbortController | null>(null);
  const saving = useRef(false);
  useEffect(() => () => planner.current?.abort(), []);
  const blocked = busy || b.sending || b.offline || planning;
  const recent = new Set(brief?.newReleases?.map(episodeKey));
  const byKey = new Map(
    tasks
      .filter((t) => t.kind === "episode" && t.work && t.chapter && !["withdrawn", "ignored"].includes(t.status))
      .map((t) => [t.work + "/" + t.chapter, t]),
  );
  const episodes = new Map(brief?.episodes.map((e) => [episodeKey(e), e]));
  const taskKey = (t: Task) => t.id + ":" + t.version;
  for (const task of tasks) {
    const found = b.resolved[taskKey(task)]?.episode;
    if (found && eligibleTask(task) && matchEpisode(task, found) && !episodes.has(episodeKey(found)))
      episodes.set(episodeKey(found), found);
  }
  const todo = tasks.filter(
    (t) =>
      ["pending", "review", "claimed"].includes(t.status) &&
      (t.kind !== "episode" || !episodes.has(t.work + "/" + t.chapter)),
  );
  const candidates = tasks.filter(
    (t) => t.status !== "published" && eligibleTask(t) && !episodes.has(t.work + "/" + t.chapter),
  );
  const drafts = packs.filter(
    (p) => p.status === "DRAFT" && (!b.meta[p.id] || ["passed", "flagged"].includes(b.meta[p.id].state)),
  );
  const returned = packs.filter((p) => p.status === "RETURNED");
  const reasonDialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<Pack[]>([]);
  const pick = b.selected.filter((id) => episodes.has(id));
  const groups = b.groups
    .map((g) => ({ ...g, keys: g.keys.filter((key) => episodes.has(key)) }))
    .filter((g) => g.keys.length);
  const planned = new Set(groups.flatMap((g) => g.keys));
  const byWork = new Map<string, TopicGroup>();
  for (const [key, e] of episodes) {
    if (planned.has(key)) continue;
    if (!byWork.has(e.workSlug))
      byWork.set(e.workSlug, { name: e.workTitle, reason: "按作品整理", recommend: false, keys: [] });
    byWork.get(e.workSlug)!.keys.push(key);
  }
  groups.push(...byWork.values());
  async function plan() {
    if (planner.current || !models) return;
    const controller = new AbortController();
    planner.current = controller;
    setPlanning(true);
    b.setNotice("");
    try {
      const inputs = new Map(episodes);
      let unresolved = 0;
      for (let i = 0; i < candidates.length; i += 4) {
        const chunk = candidates.slice(i, i + 4);
        b.setNotice(`正在匹配待办素材 ${i + 1}–${i + chunk.length} / ${candidates.length}`);
        const response = await fetch("/api/topic-sources", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(chunk.map(({ id, version }) => ({ id, version }))),
        });
        if (!response.ok) throw Error();
        const results: { id: string; episode?: Episode; error?: string }[] = await response.json();
        const entries: typeof b.resolved = {};
        for (const result of results) {
          const t = chunk.find((item) => item.id === result.id);
          if (!t) continue;
          entries[taskKey(t)] = result;
          if (result.episode) inputs.set(episodeKey(result.episode), result.episode);
          else unresolved++;
        }
        b.setResolved((old) => ({ ...old, ...entries }));
      }
      b.setNotice(unresolved ? `${unresolved} 条待办暂未匹配可用剧情，未送入制作。` : "");
      const topics = Array.from(inputs, ([key, e]) => ({
        key,
        title: e.workTitle,
        episode: e.episode,
        hook: e.hook.slice(0, 240),
        rank: byKey.get(key)?.rank,
        recent: recent.has(key),
        drafts: drafts.filter((p) => episodeKey(p) === key).length,
      }));
      const next: TopicGroup[] = [];
      for (let i = 0; i < topics.length; i += 40) {
        const res = await fetch("/api/topic-plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ models, topics: topics.slice(i, i + 40) }),
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        next.push(...(await res.json()).groups);
      }
      b.setGroups(next.sort((a, c) => Number(c.recommend) - Number(a.recommend)));
    } catch {
      if (!controller.signal.aborted) b.setNotice("AI 暂时无法归组，仍可按当前分组选择。");
    } finally {
      planner.current = null;
      setPlanning(false);
    }
  }

  const broken = (p: Pack) =>
    b.meta[p.id]?.state === "flagged"
      ? "质检未通过"
      : problem(
          p,
          pictures(p).some((url) => !mediaPath(url) || (url && images[url] === false)),
        );
  const ready = (p: Pack) => !broken(p) && pictures(p).every((url) => url && images[url]);
  const issues = drafts.filter(broken);
  const review = new Map<string, Pack[]>();
  for (const p of drafts) {
    if (broken(p)) continue;
    const group = b.meta[p.id]?.group ?? p.workTitle;
    if (!review.has(group)) review.set(group, []);
    review.get(group)!.push(p);
  }
  async function decide(items: Pack[], status: "APPROVED" | "RETURNED") {
    if (
      blocked ||
      saving.current ||
      !items.length ||
      items.some((p) => p.status !== "DRAFT" || (status === "APPROVED" && !ready(p)))
    )
      return;
    if (status === "RETURNED") {
      b.setNotice("");
      setTarget(items);
      setReason("");
      reasonDialog.current?.showModal();
      return;
    }
    saving.current = true;
    try {
      const ok = await save(items.map((p) => ({ packId: p.id, version: p.version, status })));
      if (!ok) throw Error("其他操作正在进行，请稍后再试。");
      check((prev) =>
        toggleGroup(
          prev,
          items.map((p) => p.id + ":" + p.version),
          false,
        ),
      );
      b.setNotice(`已通过 ${items.length} 版，尚未发布。`);
    } catch (error) {
      b.setNotice(error instanceof Error ? error.message : "保存失败，请刷新后重试。");
    } finally {
      saving.current = false;
    }
  }
  function card(p: Pack) {
    const id = p.id + ":" + p.version;
    const copy = p.assets.find((a) => a.slot === "social_copy");
    const episode = episodes.get(episodeKey(p));
    const info = b.meta[p.id];
    return (
      <article key={id} data-testid="batch-card">
        <label>
          <input
            type="checkbox"
            disabled={blocked || p.status === "RETURNED" || !!broken(p)}
            checked={checked.includes(id)}
            onChange={(e) => check(toggleGroup(checked, [id], e.target.checked))}
          />
          {p.workTitle} · {p.episode} {info?.angle}
        </label>
        <div className="batch-images">
          {pictures(p).map((url, i) =>
            url && mediaPath(url) && images[url] !== false ? (
              <button
                key={i}
                onClick={() => {
                  show(url);
                  dialog.current?.showModal();
                }}
              >
                <img
                  src={url}
                  alt={i ? "查看试聊图" : "查看封面"}
                  onLoad={() => setImages((old) => ({ ...old, [url]: true }))}
                  onError={() => setImages((old) => ({ ...old, [url]: false }))}
                />
              </button>
            ) : (
              <span key={i}>{i ? "缺少试聊图" : "缺少封面"}</span>
            ),
          )}
        </div>
        <strong>{copy?.copyTitle || p.title}</strong>
        <p>{copy?.copyBody}</p>
        <Source episode={episode} task={byKey.get(episodeKey(p))} material={info?.material} />
        {info?.report && (
          <p>
            AI 质检 {info.report.score} 分 · {info.report.why}
          </p>
        )}
        {info?.rework && <p>返工稿 · 原意见　{b.returned.find((r) => r.packId === info.sourceId)?.reason}</p>}
        {p.status === "RETURNED" && <p>退回意见　{b.returned.find((r) => r.packId === p.id)?.reason}</p>}
        <div className="batch-actions">
          {p.status !== "RETURNED" && (
            <button disabled={blocked} onClick={() => open(p)}>
              修改
            </button>
          )}
          {b.children.some((j) => j.sourceId === p.id) ? (
            <span>
              已发起返工 ·{" "}
              {b.children.find((j) => j.sourceId === p.id)?.state === "failed"
                ? "请在异常中重试"
                : "查看任务或新版"}
            </span>
          ) : (
            <button
              disabled={blocked || !models}
              onClick={() =>
                void b.run([
                  {
                    source: p,
                    variant: Math.max(
                      0,
                      variants.findIndex((v) => v.angle === info?.angle),
                    ),
                    group: info?.group ?? p.workTitle,
                  },
                ])
              }
            >
              {p.status === "RETURNED" ? "按意见返工" : "重新生成"}
            </button>
          )}
          {p.status !== "RETURNED" && (
            <button disabled={blocked} onClick={() => void decide([p], "RETURNED")}>
              退回
            </button>
          )}
        </div>
      </article>
    );
  }
  const totalIssues = issues.length + b.failures.length;
  return (
    <section className="batch-desk" aria-label="批量创作">
      <h2 ref={heading} tabIndex={-1}>批量创作</h2>
      <div className="batch-actions">
        {(
          [
            ["topics", "选题", episodes.size],
            ["review", "审核", drafts.length - issues.length],
            ["issues", "异常", totalIssues],
            ["returned", "退回", returned.length],
          ] as const
        ).map(([key, title, n]) => (
          <button
            key={key}
            data-testid={"batch-" + key}
            aria-pressed={b.tab === key}
            onClick={() => b.setTab(key)}
          >
            {title} {n}
          </button>
        ))}
      </div>
      {b.offline && <p role="alert">后台队列暂不可用，正在重连。</p>}
      {Array.from(new Set(b.pending.map((j) => j.batchId)), (id) => {
        const jobs = b.pending.filter((j) => j.batchId === id);
        const active = jobs.find((j) => j.state !== "queued");
        return (
          <p role="status" key={id}>
            后台剩余 {jobs.length} 版 · {active ? (active.state === "checking" ? "质检中" : "制作中") : "等待中"}　
            {(active ?? jobs[0]).title}
            {jobs.some((j) => j.state === "queued") && (
              <button disabled={blocked} onClick={() => void b.stop(id)}>
                取消排队
              </button>
            )}
          </p>
        );
      })}
      <dialog onClose={() => setTarget([])} ref={reasonDialog} aria-label="退回意见">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!reason.trim()) return;
            if (await b.sendBack(target, reason.trim())) {
              reasonDialog.current?.close();
              check([]);
              b.setNotice("已退回 " + target.length + " 版，可在退回列表发起返工。");
            }
          }}
        >
          <label>
            退回 {target.length} 版 · 修改意见
            <textarea
              aria-label="修改意见"
              required
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {target.length > 0 && b.notice && <p role="alert">{b.notice}</p>}
          <button type="button" onClick={() => reasonDialog.current?.close()}>
            取消
          </button>
          <button disabled={blocked || !reason.trim()}>确认退回</button>
        </form>
      </dialog>
      {b.tab === "returned" && (
        <div className="batch-grid">{returned.length ? returned.map(card) : <p>暂无退回稿。</p>}</div>
      )}
      {b.notice && <p role="status">{b.notice}</p>}
      {b.tab === "topics" && (
        <>
          <div className="batch-actions">
            <button disabled={blocked || !models || (!episodes.size && !candidates.length)} onClick={plan}>
              {planning ? "正在归组…" : brief?.demo ? "演示归组" : "AI 归组推荐"}
            </button>
            {planning && (
              <button
                onClick={() => {
                  planner.current?.abort();
                  b.setNotice("已停止归组。");
                }}
              >
                停止归组
              </button>
            )}
            <button
              disabled={blocked || !groups.some((g) => g.recommend)}
              onClick={() => b.select(groups.filter((g) => g.recommend).flatMap((g) => g.keys))}
            >
              只选推荐
            </button>
            <button disabled={blocked || !pick.length} onClick={() => b.select([])}>
              清空
            </button>
          </div>
          <div className="batch-list">
            {groups.map((g) => (
              <section key={g.keys[0]}>
                <GroupCheck
                  ids={g.keys}
                  selected={pick}
                  change={b.select}
                  label={(g.recommend ? "推荐 · " : "") + g.name}
                  disabled={blocked}
                />
                <p>{g.reason}</p>
                {g.keys.map((key) => {
                  const e = episodes.get(key)!;
                  return (
                    <div className="batch-topic" key={key}>
                      <label>
                        <input
                          type="checkbox"
                          checked={pick.includes(key)}
                          disabled={blocked}
                          onChange={(ev) => b.select(toggleGroup(pick, [key], ev.target.checked))}
                        />
                        {e.workTitle} · 第 {e.episode} 集 {recent.has(key) ? "· 新入库" : ""}
                        {drafts.some((p) => episodeKey(p) === key) ? " · 已有草稿" : ""}
                      </label>
                      <Source task={byKey.get(key)} episode={e} />
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
          {!episodes.size && <p>{brief ? "暂无可制作的分集。" : "正在读取选题…"}</p>}
          <div className="batch-actions batch-generate" data-selected={pick.length > 0}>
            <strong aria-live="polite">已选 {pick.length} 集</strong>
            <select aria-label="批量创作渠道" value={channel} disabled={blocked}
              onChange={(event) => onChannel(event.target.value as Channel)}>
              {Object.entries(channelLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
            <select
              aria-label="每个选题版本数"
              value={versions}
              disabled={blocked}
              onChange={(ev) => setVersions(Number(ev.target.value))}
            >
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  每题 {n} 版
                </option>
              ))}
            </select>
            <button
              className="batch-primary"
              disabled={blocked || !models || !pick.length}
              onClick={() => {
                const jobs = pick.flatMap((id) =>
                  variants.slice(0, versions).map((_, variant) => ({
                    variant,
                    channel,
                    episode: episodes.get(id)!,
                    group: groups.find((g) => g.keys.includes(id))!.name,
                  })),
                );

                void b.run(jobs);
              }}
            >
              生成 {pick.length * versions} 版草稿
            </button>
          </div>
          <p>{channelLabels[channel]} · 逐版制作封面、试聊图和配文。审核通过后仍需人工发布。</p>
          {!!todo.length && (
            <details>
              <summary>待补资料或确认上线 · {todo.length}</summary>
              <div className="batch-list">
                {todo.map((t) => (
                  <button key={t.id} onClick={() => openTask(t.id)}>
                    {taskTitle(t)} · {b.resolved[taskKey(t)]?.error || t.reason || "查看待办"}
                  </button>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      {b.tab === "review" && (
        <>
          <p>点图放大。通过只标记定稿，退回时填写意见，返工后重新质检。</p>
          {!review.size && <p>暂无待审草稿。</p>}
          {Array.from(review, ([group, items]) => {
            const chosen = items.filter((p) => checked.includes(p.id + ":" + p.version));
            return (
              <section key={group}>
                <div className="batch-actions">
                  <GroupCheck
                    label={group}
                    disabled={blocked}
                    selected={checked}
                    change={check}
                    ids={items.map((p) => p.id + ":" + p.version)}
                  />
                  <button
                    className="batch-primary"
                    disabled={blocked || !chosen.length || !chosen.every(ready)}
                    onClick={() => void decide(chosen, "APPROVED")}
                  >
                    通过 {chosen.length} 版
                  </button>
                  <button disabled={blocked || !chosen.length} onClick={() => void decide(chosen, "RETURNED")}>
                    退回 {chosen.length} 版
                  </button>
                </div>
                <div className="batch-grid">{items.map(card)}</div>
              </section>
            );
          })}
        </>
      )}
      {b.tab === "issues" && (
        <>
          {issues.some((p) => broken(p) === "缺图") && <button onClick={() => setImages({})}>重新加载图片</button>}
          {!totalIssues && <p>暂无异常。</p>}
          {["缺图", "明显错误", "质检未通过"].map((kind) => {
            const items = issues.filter((p) => broken(p) === kind);
            return items.length ? (
              <section key={kind}>
                <h3>
                  {kind} · {items.length}
                </h3>
                <div className="batch-grid">{items.map(card)}</div>
              </section>
            ) : null;
          })}
          {!!b.failures.length && <h3>生成失败或已取消 · {b.failures.length}</h3>}
          {b.failures.map((f) => (
            <p key={f.id}>
              {f.title} · 第 {f.episode} 集 · {variants[f.variant].angle}　{f.issue || "已取消"}
              <button disabled={blocked || !models} onClick={() => void b.retry(f.id)}>
                重试此版
              </button>
            </p>
          ))}
        </>
      )}
      <dialog ref={dialog} onClick={() => dialog.current?.close()} aria-label="图片预览">
        <button>关闭</button>
        {preview && <img src={preview} alt="图文包大图" />}
      </dialog>
    </section>
  );
}
