import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import { ThinkingState, type ThinkingStep } from "../ai/ThinkingState";
import { StreamingText, type StreamToken } from "../ai/StreamingText";
import styles from "./ArtifactSequence.module.css";

/** 可编排的段落：思考 / 流式文字 / artifact / 审批挂起 / follow-up */
export type SequenceSegment =
  | {
      kind: "thinking";
      steps: ThinkingStep[];
      durations?: number[];
      title?: string;
      settledTitle?: string;
    }
  | { kind: "text"; tokens: StreamToken[]; wordMs?: number }
  | { kind: "artifact"; node: ReactNode }
  | {
      kind: "approval";
      /** 渲染审批卡；decide() 由卡片回调触发（如 ApprovalCard 的 onComplete） */
      render: (decide: (approved: boolean) => void) => ReactNode;
      /** 决策后回写到消息流的节点（替换审批卡原位显示，如结果 pill） */
      resolvedNode?: (approved: boolean) => ReactNode;
      /** 测试用：强制已决策态 */
      forceDecided?: boolean;
    }
  | { kind: "followUps"; items: string[]; onPick?: (text: string) => void };

export type ArtifactSequenceProps = {
  segments: SequenceSegment[];
  /** 思考落定到开始说话之间的节拍（Reply 模式，默认 500ms） */
  beat?: number;
  /** 段落间揭示间隔（artifact 逐项 stagger，默认 160ms） */
  stagger?: number;
  /** 为 false 时冻结在首段（中断/挂起） */
  active?: boolean;
  /** 全部段落落定后触发一次 */
  onDone?: () => void;
  /** 测试用：强制当前段落位置（之前的段落呈现终态，之后的隐藏） */
  forceProgress?: number;
  /** 测试用：当前 text 段直接揭示的 token 数 */
  revealCount?: number;
  className?: string;
};

/**
 * ArtifactSequence —— composition 层的编排引擎。
 * 统一 Beautiful UI 的 Reply 节奏：
 *   thinking 落定 →(beat)→ text 流式 →(stagger)→ artifact 逐项 fade-up 450ms → follow-up。
 * 页面不应自行编排这套时序；AgentMessage / ApprovalFlow 都是它的消费者。
 */
export function ArtifactSequence({
  segments,
  beat = 500,
  stagger = 160,
  active = true,
  onDone,
  forceProgress,
  revealCount,
  className,
}: ArtifactSequenceProps) {
  const reduced = useReducedMotion();
  const forced = forceProgress !== undefined;
  const [index, setIndex] = useState(forceProgress ?? 0);
  const [done, setDone] = useState(false);
  const doneRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** approval 段的决策结果（挂起恢复协议：decide 后 480ms 恢复播放） */
  const [decision, setDecision] = useState<boolean | null>(null);

  const current = forced ? forceProgress : index;

  const fireDone = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    setDone(true);
    onDone?.();
  };

  /** 从 from 段前进到 from+1 段；from 已是最后一段则完结 */
  const advance = (from: number, delayOverride?: number) => {
    if (forced) return;
    if (from >= segments.length - 1) {
      fireDone();
      return;
    }
    const kind = segments[from].kind;
    const delay =
      delayOverride ?? (reduced ? 0 : kind === "thinking" ? beat : stagger);
    timer.current = setTimeout(() => setIndex(from + 1), delay);
  };

  /** approval 段决策：记录结果（回写）→ 480ms 后恢复播放 */
  const decide = (from: number) => (approved: boolean) => {
    if (forced || decision !== null) return;
    setDecision(approved);
    advance(from, reduced ? 0 : 480);
  };

  // artifact 段成为当前段后，停留一个 stagger 再自动前进
  useEffect(() => {
    if (forced || !active || done) return;
    const seg = segments[index];
    if (!seg) return;
    if (seg.kind === "artifact") {
      timer.current = setTimeout(
        () => advance(index),
        reduced ? 0 : stagger,
      );
      return () => {
        if (timer.current) clearTimeout(timer.current);
      };
    }
    if (seg.kind === "followUps") {
      fireDone();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, active, forced, done, segments, reduced, stagger]);

  // active 置 false（中断）时清掉待执行的前进
  useEffect(() => {
    if (!active && timer.current) clearTimeout(timer.current);
  }, [active]);

  return (
    <div
      className={cx(styles.root, className)}
      data-progress={current}
      data-done={done || (forced && current >= segments.length - 1) || undefined}
    >
      {segments.slice(0, current + 1).map((seg, i) => {
        const isCurrent = i === current;

        switch (seg.kind) {
          case "thinking":
            return (
              <div key={i} className={styles.thinking}>
                <ThinkingState
                  steps={seg.steps}
                  durations={seg.durations}
                  title={seg.title}
                  settledTitle={seg.settledTitle ?? "思考完成"}
                  active={active && isCurrent && !forced}
                  forceStage={forced ? (isCurrent ? 2 : 99) : undefined}
                  onSettled={() => advance(i)}
                />
              </div>
            );
          case "text":
            return (
              <StreamingText
                key={i}
                tokens={seg.tokens}
                wordMs={seg.wordMs}
                active={active && isCurrent && !forced}
                revealCount={forced ? (isCurrent ? revealCount : undefined) ?? seg.tokens.length : undefined}
                onDone={() => advance(i)}
                showCaret={
                  isCurrent &&
                  !done &&
                  (!forced ||
                    (revealCount !== undefined &&
                      revealCount < seg.tokens.length))
                }
              />
            );
          case "artifact":
            return (
              <div
                key={i}
                className={`folio-anim-fade-up ${styles.artifact}`}
                style={reduced ? undefined : { animationDuration: "450ms" }}
              >
                {seg.node}
              </div>
            );
          case "approval": {
            // 已决策（或测试强制）：原位回写 resolvedNode；否则渲染审批卡挂起等待
            const settled = seg.forceDecided ?? decision;
            if (settled !== null && seg.resolvedNode) {
              return (
                <div
                  key={i}
                  className={`folio-anim-pop-in ${styles.approvalResult}`}
                >
                  {seg.resolvedNode(settled)}
                </div>
              );
            }
            return (
              <div key={i} className={styles.approval}>
                {seg.render(decide(i))}
              </div>
            );
          }
          case "followUps":
            return (
              <div key={i} className={styles.followUps}>
                {seg.items.map((f, j) => (
                  <button
                    key={f}
                    type="button"
                    className={`folio-anim-fade-up ${styles.followUp}`}
                    style={reduced ? undefined : { animationDelay: `${j * 90}ms` }}
                    onClick={() => seg.onPick?.(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
            );
        }
      })}
    </div>
  );
}
