import { useEffect, useRef, useState } from "react";
import { Tabs, TabsList, TabsTab } from "@/ui";
import { Liveline } from "liveline";
import { TrendingDown, TrendingUp } from "lucide-react";
import { cx } from "../../lib/cx";
import { useTheme } from "../../theme/ThemeProvider";
import { useResolvedColor } from "../../lib/use-resolved-color";
import { resampleCatmullRom, type Point } from "./catmull-rom";
import styles from "./InsightCards.module.css";

export type InsightCardData = {
  id: string;
  title: string;
  value: string;
  delta?: { value: string; direction: "up" | "down"; good?: boolean };
  /** 稀疏数据点（内部做 Catmull-Rom 重采样平滑） */
  series: Point[];
  color?: string;
  formatValue?: (v: number) => string;
  footnote?: string;
};

export type InsightCardsProps = {
  cards: InsightCardData[];
  /** 受控页签（测试用），非受控时内部切换 */
  activeIndex?: number;
  onIndexChange?: (i: number) => void;
  /** liveline 收敛速度（默认 0.08）；视觉测试传 1 使首帧即终态 */
  lerpSpeed?: number;
  className?: string;
};

/**
 * InsightCards —— 洞察卡片组（liveline 实时线图 + scrub tooltip + 模糊交叉淡切 pager）。
 * 对标 Beautiful UI：Catmull-Rom 重采样平滑、主题感知 liveline、
 * 卡片切换 250ms opacity+blur 交叉淡切。
 */
export function InsightCards({
  cards,
  activeIndex,
  onIndexChange,
  lerpSpeed,
  className,
}: InsightCardsProps) {
  const [internal, setInternal] = useState(0);
  const index = activeIndex ?? internal;
  const card = cards[index];

  // 模糊交叉淡切：out(125ms) → 换内容 → in
  const [displayed, setDisplayed] = useState(card);
  const [phase, setPhase] = useState<"in" | "out">("in");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (card.id === displayed.id) return;
    setPhase("out");
    timer.current = setTimeout(() => {
      setDisplayed(card);
      setPhase("in");
    }, 125);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [card, displayed.id]);

  const go = (i: number) => {
    onIndexChange?.(i);
    setInternal(i);
  };

  return (
    <div className={cx(styles.root, className)}>
      <div
        className={styles.cardWrap}
        style={{
          opacity: phase === "in" ? 1 : 0,
          filter: phase === "in" ? "blur(0px)" : "blur(6px)",
        }}
      >
        <InsightCard card={displayed} lerpSpeed={lerpSpeed} />
      </div>
      {cards.length > 1 && (
        <Tabs
          value={card.id}
          onValueChange={(v) => {
            const i = cards.findIndex((c) => c.id === v);
            if (i >= 0) go(i);
          }}
        >
          <TabsList className={styles.pager} aria-label="切换洞察">
            {cards.map((c) => (
              <TabsTab
                key={c.id}
                value={c.id}
                aria-label={c.title}
                className={styles.pagerDot}
              />
            ))}
          </TabsList>
        </Tabs>
      )}
    </div>
  );
}

export function InsightCard({
  card,
  lerpSpeed,
  className,
}: {
  card: InsightCardData;
  /** liveline 收敛速度（默认 0.08）；视觉测试传 1 使首帧即终态 */
  lerpSpeed?: number;
  className?: string;
}) {
  const { theme } = useTheme();
  const data = resampleCatmullRom(card.series);
  const last = card.series[card.series.length - 1]?.value ?? 0;
  const color = useResolvedColor(card.color ?? "var(--folio-accent)", theme);

  return (
    <div className={cx(styles.card, className)}>
      <div className={styles.head}>
        <span className={styles.title}>{card.title}</span>
        {card.delta && (
          <span
            className={styles.delta}
            data-direction={card.delta.direction}
            data-good={card.delta.good ?? true}
          >
            {card.delta.direction === "up" ? (
              <TrendingUp size={11} aria-hidden />
            ) : (
              <TrendingDown size={11} aria-hidden />
            )}
            {card.delta.value}
          </span>
        )}
      </div>
      <div className={styles.value}>{card.value}</div>
      <div className={styles.chart}>
        <Liveline
          data={data}
          value={last}
          theme={theme}
          color={color}
          window={data.length > 1 ? data[data.length - 1].time - data[0].time : 1}
          grid
          fill
          scrub
          pulse={false}
          formatValue={card.formatValue}
          lerpSpeed={lerpSpeed}
          formatTime={(t) =>
            new Date(t * 1000).toLocaleDateString("zh-CN", {
              month: "numeric",
              day: "numeric",
            })
          }
          padding={{ top: 8, bottom: 4, left: 0, right: 0 }}
        />
      </div>
      {card.footnote && <div className={styles.footnote}>{card.footnote}</div>}
    </div>
  );
}
