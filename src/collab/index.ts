import type { Editor } from '../core/index'
import { CollabClient } from './CollabClient'
import type { CollabOptions } from './CollabClient'
import { BroadcastChannelTransport, WebSocketTransport } from './transports'

export * from './protocol'
export * from './transports'
export * from './CollabClient'
export * from './presenceUI'

/**
 * One-liner: `connect(editor, { room: 'demo' })` syncs tabs on this device;
 * `connect(editor, { room: 'demo', url: 'wss://host' })` syncs over the network.
 */
export function connect(editor: Editor, opts: CollabOptions & { url?: string }): CollabClient {
  const transport = opts.url ? new WebSocketTransport(`${opts.url.replace(/\/$/, '')}/${encodeURIComponent(opts.room)}`) : new BroadcastChannelTransport(opts.room)
  return new CollabClient(editor, transport, opts).start()
}
