import { cx } from "../../lib/cx";
import styles from "./Timeline.module.css";

export type TimelineEvent = {
  id: string;
  time: string;
  title: string;
  detail?: string;
  status: "done" | "active" | "pending";
};

export type TimelineProps = {
  title?: string;
  events: TimelineEvent[];
  className?: string;
};

/**
 * Timeline —— 垂直时间轴。
 * 节点按状态着色（done=accent / active=脉冲绿点 / pending=空心），
 * 事件逐项 fade-up（90ms stagger），连接线随节点生长。
 */
export function Timeline({ title, events, className }: TimelineProps) {
  return (
    <div className={cx(styles.root, className)}>
      {title && <div className={styles.title}>{title}</div>}
      <ol className={styles.list}>
        {events.map((ev, i) => (
          <li
            key={ev.id}
            className={`folio-anim-fade-up ${styles.item}`}
            data-status={ev.status}
            style={{ animationDelay: `${i * 90}ms` }}
          >
            <span className={styles.rail} aria-hidden>
              <span className={styles.dot} />
              {i < events.length - 1 && <span className={styles.line} />}
            </span>
            <div className={styles.body}>
              <div className={styles.head}>
                <span className={styles.eventTitle}>{ev.title}</span>
                <span className={styles.time}>{ev.time}</span>
              </div>
              {ev.detail && <p className={styles.detail}>{ev.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
