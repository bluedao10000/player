"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import type { ChatRequest, Episode, Pack } from "@/src/contracts/ops-types";
import type { TopicGroup } from "@/src/contracts/batch";
import { variants } from "@/src/contracts/batch";
import type { Snapshot, Job } from "@/src/contracts/queue";

export function useBatch(models: ChatRequest["models"], refresh: () => Promise<void>) {
  const [resolved, setResolved] = useState<Record<string, { episode?: Episode; error?: string }>>({});
  const [groups, setGroups] = useState<TopicGroup[]>([]);
  const [selected, select] = useState<string[]>([]);
  const [tab, setTab] = useState<"topics" | "review" | "issues" | "returned">("topics");
  const [snapshot, setSnapshot] = useState<Snapshot>({ jobs: [], returns: [] });
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);
  const [sending, setSending] = useState(false);
  const lock = useRef(false),
    seq = useRef(0),
    previous = useRef("");
  const pending = snapshot.jobs.filter((j) => ["queued", "running", "checking"].includes(j.state));
  const poll = useCallback(async () => {
    const token = ++seq.current;
    try {
      const res = await fetch("/api/batches", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw Error();
      const data: Snapshot = await res.json();
      if (token !== seq.current) return;
      setSnapshot(data);
      setOffline(false);
      const stamp = data.jobs.map((j) => j.id + j.state).join() + data.returns.map((r) => r.packId).join();
      if (previous.current !== stamp) {
        previous.current = stamp;
        await refresh();
      }
    } catch {
      if (token === seq.current) setOffline(true);
    }
  }, [refresh]);
  useEffect(() => {
    void poll();
    const timer = setInterval(poll, pending.length ? 1500 : 12000);
    return () => {
      clearInterval(timer);
      seq.current++;
    };
  }, [poll, !!pending.length]);
  async function post(command: object) {
    if (lock.current) return false;
    lock.current = true;
    setSending(true);
    try {
      const r = await fetch("/api/batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!r.ok) throw Error((await r.json()).error || "操作失败");
      setNotice("");
      await poll();
      return true;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "操作失败");
      return false;
    } finally {
      lock.current = false;
      setSending(false);
    }
  }
  async function run(jobs: Job[]) {
    if (!models || !jobs.length) return;
    if (
      await post({
        action: "enqueue",
        batchId: crypto.randomUUID(),
        models,
        jobs: jobs.map((j) =>
          j.source ? { sourceId: j.source.id, version: j.source.version, variant: j.variant, group: j.group } : j,
        ),
      })
    ) {
      select([]);
      setTab("review");
      setNotice("已加入后台队列，关闭页面不影响制作。");
    }
  }
  const meta = Object.fromEntries(snapshot.jobs.map((j) => [j.id, { ...j, angle: variants[j.variant].angle }]));
  return {
    resolved,
    setResolved,
    groups,
    setGroups,
    selected,
    select,
    tab,
    setTab,
    meta,
    notice,
    setNotice,
    run,
    sending,
    offline,
    pending,
    failures: snapshot.jobs.filter((j) => ["failed", "cancelled"].includes(j.state)),
    returned: snapshot.returns,
    children: snapshot.jobs.filter((j) => j.rework && j.state !== "cancelled"),
    stop: (batchId: string) => post({ action: "cancel", batchId }),
    retry: (id: string) => post({ action: "retry", id, models }),
    sendBack: (packs: Pack[], reason: string) =>
      post({ action: "return", items: packs.map((p) => ({ packId: p.id, version: p.version })), reason }),
  };
}
