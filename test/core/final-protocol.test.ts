import { describe, expect, it } from 'vitest'
import { SyncDoc, toLegacyOps, toLegacyState, type SyncOp } from '../../src/core'
import type { AnyRecord, RecordsDiff } from '../../src/core'

/** mulberry32: a small seeded PRNG so a failing seed replays exactly. */
function prng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)]!,
    shuffle: <T>(xs: T[]): T[] => {
      const o = xs.slice()
      for (let i = o.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1))
        ;[o[i], o[j]] = [o[j]!, o[i]!]
      }
      return o
    },
  }
}

const MAX_CLOCK = 2 ** 48
const rec = (id: string, over: Record<string, unknown> = {}, props: Record<string, unknown> = {}): AnyRecord =>
  ({ id, typeName: 'shape', type: 'geo', x: 0, y: 0, props: { w: 1, ...props }, meta: {}, ...over }) as unknown as AnyRecord
const added = (r: AnyRecord): RecordsDiff => ({ added: { [r.id]: r }, updated: {}, removed: {} }) as unknown as RecordsDiff
const updated = (a: AnyRecord, b: AnyRecord): RecordsDiff => ({ added: {}, updated: { [a.id]: [a, b] }, removed: {} }) as unknown as RecordsDiff
const removed = (r: AnyRecord): RecordsDiff => ({ added: {}, updated: {}, removed: { [r.id]: r } }) as unknown as RecordsDiff
const live = (d: SyncDoc) => d.getRecords().sort((a, b) => (a.id < b.id ? -1 : 1))

describe('legacy (protocol v1) encoding', () => {
  it('writes a real null as a plain null and unwraps a lookalike, without changing its input', () => {
    const a = new SyncDoc('a')
    const odd = { __cfNull: true }
    const ops = a.fromLocalDiff(added(rec('shape:1', {}, { n: null, odd })))
    const before = JSON.stringify(ops)
    const legacy = toLegacyOps(ops)
    expect(JSON.stringify(ops)).toBe(before)
    const fields = (legacy[0] as Extract<SyncOp, { t: 'put' }>).fields
    expect(fields['props.n']![0]).toBeNull()
    expect(fields['props.odd']![0]).toEqual(odd)
    // The modern encoding keeps the tag.
    expect((ops[0] as Extract<SyncOp, { t: 'put' }>).fields['props.n']![0]).toEqual({ __cfNull: true })
    // Deletes and stamps pass through.
    const del = a.fromLocalDiff(removed(rec('shape:1')))
    expect(toLegacyOps(del)).toEqual(del)
    expect(fields['props.n']![1]).toEqual((ops[0] as Extract<SyncOp, { t: 'put' }>).fields['props.n']![1])
  })

  it('getState({ legacy: true }) has no tag, the default state keeps it, and a modern peer reading either sees a cleared field', () => {
    const a = new SyncDoc('a')
    a.fromLocalDiff(added(rec('shape:1', {}, { n: null, keep: 3 })))
    expect(JSON.stringify(a.getState())).toContain('__cfNull')
    const legacy = a.getState({ legacy: true })
    expect(JSON.stringify(legacy)).not.toContain('__cfNull')
    expect(JSON.stringify(toLegacyState(a.getState()))).toBe(JSON.stringify(legacy))
    const modern = new SyncDoc('m')
    modern.mergeState(a.getState())
    expect((modern.getRecords()[0] as unknown as { props: Record<string, unknown> }).props).toEqual({ w: 1, n: null, keep: 3 })
    const fromLegacy = new SyncDoc('l')
    fromLegacy.mergeState(legacy)
    expect((fromLegacy.getRecords()[0] as unknown as { props: Record<string, unknown> }).props).toEqual({ w: 1, keep: 3 })
  })

  it('a null written over a value clears it for a peer that reads the legacy encoding', () => {
    const a = new SyncDoc('a')
    const b = new SyncDoc('b')
    const r1 = rec('shape:1', {}, { n: 5 })
    b.applyRemote(a.fromLocalDiff(added(r1)))
    const ops = a.fromLocalDiff(updated(r1, rec('shape:1', {}, { n: null })))
    b.applyRemote(toLegacyOps(ops))
    expect((live(b)[0] as unknown as { props: Record<string, unknown> }).props.n).toBeUndefined()
  })
})

describe('tombstone compaction', () => {
  it('drops deletions seen longer ago than the TTL and keeps newer ones and every live record', () => {
    const s = new SyncDoc('s')
    let t = 1000
    s.now = () => t
    const a = new SyncDoc('a')
    s.applyRemote(a.fromLocalDiff(added(rec('shape:old'))))
    s.applyRemote(a.fromLocalDiff(added(rec('shape:new'))))
    s.applyRemote(a.fromLocalDiff(added(rec('shape:live'))))
    s.applyRemote(a.fromLocalDiff(removed(rec('shape:old'))))
    t = 5000
    s.applyRemote(a.fromLocalDiff(removed(rec('shape:new'))))
    t = 6500
    expect(s.compactTombstones(2000)).toBe(1)
    expect(Object.keys(s.getState().records).sort()).toEqual(['shape:live', 'shape:new'])
    expect(s.getRecords().map((r) => r.id)).toEqual(['shape:live'])
    t = 7001
    expect(s.compactTombstones(2000)).toBe(1)
    expect(Object.keys(s.getState().records)).toEqual(['shape:live'])
    // Nothing to do, bad TTLs do nothing, Infinity keeps everything.
    expect(s.compactTombstones(2000)).toBe(0)
    expect(s.compactTombstones(Number.NaN)).toBe(0)
    expect(s.compactTombstones(-1)).toBe(0)
    expect(s.compactTombstones(Infinity)).toBe(0)
  })

  it('dates a deletion from its first sighting; resending it does not renew it, and re-creating the record clears it', () => {
    const s = new SyncDoc('s')
    let t = 0
    s.now = () => t
    const a = new SyncDoc('a')
    const r = rec('shape:1')
    s.applyRemote(a.fromLocalDiff(added(r)))
    const del = a.fromLocalDiff(removed(r))
    s.applyRemote(del)
    t = 900
    s.applyRemote(del)
    s.mergeState(a.getState())
    t = 1001
    expect(s.compactTombstones(1000)).toBe(1)
    // Delete again, then bring the record back: it is alive, so no TTL applies to it.
    s.applyRemote(del)
    t = 5000
    s.applyRemote(a.fromLocalDiff(added(r)))
    t = 99_999
    expect(s.compactTombstones(10)).toBe(0)
    expect(s.getRecords().map((x) => x.id)).toEqual(['shape:1'])
  })

  it('keeps the age across a restart for a snapshot written with { seen: true }, and never trusts it from a peer', () => {
    const a = new SyncDoc('a')
    let t = 1000
    a.now = () => t
    const r = rec('shape:1')
    a.fromLocalDiff(added(r))
    a.fromLocalDiff(removed(r))
    expect(JSON.stringify(a.getState())).not.toContain('deletedSeen')
    const disk = JSON.parse(JSON.stringify(a.getState({ seen: true })))
    expect(disk.records['shape:1'].deletedSeen).toBe(1000)

    const restarted = new SyncDoc('s')
    restarted.now = () => 9000
    restarted.mergeState(disk, { trustSeen: true })
    expect(restarted.compactTombstones(5000)).toBe(1)

    const fromPeer = new SyncDoc('s')
    fromPeer.now = () => 9000
    fromPeer.mergeState(disk)
    expect(fromPeer.compactTombstones(5000)).toBe(0)
    // A future date in a file is ignored rather than trusted.
    const odd = new SyncDoc('s')
    odd.now = () => 9000
    disk.records['shape:1'].deletedSeen = 1e15
    odd.mergeState(disk, { trustSeen: true })
    expect(odd.compactTombstones(5000)).toBe(0)
  })

  it('trade-off: a client offline longer than the TTL brings a deleted record back', () => {
    const server = new SyncDoc('server')
    let t = 0
    server.now = () => t
    const online = new SyncDoc('online')
    const offline = new SyncDoc('offline')
    const r = rec('shape:1')
    const create = online.fromLocalDiff(added(r))
    server.applyRemote(create)
    offline.applyRemote(create)
    server.applyRemote(online.fromLocalDiff(removed(r)))
    t = 10_000
    expect(server.compactTombstones(1000)).toBe(1)
    // The offline client reconnects with its copy of the record.
    server.mergeState(offline.getState())
    expect(server.getRecords().map((x) => x.id)).toEqual(['shape:1'])
    // Within the TTL it would have lost: the tombstone refuses the old copy.
    const safe = new SyncDoc('server')
    safe.applyRemote(create)
    safe.applyRemote(online.getState().records['shape:1']!.deleted ? [{ t: 'del', id: 'shape:1', stamp: online.getState().records['shape:1']!.deleted! }] : [])
    safe.mergeState(offline.getState())
    expect(safe.getRecords()).toEqual([])
  })

  it('randomized: compaction never changes live records, and replicas converge when delivery beats the TTL', () => {
    let dropped = 0
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = prng(seed)
      const IDS = ['shape:a', 'shape:b', 'shape:c', 'shape:d']
      const TTL = 50
      const DELAY = 5
      let now = 0
      const server = new SyncDoc('server')
      server.now = () => now
      const clients = ['c1', 'c2', 'c3'].map((id) => ({ doc: new SyncDoc(id), store: new Map<string, AnyRecord>() }))
      const all = [server, ...clients.map((c) => c.doc)]
      const pending: { at: number; to: SyncDoc; ops: SyncOp[]; client?: (typeof clients)[number] }[] = []
      const deliverDue = (force = false) => {
        const due = rnd.shuffle(pending.filter((p) => force || p.at <= now))
        for (const p of due) {
          pending.splice(pending.indexOf(p), 1)
          const res = p.to.applyRemote(p.ops)
          if (p.client) {
            for (const r of res.put) p.client.store.set(r.id, r)
            for (const id of res.remove) p.client.store.delete(id)
          }
        }
      }
      const send = (from: SyncDoc, ops: SyncOp[]) => {
        for (const to of all) if (to !== from) pending.push({ at: now + 1 + rnd.int(DELAY), to, ops: JSON.parse(JSON.stringify(ops)), client: clients.find((c) => c.doc === to) })
      }
      for (let step = 0; step < 220; step++) {
        now++
        const c = rnd.pick(clients)
        const id = rnd.pick(IDS)
        const cur = c.store.get(id)
        const roll = rnd.next()
        if (!cur && roll < 0.7) {
          const r = rec(id, { x: rnd.int(9) }, { w: rnd.int(9) })
          c.store.set(id, r)
          send(c.doc, c.doc.fromLocalDiff(added(r)))
        } else if (cur && roll < 0.35) {
          c.store.delete(id)
          send(c.doc, c.doc.fromLocalDiff(removed(cur)))
        } else if (cur) {
          const next = rec(id, { x: rnd.int(9) }, { w: rnd.int(9) })
          c.store.set(id, next)
          send(c.doc, c.doc.fromLocalDiff(updated(cur, next)))
        }
        deliverDue()
        if (rnd.next() < 0.3) {
          const before = JSON.stringify(live(server))
          dropped += server.compactTombstones(TTL, now)
          expect(JSON.stringify(live(server))).toBe(before)
        }
      }
      deliverDue(true)
      const before = JSON.stringify(live(server))
      dropped += server.compactTombstones(TTL, now + 1_000_000)
      expect(JSON.stringify(live(server))).toBe(before)
      // A client that comes back with its full state changes nothing.
      for (const c of clients) server.mergeState(c.doc.getState())
      for (const d of all) expect(live(d), `seed ${seed}`).toEqual(live(clients[0]!.doc))
    }
    // The test really exercised compaction.
    expect(dropped).toBeGreaterThan(20)
  })
})

describe('clock at the limit', () => {
  const top = MAX_CLOCK - 1
  const remoteAtLimit = (id: string): SyncOp => ({
    t: 'put',
    id: 'shape:1',
    create: { c: top, id },
    fields: { typeName: ['shape', { c: top, id }], type: ['geo', { c: top, id }], x: [5, { c: top, id }], 'props.w': [1, { c: top, id }], props: ['{}', { c: top, id }], meta: ['{}', { c: top, id }] },
  })

  it('keeps the local clock at the limit and orders ties by client id the same way on both replicas', () => {
    for (const [localId, remoteId] of [['aaa', 'zzz'], ['zzz', 'aaa']] as const) {
      const local = new SyncDoc(localId)
      const remote = new SyncDoc(remoteId)
      const op = remoteAtLimit(remoteId)
      local.applyRemote([op])
      remote.applyRemote([op])
      expect(local.clock).toBe(top)
      const before = rec('shape:1', { x: 5 })
      const mine = local.fromLocalDiff(updated(before, rec('shape:1', { x: 9 })))
      expect(local.clock).toBe(top)
      expect(local.clock).toBeLessThan(MAX_CLOCK)
      // The edit is a valid stamp (the peer accepts it), not a rejected one.
      remote.applyRemote(mine)
      expect((live(local)[0] as unknown as { x: number }).x).toBe((live(remote)[0] as unknown as { x: number }).x)
      // The larger client id wins at the limit.
      expect((live(remote)[0] as unknown as { x: number }).x).toBe(localId > remoteId ? 9 : 5)
    }
  })

  it('ignores a stamp past the limit and a local clock that was corrupted', () => {
    const d = new SyncDoc('a')
    d.applyRemote([{ ...(remoteAtLimit('z') as Extract<SyncOp, { t: 'put' }>), create: { c: MAX_CLOCK, id: 'z' } }])
    expect(d.clock).toBe(0)
    d.clock = Number.MAX_SAFE_INTEGER
    const [op] = d.fromLocalDiff(added(rec('shape:2')))
    expect((op as Extract<SyncOp, { t: 'put' }>).create.c).toBe(top)
  })

  it('writes with the very same stamp and different values still converge (shared client id)', () => {
    const a = new SyncDoc('dup')
    const b = new SyncDoc('dup')
    const base = rec('shape:1', { x: 0 })
    const create = a.fromLocalDiff(added(base))
    b.applyRemote(create)
    const opA = a.fromLocalDiff(updated(base, rec('shape:1', { x: 3 })))
    const opB = b.fromLocalDiff(updated(base, rec('shape:1', { x: 8 })))
    a.applyRemote(opB)
    b.applyRemote(opA)
    expect(live(a)).toEqual(live(b))
    expect((live(a)[0] as unknown as { x: number }).x).toBe(8)
  })
})
