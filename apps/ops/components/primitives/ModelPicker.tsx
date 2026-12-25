"use client";

import { NavArrowDown, RefreshDouble } from "iconoir-react";
import { useEffect, useState } from "react";
import { modelCatalog, modelSelection, type ModelCatalog, type ModelSelection } from "@/src/contracts/model-selection";

const storage = "folio-ops:magpie-models";

export function useModels() {
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [selection, setSelection] = useState<ModelSelection>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(revision ? "/api/models?refresh=1" : "/api/models", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) throw new Error();
        const next = modelCatalog.parse(await response.json());
        if (controller.signal.aborted) return;
        let saved: ModelSelection | undefined;
        try { saved = modelSelection.safeParse(JSON.parse(localStorage.getItem(storage) || "null")).data; } catch {}
        const value = { ...next.defaults };
        for (const kind of ["text", "image"] as const) {
          if (saved && next[kind].some(m => m.id === saved?.[kind])) value[kind] = saved[kind];
        }
        setNotice(saved && (value.text !== saved.text || value.image !== saved.image) ? "原模型不可用，已恢复可用选项" : "");
        setCatalog(next);
        setSelection(value);
      } catch {
        if (!controller.signal.aborted) setError("无法读取模型");
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  function pick(kind: keyof ModelSelection, id: string) {
    if (!selection || !catalog?.[kind].some(m => m.id === id)) return;
    const next = { ...selection, [kind]: id };
    setSelection(next);
    setNotice("");
    try { localStorage.setItem(storage, JSON.stringify(next)); } catch {}
  }
  function reload() {
    setSelection(undefined);
    setCatalog(undefined);
    setError("");
    setNotice("");
    setRevision(n => n + 1);
  }
  const label = catalog && selection ? (["text", "image"] as const).map(kind =>
    catalog[kind].find(m => m.id === selection[kind])?.label).join(" · ") : error || "正在读取模型";
  return { catalog, selection, label, pick, error, notice, reload };
}

export type Models = ReturnType<typeof useModels>;

export function ModelPicker({ models, busy, textOnly }: { models: Models; busy: boolean; textOnly?: boolean }) {
  const { catalog, selection, error, notice, pick, reload } = models;
  if (!catalog || !selection) return error
    ? <button className="ops-model-retry" type="button" onClick={reload}>{error} · 重试</button>
    : <span className="ops-model-status" role="status">正在读取模型…</span>;
  return <div className="ops-models" role="group" aria-label="Magpie 模型">
    {(["text", "image"] as const).map(kind => {
      if (textOnly && kind === "image") return null;
      const title = kind === "text" ? "文本" : "图片";
      return <label key={kind} className="ops-model-field" title={selection[kind]}>
        <span>{title}</span>
        <select data-testid={kind + "-model"} aria-label={title + "模型"} value={selection[kind]}
          disabled={busy} onChange={event => pick(kind, event.target.value)}>
          {catalog[kind].map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        <NavArrowDown width={12} height={12} aria-hidden="true" />
      </label>;
    })}
    <button type="button" disabled={busy} className="ops-model-refresh" onClick={reload}
      title="刷新模型列表" aria-label="刷新模型列表"><RefreshDouble width={14} height={14} /></button>
    {notice && <span role="status" className="ops-model-status">{notice}</span>}
  </div>;
}
