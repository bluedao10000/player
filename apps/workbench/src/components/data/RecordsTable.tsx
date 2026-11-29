import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cx } from "../../lib/cx";
import styles from "./RecordsTable.module.css";

export type TableColumn<Row> = {
  key: string;
  title: ReactNode;
  align?: "left" | "right";
  width?: string;
  mono?: boolean;
  sortable?: boolean;
  render?: (row: Row) => ReactNode;
  sortValue?: (row: Row) => string | number;
};

export type RecordsTableProps<Row> = {
  columns: TableColumn<Row>[];
  rows: Row[];
  keyOf: (row: Row) => string;
  selectable?: boolean;
  /** 选中集合变化（批量操作条依赖） */
  onSelectionChange?: (keys: string[]) => void;
  /** 行点击（打开详情等；与 selectable 互斥，selectable 优先） */
  onRowClick?: (row: Row) => void;
  /** 批量操作条内容（选中 >0 时渲染在表上方） */
  batchActions?: (keys: string[]) => ReactNode;
  emptyState?: ReactNode;
  loading?: boolean;
  /** 测试用：预选中的 key */
  initialSelected?: string[];
  /** 测试用：初始排序 */
  initialSort?: { key: string; dir: "asc" | "desc" };
  className?: string;
};

/**
 * RecordsTable —— 数据记录表格。
 * 对标 Beautiful UI：密度（10/12 cell）、hairline 行分隔、行 hover、
 * 排序箭头语义、tag color-mix 派生、mono tabular 数字、选中批量操作条。
 */
export function RecordsTable<Row>({
  columns,
  rows,
  keyOf,
  selectable,
  onSelectionChange,
  onRowClick,
  batchActions,
  emptyState,
  loading,
  initialSelected,
  initialSort,
  className,
}: RecordsTableProps<Row>) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialSelected),
  );
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(
    initialSort ?? null,
  );

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const val =
      col.sortValue ??
      ((r: Row) => {
        const v = (r as Record<string, unknown>)[col.key];
        return typeof v === "number" ? v : String(v ?? "");
      });
    return [...rows].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const cmp =
        typeof va === "number" && typeof vb === "number"
          ? va - vb
          : String(va).localeCompare(String(vb), "zh-CN");
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [rows, sort, columns]);

  const toggleSort = (key: string) => {
    setSort((s) =>
      s?.key !== key
        ? { key, dir: "asc" }
        : s.dir === "asc"
          ? { key, dir: "desc" }
          : null,
    );
  };

  const toggleRow = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      onSelectionChange?.([...next]);
      return next;
    });
  };

  const allSelected = rows.length > 0 && selected.size === rows.length;
  const toggleAll = () => {
    setSelected(() => {
      const next = new Set<string>(allSelected ? [] : rows.map(keyOf));
      onSelectionChange?.([...next]);
      return next;
    });
  };

  return (
    <div className={cx(styles.root, className)}>
      {selectable && selected.size > 0 && (
        <div className={`folio-anim-fade-in ${styles.batchBar}`}>
          <span className={styles.batchCount}>
            已选 <b className="folio-tabular">{selected.size}</b> 项
          </span>
          <span className={styles.batchActions}>
            {batchActions?.([...selected])}
          </span>
          <button
            type="button"
            className={styles.batchClear}
            onClick={() => {
              setSelected(new Set());
              onSelectionChange?.([]);
            }}
          >
            清除
          </button>
        </div>
      )}
      <div className={styles.scroller}>
        <table className={styles.table}>
          <thead>
            <tr>
              {selectable && (
                <th className={styles.checkCell}>
                  <input
                    type="checkbox"
                    aria-label="全选"
                    checked={allSelected}
                    onChange={toggleAll}
                  />
                </th>
              )}
              {columns.map((col) => (
                <th
                  key={col.key}
                  style={{ width: col.width }}
                  data-align={col.align}
                  aria-sort={
                    sort?.key === col.key
                      ? sort.dir === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                >
                  {col.sortable ? (
                    <button
                      type="button"
                      className={styles.sortBtn}
                      onClick={() => toggleSort(col.key)}
                    >
                      {col.title}
                      <span className={styles.sortIcon}>
                        {sort?.key !== col.key ? (
                          <ArrowUpDown size={11} aria-hidden />
                        ) : sort.dir === "asc" ? (
                          <ArrowUp size={11} aria-hidden />
                        ) : (
                          <ArrowDown size={11} aria-hidden />
                        )}
                      </span>
                    </button>
                  ) : (
                    col.title
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading &&
              Array.from({ length: 5 }, (_, i) => (
                <tr key={`skel-${i}`} aria-hidden>
                  {selectable && <td className={styles.checkCell} />}
                  {columns.map((col) => (
                    <td key={col.key}>
                      <span
                        className={`folio-anim-records-pulse ${styles.skeleton}`}
                        style={{ width: `${45 + ((i * 13 + col.key.length * 7) % 40)}%` }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            {!loading &&
              sorted.map((row) => {
                const key = keyOf(row);
                const isSelected = selected.has(key);
                return (
                  <tr
                    key={key}
                    data-selected={isSelected || undefined}
                    data-clickable={!selectable && onRowClick ? true : undefined}
                    onClick={
                      selectable
                        ? () => toggleRow(key)
                        : onRowClick
                          ? () => onRowClick(row)
                          : undefined
                    }
                  >
                    {selectable && (
                      <td className={styles.checkCell}>
                        <input
                          type="checkbox"
                          aria-label={`选择 ${key}`}
                          checked={isSelected}
                          onChange={() => toggleRow(key)}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </td>
                    )}
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        data-align={col.align}
                        className={cx(col.mono && styles.mono)}
                      >
                        {col.render
                          ? col.render(row)
                          : String(
                              (row as Record<string, unknown>)[col.key] ?? "",
                            )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            {!loading && sorted.length === 0 && (
              <tr>
                <td
                  colSpan={columns.length + (selectable ? 1 : 0)}
                  className={styles.empty}
                >
                  {emptyState ?? "暂无数据"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Tag：单一 --folio-tag-base + color-mix 派生文字/背景/边框 */
export function Tag({
  color,
  children,
}: {
  color: "accent" | "green" | "orange" | "red" | "info" | "neutral";
  children: ReactNode;
}) {
  return (
    <span className={styles.tag} data-color={color}>
      {children}
    </span>
  );
}

/** StatusPill：状态点 + 文案 */
export function StatusPill({
  status,
  children,
}: {
  status: "ok" | "warn" | "error" | "info" | "muted";
  children: ReactNode;
}) {
  return (
    <span className={styles.statusPill} data-status={status}>
      <span className={styles.statusDot} />
      {children}
    </span>
  );
}
