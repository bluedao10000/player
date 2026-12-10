import { useEffect, useState } from "react";

/**
 * 把 var(--folio-*) 解析为计算后的具体颜色值。
 * Canvas 类图表库（liveline）无法消费 CSS 变量，需要解析后的颜色字符串。
 * theme 变化时重新解析。
 */
export function useResolvedColor(
  color: string,
  theme: string,
): string {
  const [resolved, setResolved] = useState(color);
  useEffect(() => {
    const m = /^var\((--[a-z0-9-]+)\)$/i.exec(color.trim());
    if (!m) {
      setResolved(color);
      return;
    }
    const v = getComputedStyle(document.documentElement)
      .getPropertyValue(m[1])
      .trim();
    setResolved(v || color);
  }, [color, theme]);
  return resolved;
}
