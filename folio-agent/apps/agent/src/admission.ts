type Pool = 'scene' | 'producer' | 'count'

export function createAdmission(scenes: number, producers: number) {
  const limits = { scene: scenes, producer: producers, count: 1 }
  const active = { scene: 0, producer: 0, count: 0 }
  const idle = new Set<() => void>()
  const isIdle = () => active.scene + active.producer + active.count === 0
  return {
    tryAcquire(pool: Pool) {
      if (active[pool] >= limits[pool]) return
      active[pool]++
      let released = false
      return () => {
        if (released) return
        released = true
        active[pool]--
        if (!isIdle()) return
        for (const resolve of idle) resolve()
        idle.clear()
      }
    },
    waitForIdle() {
      return isIdle() ? Promise.resolve() : new Promise<void>(resolve => idle.add(resolve))
    },
  }
}

export type Admission = ReturnType<typeof createAdmission>
