/**
 * WorkbenchContext —— 全局 Context Manager（规格书 §8）。
 * 职责：路由参数、上下文标签（可删除）、会话持久化、agent 播放控制、
 * 决策状态变更广播、AI Context Panel 与 Evidence Drawer 的开关。
 *
 * agent 编排双模式（VITE_API_MODE，见 data/client.ts）：
 * - mock：本地脚本（agent/scripts.ts）→ AgentMessage 播放；
 * - real：POST /api/v1/agent/runs SSE（agent/stream.ts）→ 事件累积为
 *   ChatMessage.live，同样交给 AgentMessage 播放。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useTheme } from "@/theme/ThemeProvider";
import { pickScript } from "../agent/scripts";
import { streamAgentRun } from "../agent/stream";
import type { AgentStreamEvent } from "../agent/stream";
import { isMockApi } from "../data/client";
import { cancelAgentRun, workTitle} from "../data/api";
import type {
  AgentLiveState,
  ChatMessage,
  ContextScope,
  ContextTag,
  Conversation,
  EvidenceItem,
  PageId,
  RouteState,
} from "../types";

const CONV_KEY = "folio-wb-conversations";

function parseHash(): RouteState | null {
  const h = window.location.hash;
  if (!h.startsWith("#/workbench")) return null;
  const [path, qs] = h.slice(1).split("?");
  const seg = path.split("/")[2] as PageId | undefined;
  const page: PageId =
    seg && ["today", "inbox", "knowledge", "activity", "chat"].includes(seg)
      ? seg
      : "today";
  const params: Record<string, string> = {};
  new URLSearchParams(qs ?? "").forEach((v, k) => (params[k] = v));
  return { page, params };
}

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(CONV_KEY);
    if (raw) return JSON.parse(raw) as Conversation[];
  } catch {
    /* private mode */
  }
  return [];
}

export interface WorkbenchStore {
  route: RouteState;
  navigate: (page: PageId, params?: Record<string, string>) => void;

  scope: ContextScope;
  setScope: (s: ContextScope) => void;
  contextTags: ContextTag[];
  removeTag: (id: string) => void;

  panelOpen: boolean;
  togglePanel: () => void;

  evidenceItem: EvidenceItem | null;
  openEvidence: (item: EvidenceItem) => void;
  closeEvidence: () => void;

  /** 决策/数据变更版本号：订阅者据此刷新 */
  dataVersion: number;
  bumpData: () => void;

  conversations: Conversation[];
  activeConvId: string | null;
  selectConversation: (id: string) => void;
  newConversation: () => void;
  sendIntent: (text: string) => void;

  /** 正在播放的 agent 消息（AgentMessage active 开关） */
  playingId: string | null;
  playNonce: number;
  stopPlaying: () => void;
  resumePlaying: (id: string) => void;
  retryPlaying: (id: string) => void;
  markDone: (convId: string, msgId: string) => void;
}

const Ctx = createContext<WorkbenchStore | null>(null);

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const { setTheme } = useTheme();

  // 深色主题优先：仅当用户没有存储偏好时切到 dark（规格书 §1.2）
  useEffect(() => {
    try {
      if (!localStorage.getItem("folio-theme")) setTheme("dark");
    } catch {
      /* private mode */
    }
  }, [setTheme]);

  const [route, setRoute] = useState<RouteState>(
    () => parseHash() ?? { page: "today", params: {} },
  );
  useEffect(() => {
    const onHash = () => setRoute(parseHash() ?? { page: "today", params: {} });
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = useCallback(
    (page: PageId, params?: Record<string, string>) => {
      const qs = params
        ? "?" +
          Object.entries(params)
            .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
            .join("&")
        : "";
      window.location.hash = `#/workbench/${page}${qs}`;
    },
    [],
  );

  const [scope, setScope] = useState<ContextScope>("global");
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  // 页面切换时：会话保留，页面上下文刷新（规格书 §0.3-4）
  useEffect(() => setRemoved(new Set()), [route.page]);

  const contextTags = useMemo<ContextTag[]>(() => {
    const tags: ContextTag[] = [
      { id: "page", label: "页面", value: route.page, removable: false },
      { id: "scope", label: "范围", value: scope === "global" ? "全库" : scope, removable: false },
    ];
    if (route.params.work_id) {
      tags.push({
        id: "work",
        label: "作品",
        value: workTitle(route.params.work_id) ?? route.params.work_id,
        removable: true,
      });
    }
    if (route.params.decision_id)
      tags.push({ id: "decision", label: "决策", value: route.params.decision_id, removable: true });
    if (route.params.run_id)
      tags.push({ id: "run", label: "执行", value: route.params.run_id, removable: true });
    return tags.filter((t) => !removed.has(t.id));
  }, [route, scope, removed]);

  const removeTag = useCallback(
    (id: string) => setRemoved((s) => new Set(s).add(id)),
    [],
  );

  const [panelOpen, setPanelOpen] = useState(true);
  const togglePanel = useCallback(() => setPanelOpen((v) => !v), []);

  const [evidenceItem, setEvidenceItem] = useState<EvidenceItem | null>(null);
  const openEvidence = useCallback((item: EvidenceItem) => setEvidenceItem(item), []);
  const closeEvidence = useCallback(() => setEvidenceItem(null), []);

  const [dataVersion, setDataVersion] = useState(0);
  const bumpData = useCallback(() => setDataVersion((v) => v + 1), []);

  // —— 会话 ——
  const [conversations, setConversations] = useState<Conversation[]>(loadConversations);
  const [activeConvId, setActiveConvId] = useState<string | null>(
    () => loadConversations()[0]?.id ?? null,
  );
  const persistTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(persistTimer.current);
    persistTimer.current = setTimeout(() => {
      try {
        localStorage.setItem(CONV_KEY, JSON.stringify(conversations));
      } catch {
        /* private mode */
      }
    }, 300);
    return () => clearTimeout(persistTimer.current);
  }, [conversations]);

  const [playingId, setPlayingId] = useState<string | null>(null);
  const [playNonce, setPlayNonce] = useState(0);

  const newConversation = useCallback(() => {
    const conv: Conversation = {
      id: "c-" + Date.now().toString(36),
      title: "新会话",
      created_at: new Date().toISOString(),
      messages: [],
    };
    setConversations((cs) => [conv, ...cs]);
    setActiveConvId(conv.id);
  }, []);

  const selectConversation = useCallback((id: string) => setActiveConvId(id), []);

  // —— real 模式：Agent SSE 编排（事件累积 → 节流同步到会话状态） ——
  const abortRef = useRef(new Map<string, AbortController>());
  const liveCache = useRef(new Map<string, AgentLiveState>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 本地会话 id → 后端 conversation_id（run_started 事件绑定，后续对话续写） */
  const backendConvRef = useRef(new Map<string, string>());

  const flushLive = useCallback((msgId: string) => {
    const live = liveCache.current.get(msgId);
    if (!live) return;
    const snapshot: AgentLiveState = {
      thinking: [...live.thinking],
      tools: [...live.tools],
      tokens: [...live.tokens],
      artifacts: [...live.artifacts],
      followUps: [...live.followUps],
      runId: live.runId,
      error: live.error,
    };
    setConversations((cs) =>
      cs.map((c) => ({
        ...c,
        messages: c.messages.map((m) => (m.id === msgId ? { ...m, live: snapshot } : m)),
      })),
    );
  }, []);

  /** token 高频事件走 70ms 节流；其余事件立即同步 */
  const scheduleFlush = useCallback(
    (msgId: string, immediate = false) => {
      if (immediate) {
        if (flushTimer.current) {
          clearTimeout(flushTimer.current);
          flushTimer.current = null;
        }
        flushLive(msgId);
        return;
      }
      if (flushTimer.current) return;
      flushTimer.current = setTimeout(() => {
        flushTimer.current = null;
        liveCache.current.forEach((_, id) => flushLive(id));
      }, 70);
    },
    [flushLive],
  );

  const applyStreamEvent = useCallback((live: AgentLiveState, e: AgentStreamEvent) => {
    switch (e.type) {
      case "run_started":
        live.runId = e.run_id;
        break;
      case "thinking_step":
        live.thinking.push({ id: e.id, label: e.label, detail: e.detail });
        break;
      case "tool_call": {
        const tool = { id: e.id, name: e.tool, label: e.label, ok: e.status !== "error" };
        const i = live.tools.findIndex((t) => t.id === e.id);
        if (i >= 0) live.tools[i] = tool;
        else live.tools.push(tool);
        break;
      }
      case "token":
        live.tokens.push({ t: e.t });
        break;
      case "artifact":
        live.artifacts.push(e.artifact);
        break;
      case "follow_ups":
        live.followUps = e.items;
        break;
      case "error":
        live.error = e.message;
        break;
      case "done":
        break;
    }
  }, []);

  const startRealRun = useCallback(
    (convId: string, msgId: string, intent: string) => {
      const live: AgentLiveState = {
        thinking: [],
        tools: [],
        tokens: [],
        artifacts: [],
        followUps: [],
      };
      liveCache.current.set(msgId, live);
      const finish = (error?: string) => {
        if (error) live.error = error;
        scheduleFlush(msgId, true);
        liveCache.current.delete(msgId);
        abortRef.current.delete(msgId);
        setConversations((cs) =>
          cs.map((c) => ({
            ...c,
            messages: c.messages.map((m) => (m.id === msgId ? { ...m, done: true } : m)),
          })),
        );
        setPlayingId((p) => (p === msgId ? null : p));
      };
      const ctrl = streamAgentRun(
        {
          intent,
          context: { page: route.page, scope, tags: contextTags, mentions: [] },
          conversation_id: backendConvRef.current.get(convId) ?? null,
        },
        {
          onEvent: (e) => {
            if (e.type === "run_started") {
              backendConvRef.current.set(convId, e.conversation_id);
            }
            applyStreamEvent(live, e);
            scheduleFlush(msgId, e.type !== "token");
          },
          onError: (err) => finish(err.message),
          onDone: () => finish(),
        },
      );
      abortRef.current.set(msgId, ctrl);
    },
    [applyStreamEvent, route.page, scope, contextTags, scheduleFlush],
  );

  const sendIntent = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const script = isMockApi ? pickScript(trimmed) : null;
      const convId = activeConvId ?? "c-" + Date.now().toString(36);
      const userMsg: ChatMessage = {
        id: "m-" + Date.now().toString(36) + "-u",
        role: "user",
        text: trimmed,
        done: true,
      };
      const agentMsg: ChatMessage = {
        id: "m-" + Date.now().toString(36) + "-a",
        role: "agent",
        scriptId: script?.id,
        done: false,
        live: isMockApi
          ? undefined
          : { thinking: [], tools: [], tokens: [], artifacts: [], followUps: [] },
      };
      setConversations((cs) => {
        const exists = cs.some((c) => c.id === convId);
        const next: Conversation[] = exists
          ? cs
          : [
              {
                id: convId,
                title: trimmed.slice(0, 18),
                created_at: new Date().toISOString(),
                messages: [],
              },
              ...cs,
            ];
        return next.map((c) =>
          c.id === convId
            ? {
                ...c,
                title: c.messages.length === 0 ? trimmed.slice(0, 18) : c.title,
                messages: [...c.messages, userMsg, agentMsg],
              }
            : c,
        );
      });
      setActiveConvId(convId);
      setPlayingId(agentMsg.id);
      if (!isMockApi) startRealRun(convId, agentMsg.id, trimmed);
      if (route.page !== "chat") navigate("chat");
    },
    [activeConvId, route.page, navigate, startRealRun],
  );

  const stopPlaying = useCallback(() => {
    setPlayingId((p) => {
      if (p) {
        // real 模式（契约 §11.2）：先请求服务端取消上游推理，再断开 SSE
        const runId = liveCache.current.get(p)?.runId;
        if (runId && !isMockApi) cancelAgentRun(runId).catch(() => undefined);
        abortRef.current.get(p)?.abort();
      }
      return null;
    });
  }, []);
  const resumePlaying = useCallback((id: string) => setPlayingId(id), []);
  const retryPlaying = useCallback(
    (id: string) => {
      if (!isMockApi) {
        // real 模式：以同一意图重新发起编排（live 重置）
        const conv = conversations.find((c) => c.messages.some((m) => m.id === id));
        const idx = conv?.messages.findIndex((m) => m.id === id) ?? -1;
        const intent =
          conv && idx > 0
            ? [...conv.messages].slice(0, idx).reverse().find((m) => m.role === "user")?.text
            : undefined;
        if (conv && intent) startRealRun(conv.id, id, intent);
      }
      setPlayingId(id);
      setPlayNonce((n) => n + 1);
    },
    [conversations, startRealRun],
  );

  const markDone = useCallback((convId: string, msgId: string) => {
    setConversations((cs) =>
      cs.map((c) =>
        c.id === convId
          ? {
              ...c,
              messages: c.messages.map((m) =>
                m.id === msgId ? { ...m, done: true } : m,
              ),
            }
          : c,
      ),
    );
    setPlayingId((p) => (p === msgId ? null : p));
  }, []);

  const store: WorkbenchStore = {
    route,
    navigate,
    scope,
    setScope,
    contextTags,
    removeTag,
    panelOpen,
    togglePanel,
    evidenceItem,
    openEvidence,
    closeEvidence,
    dataVersion,
    bumpData,
    conversations,
    activeConvId,
    selectConversation,
    newConversation,
    sendIntent,
    playingId,
    playNonce,
    stopPlaying,
    resumePlaying,
    retryPlaying,
    markDone,
  };

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useWorkbench(): WorkbenchStore {
  const s = useContext(Ctx);
  if (!s) throw new Error("useWorkbench 必须在 WorkbenchProvider 内使用");
  return s;
}
