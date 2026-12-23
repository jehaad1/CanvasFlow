/** The browser can close an IndexedDB connection under the page (site data cleared, iOS dropping it in the background): saves must go on. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { indexedDBAdapter } from '../../src/dom'

function fakeIndexedDB() {
  const data = new Map<string, unknown>()
  const connections: { closed: boolean }[] = []
  let broken: Error | null = null
  const connect = () => {
    const c = { closed: false }
    connections.push(c)
    return {
      close: () => void (c.closed = true),
      transaction: () => {
        if (broken) throw broken
        if (c.closed) throw Object.assign(new Error('The database connection is closing.'), { name: 'InvalidStateError' })
        const t: Record<string, unknown> = {}
        const run = (fn: () => unknown) => {
          const req = { result: undefined as unknown }
          queueMicrotask(() => {
            req.result = fn()
            ;(t.oncomplete as () => void)?.()
          })
          return req
        }
        t.objectStore = () => ({ get: (k: string) => run(() => data.get(k)), put: (v: unknown, k: string) => run(() => void data.set(k, v)), delete: (k: string) => run(() => void data.delete(k)) })
        return t
      },
    }
  }
  return {
    connections,
    breakWith: (e: Error) => void (broken = e),
    open: () => {
      const req: Record<string, unknown> = {}
      queueMicrotask(() => {
        req.result = connect()
        ;(req.onsuccess as () => void)?.()
      })
      return req
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('indexedDB adapter', () => {
  it('opens a new connection when the browser closed the one it had, once for saves made together', async () => {
    const idb = fakeIndexedDB()
    vi.stubGlobal('indexedDB', idb)
    const a = indexedDBAdapter('db')
    await a.set('k', 'one')
    idb.connections[0]!.closed = true
    await Promise.all([a.set('k', 'two'), a.set('j', 'three')])
    expect(await a.get('k')).toBe('two')
    expect(await a.get('j')).toBe('three')
    expect(idb.connections).toHaveLength(2)
  })

  it('any other failure is still reported, without trying again', async () => {
    const idb = fakeIndexedDB()
    vi.stubGlobal('indexedDB', idb)
    const a = indexedDBAdapter('db')
    await a.set('k', 'one')
    idb.breakWith(Object.assign(new Error('no such store'), { name: 'NotFoundError' }))
    await expect(a.set('k', 'two')).rejects.toThrow('no such store')
    expect(idb.connections).toHaveLength(1)
  })
})
