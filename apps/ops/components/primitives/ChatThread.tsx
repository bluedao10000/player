"use client";

import { ArrowRight, Check, MediaImage, WarningCircle } from "iconoir-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Mode, Pack, PackChange } from "@/src/contracts/ops-types";
import type { Turn } from "../site/useOps";
import { packLabels, postLink } from "../site/ops-data";

interface ActionProps {
  packs?: ReadonlyMap<string, Pack>;
  busy?: boolean;
  onSave?(changes: PackChange[]): Promise<boolean>;
}

function PackAction({ changes, packs, busy, onSave }: ActionProps & { changes: PackChange[] }) {
  const [result, setResult] = useState("");
  const [saved, setSaved] = useState(false);
  const stale = changes.some(({ packId, version }) => {
    const pack = packs?.get(packId);
    return pack && pack.version !== version;
  });

  async function save() {
    if (busy || saved || !onSave) return;
    setResult("");
    try {
      if (await onSave(changes)) {
        setSaved(true);
        setResult("操作已保存");
      }
    } catch (error) {
      setResult(error instanceof Error ? error.message : "无法保存图文包");
    }
  }

  if (!changes.length) return null;
  return (
    <section className="ops-pack-action">
      <h3>Pi 建议的操作</h3>
      <ul>
        {changes.map(({ packId, status, externalPostUrl }) => {
          const url = postLink(externalPostUrl);
          return <li key={packId}><span>{packs?.get(packId)?.title ?? packId}</span><strong>{packLabels[status]}</strong>
            {url && <a href={url} target="_blank" rel="noreferrer" title={url}>{url}</a>}</li>;
        })}
      </ul>
      {result && <p role={saved ? "status" : "alert"}>{result}</p>}
      {!result && stale && <p role="status">图文包已有变更，请重新查询。</p>}
      <button className="ops-button ops-primary" type="button" data-testid="pack-action-apply"
        disabled={busy || saved || stale || !onSave} onClick={save}>{saved ? "已应用" : "应用操作"}</button>
    </section>
  );
}

function AgentReply({ turn, onOpen, ...actions }: ActionProps & { turn: Turn; onOpen(id: string): void }) {
  const thinking = !turn.ended && !turn.text && !turn.tools.length;
  return (
    <div className="ops-agent-reply">
      <div className="ops-agent-byline"><span className="ops-pi-avatar" aria-hidden="true">π</span><strong>Pi</strong>
        {thinking && <span className="ops-thinking">正在处理</span>}</div>
      {turn.tools.length > 0 && (
        <div className="ops-trace">
          <div className="ops-trace-heading">工具步骤 <span>{turn.tools.filter(({ phase }) => phase === "end").length} / {turn.tools.length}</span></div>
          <ul>
            {turn.tools.map((step, index) => (
              <li key={`${step.tool}:${index}`}>
                <span className="ops-trace-state" data-phase={step.phase === "start" && turn.ended ? "stopped" : step.phase}>
                  {step.phase === "end" ? <Check width={13} height={13} /> : step.phase === "error" || turn.ended ? <WarningCircle width={13} height={13} /> : <span className="ops-spinner" />}
                </span>
                <span>{step.label}</span>
                {step.phase === "error" && step.detail && <small className="ops-trace-error" role="status">{step.detail}</small>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {turn.text && <p className="ops-agent-text">{turn.text}{!turn.ended && <span className="stream-caret is-streaming" />}</p>}
      {turn.hooks && (
        <details className="ops-hooks">
          <summary>剧集钩子 · {turn.hooks.workTitle}</summary>
          <p>{turn.hooks.hook}</p>
          {turn.hooks.highlights.length > 0 && <ul>{turn.hooks.highlights.map((text, i) => <li key={i}>{text}</li>)}</ul>}
          {turn.hooks.questions.length > 0 && <p>{turn.hooks.questions.join("　")}</p>}
        </details>
      )}
      {turn.error && <p className="ops-message-error" role="alert"><WarningCircle width={16} height={16} />{turn.error}</p>}
      {turn.ended === "stopped" && <p className="ops-muted">已停止此轮。</p>}
      {turn.result && <button type="button" className="ops-chat-pack" onClick={() => onOpen(turn.result!.packId)}>
        <MediaImage width={16} height={16} /><span>{turn.result.title}</span><ArrowRight width={15} height={15} />
      </button>}
      {turn.ended === "done" && turn.actions?.map((changes, index) => <PackAction key={index} changes={changes} {...actions} />)}
    </div>
  );
}

export function ChatThread({ turns, mode, blank, onOpen, ...actions }: ActionProps & {
  turns: Turn[]; mode: Mode; blank?: ReactNode; onOpen(id: string): void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const current = turns.filter((turn) => turn.mode === mode);
  const last = current.at(-1);

  useEffect(() => {
    const area = scroll.current;
    if (stick.current && area) area.scrollTop = area.scrollHeight;
  }, [last]);

  return (
    <div ref={scroll} className="ops-thread-scroll" onScroll={(event) => {
      const el = event.currentTarget;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    }}>
      <div className="ops-thread">
        {!current.length && blank}
        {current.map((turn) => (
          <div className="ops-turn" key={turn.id}>
            <div className="ops-user-msg">{turn.selection && <blockquote>{turn.selection}</blockquote>}{turn.prompt}</div>
            <AgentReply turn={turn} onOpen={onOpen} {...actions} />
          </div>
        ))}
      </div>
    </div>
  );
}
