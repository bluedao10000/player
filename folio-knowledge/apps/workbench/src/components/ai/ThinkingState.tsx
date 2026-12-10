import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { cx } from "../../lib/cx";
import { useSequence } from "../../lib/use-sequence";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import styles from "./ThinkingState.module.css";

export type ThinkingStep = {
  id: string;
  label: string;
  detail?: ReactNode;
};

export type ThinkingStateProps = {
  steps: ThinkingStep[];
  /** 每个 stage 的停留时长（ms）。step 数 = stage 数 - 1（最后一个 stage 为 settled） */
  durations?: number[];
  active?: boolean;
  /** 思考摘要标题（工作中 shimmer 扫光） */
  title?: string;
  /** 落定后标题（如 "Thought for 6s"） */
  settledTitle?: string;
  /** 全部 stage 走完后触发一次（编排钩子） */
  onSettled?: () => void;
  /** 测试用：强制停在某 stage，不走计时器 */
  forceStage?: number;
  defaultExpanded?: boolean;
  className?: string;
};

const DEFAULT_DURATIONS = [800, 600, 1800, 2600, 1600];

/**
 * ThinkingState —— AI 思考过程。
 * 对标 Beautiful UI：stage 时序链驱动步骤逐个揭示（stagger 120ms fade-up）、
 * 工作中标题 shimmer 扫光、grid-template-rows 0fr↔1fr 展开折叠（零 JS 测量跳动）、
 * 左侧竖线实测高度过渡、自动展开窗口 + 用户手动覆盖、onSettled 编排钩子。
 */
export function ThinkingState({
  steps,
  durations = DEFAULT_DURATIONS.slice(0, steps.length + 1),
  active = true,
  title = "正在思考",
  settledTitle,
  onSettled,
  forceStage,
  defaultExpanded,
  className,
}: ThinkingStateProps) {
  const reducedMotion = useReducedMotion();
  const autoStage = useSequence(durations, {
    active: active && forceStage == null,
    reducedMotion,
  });
  const stage = forceStage ?? autoStage;

  const totalStages = durations.length;
  const settled = stage >= totalStages;
  const working = !settled;
  const visibleCount = Math.min(stage, steps.length);

  const [manualExpanded, setManualExpanded] = useState<boolean | null>(
    defaultExpanded ?? null,
  );
  const autoExpanded = stage >= 1 && !settled;
  const expanded = manualExpanded ?? autoExpanded;

  // 落定后自动折叠并触发 onSettled（一次）
  const settledRef = useRef(false);
  useEffect(() => {
    if (settled && !settledRef.current) {
      settledRef.current = true;
      onSettled?.();
    }
    if (!settled) settledRef.current = false;
  }, [settled, onSettled]);

  // 左侧竖线：实测内容高度后过渡（reduced-motion 下直接到位）
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [lineHeight, setLineHeight] = useState(0);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !expanded) return;
    setLineHeight(body.offsetHeight);
  }, [expanded, visibleCount, settled]);

  const displayTitle = settled ? (settledTitle ?? "思考完成") : title;

  return (
    <div
      className={cx(styles.root, className)}
      data-state={settled ? "settled" : "working"}
      data-expanded={expanded || undefined}
    >
      <button
        type="button"
        className={styles.header}
        aria-expanded={expanded}
        onClick={() => setManualExpanded((v) => !(v ?? autoExpanded))}
      >
        <span className={styles.headerIcon}>
          {working ? (
            <Loader2 size={14} className="folio-anim-spin" aria-hidden />
          ) : (
            <Check size={14} aria-hidden />
          )}
        </span>
        <span className={cx(styles.headerTitle, working && "folio-shimmer-text")}>
          {displayTitle}
        </span>
        <ChevronDown
          size={14}
          aria-hidden
          className={styles.chevron}
          data-expanded={expanded || undefined}
        />
      </button>

      <div className={styles.collapse} data-expanded={expanded || undefined}>
        <div className={styles.collapseInner}>
          <div className={styles.body} ref={bodyRef}>
            <span
              aria-hidden
              className={styles.line}
              style={{
                height: expanded ? lineHeight : 0,
                transition: reducedMotion ? "none" : "height 500ms var(--folio-ease-out-strong)",
              }}
            />
            <ol className={styles.steps}>
              {steps.slice(0, visibleCount).map((step, i) => (
                <li
                  key={step.id}
                  className={`folio-anim-fade-up ${styles.step}`}
                  style={
                    reducedMotion
                      ? undefined
                      : { animationDelay: `${i * 120}ms` }
                  }
                >
                  <span className={styles.stepDot} data-latest={i === visibleCount - 1 && working || undefined} />
                  <div className={styles.stepContent}>
                    <span className={styles.stepLabel}>{step.label}</span>
                    {step.detail && (
                      <div className={styles.stepDetail}>{step.detail}</div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
