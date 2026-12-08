import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/ui";
import {
  Check,
  ChevronRight,
  Database,
  FileText,
  Globe,
  Loader2,
  Search,
  Terminal,
  X,
} from "lucide-react";
import { cx } from "../../lib/cx";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import styles from "./ToolCall.module.css";

export type ToolFileChange = {
  path: string;
  additions: number;
  deletions: number;
  /** diff 片段（预览卡内容） */
  diff?: string;
};

export type ToolCallItem = {
  id: string;
  /** 工具标识，决定图标（search/database/web/file/terminal…） */
  tool: string;
  label: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  /** 展开详情（输入/输出摘要） */
  detail?: ReactNode;
  /** 变更文件（hover 显示 diff 预览卡） */
  files?: ToolFileChange[];
};

export type ToolCallProps = {
  items: ToolCallItem[];
  /** 步骤逐个 reveal 的间隔（Beautiful UI 节奏：700ms） */
  stepMs?: number;
  active?: boolean;
  /** 全部揭示完触发一次 */
  onAllRevealed?: () => void;
  /** 测试用：直接揭示前 N 步 */
  revealCount?: number;
  className?: string;
};

const TOOL_ICONS: Record<string, typeof Search> = {
  search: Search,
  database: Database,
  web: Globe,
  file: FileText,
  terminal: Terminal,
};

/**
 * ToolCall —— AI 工具执行序列。
 * 对标 Beautiful UI ToolChips：步骤 700ms 逐个 reveal、行 hover 图标↔chevron 互换、
 * 详情 grid-rows 0fr↔1fr 展开（border-l 树线缩进）、文件 chip 的 diff 预览卡
 * 用 portal 渲染避免被 animated 祖先重定义 fixed 坐标系。
 */
export function ToolCall({
  items,
  stepMs = 700,
  active = true,
  onAllRevealed,
  revealCount,
  className,
}: ToolCallProps) {
  const reducedMotion = useReducedMotion();
  const [count, setCount] = useState(() => revealCount ?? (reducedMotion ? items.length : 0));
  const [openId, setOpenId] = useState<string | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    if (revealCount != null) {
      setCount(Math.min(revealCount, items.length));
      return;
    }
    if (!active) return;
    if (reducedMotion) {
      setCount(items.length);
      return;
    }
    setCount(0);
    const timer = setInterval(() => {
      setCount((c) => {
        if (c + 1 >= items.length) {
          clearInterval(timer);
          return items.length;
        }
        return c + 1;
      });
    }, stepMs);
    return () => clearInterval(timer);
  }, [active, items.length, reducedMotion, revealCount, stepMs]);

  useEffect(() => {
    if (count >= items.length && !doneRef.current) {
      doneRef.current = true;
      onAllRevealed?.();
    }
    if (count < items.length) doneRef.current = false;
  }, [count, items.length, onAllRevealed]);

  return (
    <div className={cx(styles.root, className)}>
      {items.slice(0, count).map((item) => (
        <ToolRow
          key={item.id}
          item={item}
          open={openId === item.id}
          onToggle={() => setOpenId((v) => (v === item.id ? null : item.id))}
        />
      ))}
    </div>
  );
}

function ToolRow({
  item,
  open,
  onToggle,
}: {
  item: ToolCallItem;
  open: boolean;
  onToggle: () => void;
}) {
  const Icon = TOOL_ICONS[item.tool] ?? Terminal;
  const expandable = Boolean(item.detail || item.files?.length);

  return (
    <div className={styles.row} data-status={item.status} data-open={open || undefined}>
      <button
        type="button"
        className={styles.rowHead}
        onClick={expandable ? onToggle : undefined}
        aria-expanded={expandable ? open : undefined}
        data-glide-item
      >
        <span className={styles.toolIconWrap}>
          <span className={styles.toolIcon}>
            <Icon size={13} aria-hidden />
          </span>
          {expandable && (
            <ChevronRight
              size={13}
              aria-hidden
              className={styles.rowChevron}
              data-open={open || undefined}
            />
          )}
        </span>
        <span className={styles.toolLabel}>{item.label}</span>
        <span className={styles.rowMeta}>
          {item.durationMs != null && (
            <code className={styles.duration}>
              {(item.durationMs / 1000).toFixed(1)}s
            </code>
          )}
          <span className={styles.statusIcon} data-status={item.status}>
            {item.status === "running" && (
              <Loader2 size={13} className="folio-anim-spin" aria-hidden />
            )}
            {item.status === "done" && <Check size={13} aria-hidden />}
            {item.status === "error" && <X size={13} aria-hidden />}
          </span>
        </span>
      </button>

      <div className={styles.detail} data-open={open || undefined}>
        <div className={styles.detailInner}>
          <div className={styles.detailBody}>
            {item.detail && <div className={styles.detailText}>{item.detail}</div>}
            {item.files && item.files.length > 0 && (
              <div className={styles.files}>
                {item.files.map((f) => (
                  <FileChip key={f.path} file={f} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 文件 chip + diff 预览卡（ui-sdk HoverCard：自动定位/翻转、hover 桥接、Esc 关闭） */
function FileChip({ file }: { file: ToolFileChange }) {
  return (
    <HoverCard delay={0} closeDelay={120}>
      <HoverCardTrigger
        render={(props) => (
          <button {...props} type="button" className={styles.fileChip}>
            <FileText size={12} aria-hidden />
            <span className={styles.filePath}>{file.path}</span>
            <span className={styles.fileStat} data-kind="add">
              +{file.additions}
            </span>
            <span className={styles.fileStat} data-kind="del">
              −{file.deletions}
            </span>
          </button>
        )}
      />
      <HoverCardContent
        side="bottom"
        align="start"
        sideOffset={8}
        className={`folio-anim-pop-in ${styles.diffCard}`}
      >
        <div className={styles.diffHead}>
          <span className={styles.filePath}>{file.path}</span>
          <span className={styles.fileStat} data-kind="add">
            +{file.additions}
          </span>
          <span className={styles.fileStat} data-kind="del">
            −{file.deletions}
          </span>
        </div>
        {file.diff && <pre className={styles.diffBody}>{file.diff}</pre>}
      </HoverCardContent>
    </HoverCard>
  );
}
