import { useEffect, useRef, useState } from 'react'

/** Tracks live elapsed seconds while `running` is true and preserves settled duration on completion. */
export function useElapsedSeconds(running: boolean) {
  const startedRef = useRef<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [settledSeconds, setSettledSeconds] = useState<number | null>(null)

  useEffect(() => {
    if (running) {
      if (startedRef.current === null) startedRef.current = performance.now()
      const timer = window.setInterval(() => {
        if (startedRef.current !== null) {
          setElapsed((performance.now() - startedRef.current) / 1000)
        }
      }, 100)
      return () => window.clearInterval(timer)
    }
    if (startedRef.current !== null) {
      const total = (performance.now() - startedRef.current) / 1000
      startedRef.current = null
      if (total >= 0.3) setSettledSeconds(total)
    }
    setElapsed(0)
  }, [running])

  return { elapsed, settledSeconds }
}
