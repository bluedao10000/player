import { useCallback, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import styles from "./GlideHighlight.module.css";
import { cx } from "../cx";

/**
 * Gliding highlight —— 菜单/列表共享的滑行高亮层。
 * 不做每行 hover 背景，而是一个绝对定位 span 在行间滑行
 * （Beautiful UI 的标志性微交互，Sidebar/Menu/Approval 复用）。
 *
 * 用法：子项带 data-glide-item 属性；组件监听容器 mouseover 定位高亮。
 */
export function GlideHighlight({
  children,
  className,
  highlightClassName,
}: {
  children: ReactNode;
  className?: string;
  highlightClassName?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 });

  const onMouseOver = useCallback((e: React.MouseEvent) => {
    const root = ref.current;
    if (!root) return;
    const item = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-glide-item]",
    );
    if (!item || !root.contains(item)) {
      setStyle((s) => ({ ...s, opacity: 0 }));
      return;
    }
    const rootBox = root.getBoundingClientRect();
    const box = item.getBoundingClientRect();
    setStyle({
      opacity: 1,
      top: box.top - rootBox.top + root.scrollTop,
      height: box.height,
    });
  }, []);

  const onMouseLeave = useCallback(() => {
    setStyle((s) => ({ ...s, opacity: 0 }));
  }, []);

  return (
    <div
      ref={ref}
      className={cx(styles.root, className)}
      onMouseOver={onMouseOver}
      onMouseLeave={onMouseLeave}
    >
      <span
        aria-hidden
        className={cx(styles.highlight, highlightClassName)}
        style={style}
      />
      {children}
    </div>
  );
}
