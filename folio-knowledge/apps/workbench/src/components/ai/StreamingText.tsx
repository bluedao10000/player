import { useEffect, useMemo, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import styles from "./StreamingText.module.css";

export type CitationRef = {
  id: string;
  label: string;
  source?: string;
};

export type StreamToken = { t: string } | { cite: CitationRef };

export type StreamingTextProps = {
  /** 词级 token 序列；{ cite } 渲染为行内引用 chip */
  tokens: StreamToken[];
  /** 每个词的揭示间隔（Beautiful UI 节奏：55ms） */
  wordMs?: number;
  /** 是否开始/继续流式 */
  active?: boolean;
  /** 流式落定后触发一次（编排钩子：artifact 进场依赖它） */
  onDone?: () => void;
  /** 落定后展示的 follow-up 建议（stagger 90ms 淡入） */
  followUps?: string[];
  onFollowUp?: (text: string) => void;
  /** 测试/演示用：直接揭示前 N 个 token，不走计时器 */
  revealCount?: number;
  showCaret?: boolean;
  className?: string;
};

/**
 * StreamingText —— AI 流式回答。
 * 交互深度对标 Beautiful UI：词级 reveal、最新 token 模糊前缘（blur+mask）、
 * caret 流式实心 / 落定闪烁、引用 chip pop-in、follow-up stagger 淡入。
 */
export function StreamingText({
  tokens,
  wordMs = 55,
  active = true,
  onDone,
  followUps,
  onFollowUp,
  revealCount,
  showCaret = true,
  className,
}: StreamingTextProps) {
  const reducedMotion = useReducedMotion();
  const [count, setCount] = useState(() => revealCount ?? 0);
  const doneRef = useRef(false);

  const total = tokens.length;
  const done = count >= total;

  // 受控 reveal（测试场景）优先；否则计时器驱动
  useEffect(() => {
    if (revealCount != null) {
      setCount(Math.min(revealCount, total));
      return;
    }
    if (!active) return;
    if (reducedMotion) {
      setCount(total);
      return;
    }
    setCount(0);
    const timer = setInterval(() => {
      setCount((c) => {
        if (c + 1 >= total) {
          clearInterval(timer);
          return total;
        }
        return c + 1;
      });
    }, wordMs);
    return () => clearInterval(timer);
  }, [active, reducedMotion, revealCount, total, wordMs]);

  useEffect(() => {
    if (done && !doneRef.current) {
      doneRef.current = true;
      onDone?.();
    }
    if (!done) doneRef.current = false;
  }, [done, onDone]);

  const visible = useMemo(() => tokens.slice(0, count), [tokens, count]);

  return (
    <div className={cx(styles.root, className)} data-state={done ? "done" : "streaming"}>
      <p className={styles.text}>
        {visible.map((token, i) => {
          const isTail = !done && i === visible.length - 1;
          if ("cite" in token) {
            return (
              <CitationChip key={i} cite={token.cite} />
            );
          }
          return (
            <span key={i} className={cx(isTail && "folio-stream-tail")}>
              {token.t}
            </span>
          );
        })}
        {showCaret && (
          <span
            aria-hidden
            className={cx(styles.caret, done && "folio-anim-caret-blink")}
          />
        )}
      </p>
      {done && followUps && followUps.length > 0 && (
        <div className={styles.followUps}>
          {followUps.map((f, i) => (
            <button
              key={f}
              type="button"
              className={`folio-anim-fade-up ${styles.followUp}`}
              style={{ animationDelay: `${i * 90}ms` }}
              onClick={() => onFollowUp?.(f)}
            >
              {f}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CitationChip({ cite }: { cite: CitationRef }) {
  return (
    <button
      type="button"
      className={`folio-anim-pop-in ${styles.citation}`}
      title={cite.source ?? cite.label}
      data-citation-id={cite.id}
    >
      {cite.label}
    </button>
  );
}
