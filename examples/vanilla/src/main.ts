import { createCanvasFlow } from 'canvasflow/dom'
import { mountUI, h, icon } from 'canvasflow/ui'
import { connect, createPresenceAvatars, createPresenceLayer } from 'canvasflow/collab'

/**
 * Full whiteboard built only from the public packages.
 *   ?dir=rtl                  right-to-left layout (ltr, rtl; default: follow the page)
 *   ?room=<name>              live-collaborate between tabs on this device
 *   ?room=<name>&server=ws://localhost:8787  collaborate over the network (npm run server)
 */
const params = new URLSearchParams(location.search)
const room = params.get('room')
const server = params.get('server') ?? undefined

const app = createCanvasFlow(document.getElementById('app')!, {
  // Rooms keep their state in the room; solo boards autosave locally.
  persistenceKey: room ? undefined : 'playground',
  label: 'Whiteboard',
  // Anything but ltr or rtl follows the page; a stray ?dir=foo must not reach the engine.
  dir: params.get('dir') === 'ltr' || params.get('dir') === 'rtl' ? (params.get('dir') as 'ltr' | 'rtl') : 'auto',
})
;(window as unknown as { app: typeof app }).app = app

let shareBtn: HTMLButtonElement

const ui = mountUI(app)

const NAMES = ['Ada', 'Grace', 'Linus', 'Hedy', 'Alan', 'Ken', 'Barbara', 'Dennis', 'Margaret', 'Tim']
// Storage can be blocked (private windows, strict settings): the playground still works, with a new name each time.
let savedName: string | null = null
try {
  savedName = localStorage.getItem('canvasflow:name')
} catch {
  // ignore
}
const name = savedName ?? NAMES[Math.floor(Math.random() * NAMES.length)]!
if (!savedName) {
  try {
    localStorage.setItem('canvasflow:name', name)
  } catch {
    // ignore
  }
}

function startCollab(roomName: string) {
  const client = connect(app.editor, { room: roomName, url: server, user: { name } })
  app.addOverlayLayer(createPresenceLayer(client), 10)
  const avatars = createPresenceAvatars(client, app.editor)
  avatars.classList.add('cfu-panel')
  shareBtn.before(avatars)
  app.root.addEventListener('pointerleave', () => client.setCursorInside(false))
  app.root.addEventListener('pointerenter', () => client.setCursorInside(true))
  ;(window as unknown as { collab: typeof client }).collab = client
  return client
}

shareBtn = h('button', { type: 'button', class: 'cfu-btn cfu-share', 'data-tip': room ? 'Copy invite link' : 'Start live collaboration', html: `${icon('users', 18)}<span>${room ? 'Invite' : 'Share'}</span>` })
// White text needs a darker accent than the theme's (4.5:1 in both themes); browsers without color-mix keep the plain accent.
shareBtn.style.cssText = 'background:var(--cf-accent);background:color-mix(in srgb,var(--cf-accent) 62%,#000);color:#fff;padding:0 12px;font-weight:600;border-radius:10px'
shareBtn.addEventListener('click', async () => {
  let r = room ?? new URLSearchParams(location.search).get('room')
  if (!r) {
    // The room name is the only key to the room: make it unguessable.
    r = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
    // Bring the current board into the room.
    const url = new URL(location.href)
    url.searchParams.set('room', r)
    history.replaceState(null, '', url)
    startCollab(r)
    shareBtn.dataset.tip = 'Copy invite link'
    shareBtn.querySelector('span')!.textContent = 'Invite'
  }
  try {
    await navigator.clipboard.writeText(location.href)
    ui.toaster.show({ message: 'Invite link copied. Open it in another tab or device.', kind: 'success' })
  } catch {
    ui.toaster.show({ message: location.href })
  }
})
const right = app.root.querySelector('.cfu-top-right-row')
right?.prepend(shareBtn)

if (room) startCollab(room)

Object.assign(window as object, { app, ui, editor: app.editor })
