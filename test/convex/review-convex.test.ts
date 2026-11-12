import { describe, expect, it } from 'vitest'
import type { SyncDocState } from '../../src/core'
import { ConvexTransport, type ConvexClientLike } from '../../src/convex'
import type { Presence } from '../../src/collab/protocol'
import { fakeConvex, stateOf } from './fake-convex'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

const presence = (id: string): Presence => ({
  user: { id, name: id, color: '#4466aa' },
  cursor: null,
  pageId: '',
  selectedIds: [],
  viewport: { x: 0, y: 0, w: 0, h: 0 },
  laser: [],
  tool: 'select',
  editingId: null,
  time: 1,
})

describe('ConvexTransport greeting', () => {
  it('the presence carried by a hello is published, so peers see a newcomer at once', async () => {
    const cx = fakeConvex()
    const t = new ConvexTransport(cx.client(), cx.fns, 'r', { presenceInterval: 5 })
    t.connect()
    await tick()
    t.send({ t: 'hello', from: 'A', room: 'r', presence: presence('A'), v: 2 })
    await tick(60)
    const rows = cx.rows('cf_presence')
    expect(rows.map((r) => r.clientId)).toEqual(['A'])
    expect(JSON.parse(rows[0]!.presence).user.name).toBe('A')
    t.disconnect()
  })
})

describe('ConvexTransport greeting state', () => {
  /** A transport on a room that holds `base`, with every push it makes recorded. */
  async function connected(base: SyncDocState) {
    const cx = fakeConvex()
    await cx.push(JSON.stringify(base))
    await cx.drain()
    const inner = cx.client()
    const pushes: { kind: string; state: SyncDocState }[] = []
    const client: ConvexClientLike = {
      ...inner,
      mutation: (fn, args) => {
        if (fn === cx.fns.push) pushes.push({ kind: args.kind, state: JSON.parse(args.payload) })
        return inner.mutation(fn, args)
      },
    }
    const t = new ConvexTransport(client, cx.fns, 'r', { presenceInterval: 5 })
    const online = new Promise<void>((r) => t.onStatus((s) => s === 'online' && r()))
    t.connect()
    await online
    // What a client holds after loading the board.
    const held = JSON.parse(JSON.stringify((await cx.loadAll()).state)) as SyncDocState
    return { cx, t, pushes, held }
  }

  it('a replica the room already holds is not pushed again when the client greets the room', async () => {
    const { t, pushes, held } = await connected(stateOf('a', 20, 200))
    // What a client that loaded the board sends at hello: the same records.
    t.send({ t: 'state', from: 'A', state: held, v: 2 })
    await tick(60)
    expect(pushes).toEqual([])
    t.disconnect()
  })

  it('only the records that differ from the loaded board are pushed', async () => {
    const { cx, t, pushes, held: mine } = await connected(stateOf('a', 20, 200))
    // One record edited (a newer stamp), one drawn, one that ties on stamps but holds another value.
    const edited = mine.records['shape:a3']!
    edited.values['props.text'] = 'edited'
    edited.stamps['props.text'] = { c: 500, id: 'A' }
    mine.records['shape:new'] = { values: { typeName: 'shape' }, stamps: { typeName: { c: 501, id: 'A' } }, create: { c: 501, id: 'A' } }
    mine.records['shape:a5']!.values['props.text'] = 'tie'
    mine.clock = 501
    t.send({ t: 'state', from: 'A', state: mine, v: 2 })
    await tick(60)
    expect(pushes).toHaveLength(1)
    expect(Object.keys(pushes[0]!.state.records).sort()).toEqual(['shape:a3', 'shape:a5', 'shape:new'])
    // The room ends up holding exactly what the client holds.
    await cx.drain()
    const { state } = await cx.loadAll()
    expect(state.records['shape:a3']!.values['props.text']).toBe('edited')
    expect(Object.keys(state.records)).toHaveLength(21)
    t.disconnect()
  })

  it('before the board has loaded, the whole state goes out', async () => {
    const cx = fakeConvex()
    const pushes: unknown[] = []
    const inner = cx.client()
    const t = new ConvexTransport({ ...inner, mutation: (fn, args) => (fn === cx.fns.push && pushes.push(args), inner.mutation(fn, args)) }, cx.fns, 'r')
    t.send({ t: 'state', from: 'A', state: stateOf('a', 3, 50), v: 2 })
    await tick(30)
    expect(pushes).toHaveLength(1)
  })
})
