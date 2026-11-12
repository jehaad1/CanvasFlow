import type { BoxLike, LaserPoint, SyncDocState, SyncOp, VecLike } from '../core/index'

export interface PresenceUser {
  id: string
  name: string
  color: string
}

export interface Presence {
  user: PresenceUser
  /** Page-space cursor (null when the pointer is outside the canvas). */
  cursor: VecLike | null
  pageId: string
  selectedIds: string[]
  viewport: BoxLike
  laser: LaserPoint[]
  tool: string
  /** Shape being edited (text caret indicator). */
  editingId: string | null
  /** Client-side clock of the sender (for laser fading). */
  time: number
}

/**
 * Wire protocol version, sent as `v` on `hello`, `state` and `presence`. Version 2 is the current, final wire format.
 * A message without `v` comes from a legacy (version 1) peer: it has no `{__cfNull}` tag, so while one is in the room a
 * client sends real `null` fields as plain `null` (see `toLegacyOps`). Anything above this number is read as a modern peer.
 */
export const PROTOCOL_VERSION = 2

/** True when a message's `v` says the sender speaks the current wire format (a missing or malformed `v` is legacy). */
export function isModernVersion(v: unknown): boolean {
  return typeof v === 'number' && v >= 2
}

export type Message =
  | {
      t: 'hello'
      from: string
      room: string
      presence?: Presence
      v?: number
      /** A secret the client keeps for its id: the relay server gives the id back after a dropped connection only to a hello with it. */
      key?: string
    }
  | {
      t: 'state'
      from: string
      to?: string
      state: SyncDocState
      v?: number
      /**
       * Set by the relay server on its answer to a hello: this state is the room's merged replica. A client that has seen one
       * does not answer other peers' hellos with a full state (the server already has it).
       */
      server?: boolean
    }
  | { t: 'ops'; from: string; ops: SyncOp[] }
  | {
      t: 'presence'
      from: string
      /**
       * Set on the answer to a peer's hello: this presence is for that peer alone. A relay server forwards it only there; on a
       * transport that cannot route (BroadcastChannel) everyone receives it and `CollabClient` ignores the ones not for it. A peer
       * that predates this field reads it as an ordinary presence, which is harmless.
       */
      to?: string
      presence: Presence
      v?: number
    }
  | { t: 'bye'; from: string }

export type TransportStatus = 'connecting' | 'online' | 'offline'

export interface Transport {
  send(msg: Message): void
  onMessage(fn: (msg: Message) => void): () => void
  onStatus(fn: (status: TransportStatus) => void): () => void
  connect(): void
  disconnect(): void
  readonly status: TransportStatus
}

export const USER_COLORS = ['#e03131', '#f76707', '#2f9e44', '#0c8599', '#1c7ed6', '#7048e8', '#d6336c', '#8b5a2b', '#5c7cfa', '#12b886']

export function colorForId(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return USER_COLORS[h % USER_COLORS.length]!
}
