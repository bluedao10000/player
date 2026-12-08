import { useEffect, useRef, useState } from "react";

/**
 * stage 时序链：按 durations 依次推进 stage（0 → durations.length），
 * 每个 duration 是该 stage 停留的毫秒数。reduced-motion 下立即到达终态。
 *
 * 用于 ThinkingState / LoadingState 等多阶段过程组件。
 */
export function useSequence(
  durations: number[],
  options?: { active?: boolean; reducedMotion?: boolean },
): number {
  const { active = true, reducedMotion = false } = options ?? {};
  const [stage, setStage] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!active) return;
    if (reducedMotion) {
      setStage(durations.length);
      return;
    }
    setStage(0);
    let current = 0;
    const tick = () => {
      if (current >= durations.length) return;
      timer.current = setTimeout(() => {
        current += 1;
        setStage(current);
        tick();
      }, durations[current]);
    };
    tick();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // durations 视为静态配置，不做深比较
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, reducedMotion]);

  return stage;
}
