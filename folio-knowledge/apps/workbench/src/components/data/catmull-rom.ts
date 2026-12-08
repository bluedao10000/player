/**
 * Catmull-Rom 样条重采样：稀疏数据点插值为平滑序列，
 * 让折线与 hover 光标滑动而非跳跃（Beautiful UI InsightCards 同款手法）。
 */
export type Point = { time: number; value: number };

export function resampleCatmullRom(points: Point[], perSegment = 9): Point[] {
  if (points.length < 3) return points;
  const out: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let j = 0; j < perSegment; j++) {
      const t = j / perSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const value =
        0.5 *
        (2 * p1.value +
          (-p0.value + p2.value) * t +
          (2 * p0.value - 5 * p1.value + 4 * p2.value - p3.value) * t2 +
          (-p0.value + 3 * p1.value - 3 * p2.value + p3.value) * t3);
      out.push({
        time: p1.time + (p2.time - p1.time) * t,
        value,
      });
    }
  }
  out.push(points[points.length - 1]);
  return out;
}
