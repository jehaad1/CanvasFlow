export type Listener<T> = (payload: T) => void

/** Tiny typed event emitter. `on` returns an unsubscribe function. */
export class Emitter<Events extends object> {
  /** Listener → how many times it is registered: the same function added twice is dropped one registration at a time. */
  private map = new Map<keyof Events, Map<Listener<never>, number>>()

  on<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void {
    let set = this.map.get(event)
    if (!set) this.map.set(event, (set = new Map()))
    set.set(fn as Listener<never>, (set.get(fn as Listener<never>) ?? 0) + 1)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.off(event, fn)
    }
  }

  once<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void {
    const off = this.on(event, (p) => {
      off()
      fn(p)
    })
    return off
  }

  off<K extends keyof Events>(event: K, fn: Listener<Events[K]>): void {
    const set = this.map.get(event)
    const count = set?.get(fn as Listener<never>)
    if (!set || !count) return
    if (count > 1) set.set(fn as Listener<never>, count - 1)
    else set.delete(fn as Listener<never>)
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.map.get(event)
    if (!set || set.size === 0) return
    for (const fn of Array.from(set.keys())) {
      // A listener removed by an earlier one in this same emit must not run.
      if (!set.has(fn)) continue
      try {
        ;(fn as Listener<Events[K]>)(payload)
      } catch (err) {
        // A misbehaving listener must never break the editor.
        console.error(`[canvasflow] listener for "${String(event)}" threw`, err)
      }
    }
  }

  has(event: keyof Events): boolean {
    return (this.map.get(event)?.size ?? 0) > 0
  }

  clear(): void {
    this.map.clear()
  }
}
