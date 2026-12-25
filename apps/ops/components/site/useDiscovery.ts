"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Board, EditorialState, Task } from "@/src/contracts/discovery";
import type { Episode } from "@/src/contracts/ops-types";
import type { DraftSuggestion, EditorAction } from "@/src/server/editor/schema";

export type Preview = { opening: string; introduction?: string; answer?: string };
export type DiscoveryBoard = Board & { actor?: string; selected?: Task };
export interface EditorResult {
  task?: Task;
  state?: EditorialState;
  episode?: Episode;
  preview?: Preview;
  suggestion?: DraftSuggestion;
}
export type EditCommand = EditorAction extends infer Action
  ? Action extends EditorAction ? Omit<Action, "id" | "version"> : never
  : never;

export class DiscoveryRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function discoveryResponse<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new DiscoveryRequestError(response.status,
    typeof result?.error === "string" ? result.error : "剧集待办暂不可用，请重试");
  return result as T;
}

export async function editDiscovery(task: Task, command: EditCommand, signal?: AbortSignal) {
  const response = await fetch("/api/discovery", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...command, id: task.id, version: task.version }), signal,
  });
  return discoveryResponse<EditorResult>(response);
}

export function useDiscovery() {
  const [id, setId] = useState<string>();
  const [board, setBoard] = useState<DiscoveryBoard>();
  const [issue, setIssue] = useState("");
  const pending = useRef<AbortController | null>(null);

  const refresh = useCallback(async (selected?: string) => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setIssue("");
    try {
      const response = await fetch("/api/discovery" + (selected ? "?task=" + encodeURIComponent(selected) : ""), {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]), cache: "no-store",
      });
      const result = await discoveryResponse<DiscoveryBoard>(response);
      if (pending.current === request) setBoard(current => {
        if (!current || current.mode !== result.mode) return result;
        const remembered = new Map(current.tasks.map(task => [task.id, task]));
        if (current.selected) remembered.set(current.selected.id, current.selected);
        const newest = (task: Task) => {
          const existing = remembered.get(task.id);
          return existing && existing.version > task.version ? existing : task;
        };
        return { ...result, tasks: result.tasks.map(newest), selected: result.selected && newest(result.selected) };
      });
      return result;
    } catch (error) {
      if (!request.signal.aborted) {
        setIssue(error instanceof DiscoveryRequestError ? error.message : "剧集待办暂不可用，请重试");
      }
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, []);

  const open = useCallback((selected?: string) => {
    const url = new URL(window.location.href);
    if ((url.searchParams.get("task") ?? undefined) !== selected) {
      if (selected) url.searchParams.set("task", selected);
      else url.searchParams.delete("task");
      window.history.pushState(null, "", url);
    }
    setId(selected);
    void refresh(selected);
  }, [refresh]);

  useEffect(() => {
    const read = () => {
      const next = new URL(window.location.href).searchParams.get("task") || undefined;
      setId(next);
      void refresh(next);
    };
    read();
    window.addEventListener("popstate", read);
    return () => {
      window.removeEventListener("popstate", read);
      pending.current?.abort();
    };
  }, [refresh]);

  const setTask = useCallback((task: Task) => {
    const update = (item: Task) => item.id === task.id && item.version <= task.version ? task : item;
    setBoard(current => current && ({
      ...current, selected: current.selected && update(current.selected),
      tasks: current.tasks.map(update),
    }));
  }, []);

  const task = board?.selected?.id === id ? board?.selected : board?.tasks.find(item => item.id === id);
  return { board, issue, id, task, open, setTask, refresh };
}
