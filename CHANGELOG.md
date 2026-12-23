# Changelog

All notable changes to CanvasFlow are listed here, newest first.

## Unreleased

## 3.1.0 (2026-12-23)

A faster, lighter and safer 3.0. There are no new features and no breaking changes: every export, default, file format and
sync message of 3.0.1 still works, and clients, servers and saved boards of both versions can be mixed.

### Security

- Deeply nested frames in a file, a paste or a peer's edit could freeze the editor for many seconds. Nesting is now walked once.
- Relay server: empty records no longer get around `maxRoomBytes`, and a refused connection is closed instead of left open.
- Relay server and clients: extra data attached to a sync stamp is dropped. It used to be stored and sent on without a limit.
- A peer can no longer put a shape in the place of the document record.
- Convex: a push with very long ids or many rows without data can no longer take a room past Convex's read limits. A large
  board may load in a few more pages than before.
- Export stops reading a picture or font once it is too big. An endless response used to fill memory until the export timed out.
- The outline drawn around a peer's selection is escaped in the presence layer.
- `SECURITY.md` recommends a Content Security Policy, which is tested in Chromium, Firefox and WebKit.

### Fixed

- Saving to IndexedDB kept failing after the browser had closed the connection. A new one is opened.
- Editing a shape's text could open on a page that isn't shown, when leaving a half-placed line switched pages.
- Creating shapes one by one inside `editor.batch` got slower with every shape on the page.

### Faster

Measured with `scripts/perf/headless.mjs` (5,000 shapes, same machine, back to back against 3.0.1, median):

| Case | 3.0.1 | 3.1.0 |
| --- | --- | --- |
| create 500 shapes one by one in a batch | 66.5 ms | 1.8 ms |
| 2,000 point hit tests, warm | 4.2 ms | 1.6 ms |
| move all shapes, 5 steps, reading their bounds | 89.2 ms | 36.0 ms |
| 200 box queries | 4.3 ms | 2.7 ms |
| sync: encode the records and merge them into a replica | 51.8 ms | 34.4 ms |
| create all shapes in one batch | 14.3 ms | 10.2 ms |
| undo and redo a move of all shapes | 11.0 ms | 7.9 ms |
| export to an SVG string | 60.4 ms | 49.5 ms |
| move shapes joined by bound arrows | 25.6 ms | 22.7 ms |

- In Chromium with 20,000 shapes, script time per frame falls by about half for panning and by two thirds for dragging everything.
- The relay server uses about 60% less CPU in a busy room.

### Smaller

- A shape takes about 64% less memory.
- The collaboration client is 11% smaller, gzipped. The other entries are within 2% of 3.0.1.
- The npm package is about 29% smaller. Source maps for the CommonJS files are no longer published; the ESM files keep theirs.

## 3.0.1 (2026-12-16)

A patch release: bug fixes and faster store, history and sync paths. No API changes, no new features.

### Fixed

- `deepEqual` treated two objects with the same number of keys as equal when their key names differed but every value was
  `undefined` (`{ a: undefined }` and `{ b: undefined }`). It now checks that both sides own the same keys, so such an update is
  no longer dropped as a no-op.
- Rebasing an update (undo and redo on top of collaborators' edits) skips a field named `__proto__` (possible in a record
  parsed from JSON), so it can never replace the merged record's prototype.
- A local record whose id is `__proto__` is skipped when building sync ops, as it already was everywhere else.

### Faster

Measured with `npm run bench` (5,000 shapes, same machine, back to back against 3.0.0):

| Case | 3.0.0 | 3.0.1 |
| --- | --- | --- |
| create 5,000 shapes in one batch | 42.6 ms | 27.4 ms |
| undo and redo a move of 5,000 shapes | 39.1 ms | 17.0 ms |
| sync: encode 5,000 new records and merge them into a replica | 182.4 ms | 98.2 ms |
| move 2,500 shapes joined by 2,500 bound arrows | 64.4 ms | 48.3 ms |
| snapshot save and load | 30.2 ms | 24.3 ms |
| select all and move 5,000 shapes | 22.6 ms | 18.6 ms |

- The store folds each change straight into the open transaction instead of building a one-record diff per write.
- History no longer copies every diff it folds into an open step.
- `SyncDoc` stores newly created records directly instead of replaying them as ops, and flattens records without
  allocating key/value pairs.
- Fractional index keys increment without splitting the key into characters when no carry is needed.

## 3.0.0 (2026-11-12)

This is the first public release of CanvasFlow. It's an SVG canvas and whiteboard engine with a headless core, a web host, a
default UI, bindings for React, Vue, Solid, Svelte, Angular, Preact, ShadowJS and React Native, collaboration (a CRDT,
transports, a relay server and a Convex adapter), and zero runtime dependencies. The README describes it. The npm name
`canvasflow` was used before by an unrelated library whose 2.x line (2.3.3 and earlier) painted objects on one `<canvas>`.
This release replaces it, so read the next section if you're upgrading from that package.

### Breaking: migrating from 2.x

Nothing from 2.x carries over. The default export `CanvasFlow` class (`new CanvasFlow(canvas)`, `setObject`, `setObjects`,
`updateObject`, `getObject`, `getObjects`, `getObjectsByClassName`, `deleteObject`, `isObjectExists`, `moveObject`,
`clearCanvas`, `on`) is gone. The closest 3.x equivalents:

| 2.x | 3.x |
| --- | --- |
| `new CanvasFlow(canvas)` | `createCanvasFlow(element)` from `canvasflow/dom` (it renders SVG into any element), or `createEditor()` from `canvasflow` without a DOM |
| `setObject(obj)`, `setObjects(list)` | `editor.createShape(partial)`, `editor.createShapes(list)` |
| `updateObject(id, props)`, `moveObject(id, ...)` | `editor.updateShape({ id, ...changes })`, `editor.nudgeShapes(ids, dx, dy)` |
| `getObject(id)`, `getObjects()`, `isObjectExists(id)` | `editor.getShape(id)`, `editor.getCurrentPageShapes()` |
| `deleteObject(id)`, `clearCanvas()` | `editor.deleteShapes([id])`, `editor.clearPage()` |
| custom objects with a `draw` function | custom shapes (`defineShape` or a `ShapeUtil` subclass) |
| `on(event, fn)` | `editor.on(event, fn)`, with typed events |

The license changes from ISC to MIT, and the repository now has a `LICENSE` file.

### What's in 3.0

#### Editor and tools

- Spatial queries: `getShapesNear(box)` (backed by a spatial index on large pages) and `getShapesAtPoint(point, { includeLocked })`.
  `editor.isShapeHidden(shape)` answers for the shape and every frame around it.
- A hidden frame hides what's inside it. Its children used to be drawn, hit, brushed, snapped to, bound to and exported; the layers panel
  now dims them.
- The `toast` event carries `action`, `actions` and `duration`, so a host can offer its own buttons.
- Plugins: the function `editor.use(plugin)` returns (and `dispose()`, and a `setup` that throws) now also unregisters the tools and
  shape utils the plugin registered, last first, after the plugin's own cleanup. A tool in use is left first (back to `select`).
  Whatever the plugin replaced, such as a built-in tool or a util of the same type, comes back, and something registered over it
  since is left alone. Plugins removed out of order get the same treatment. Shapes of a removed type stay in the document and draw as
  the placeholder, like on a client without the plugin.
- `ShapeUtil.sanitizeProps(props)` runs where a record enters the editor from outside (a peer, `loadSnapshot`, a paste). Return
  `props` itself when nothing needs fixing. Line, arrow, draw and highlight use it to drop points that aren't points.
- `ShapeUtil.getFlip(shape)` lets a shape opt in to anchor mirroring. When a shape that looks different mirrored (parallelogram,
  triangle, star, arrows) is flipped, or a resize handle is dragged across the opposite edge, the stored anchor of an arrow attached
  to a point of it is mirrored too, so the end stays on the same point (also for a rotated shape, and through undo).
- Arrowheads are part of an arrow's and a line's geometry (new `arrowheadHull` and `arrowheadGeometries`). The wings of a big head are
  hit, count for the visual bounds and aren't cut off by an export with `padding: 0`. The selection box and the outline bindings
  follow stay the line itself.
- Rounded rectangles (`roundedRectVertices`; images with a large `radius`) get the elliptical corners an SVG `rx` draws when the radius
  passes half the shorter side, so the hit area is what's painted. Mirrored (flipped) shapes keep one outline for drawing,
  hit-testing and the label area.
- Arrows: an arrow end in the empty inside of a frame no longer binds to the frame (an arrow drawn across a frame used to collapse
  into a stub on its center). Only the edge of a frame takes a binding; shapes inside bind as before. Two floating ends on one shape
  leave a 24-unit stub from the shape's right side instead of collapsing to a point. Bindings to a deleted target, to another page or
  to the arrow itself are ignored, and elbow arrows leaving the same side no longer cross their own shape.
- Selection: locked shapes stay selected but don't move, cut leaves them in place, and their place in the stack is kept. A brush
  wholly inside any filled part of a shape selects it, labeled shapes and notes included.
- Gestures: dragging starts from the live record, so a collaborator's edits during a drag survive, and shapes a peer deleted or
  locked mid-gesture are left alone. Undo during a drag cancels the drag. `dispose()` in the middle of a gesture ends it (a text
  edit is committed, a drag or draw is canceled like Escape) and leaves no undo step open. `loadSnapshot` ends a drag, draw or
  resize in progress instead of letting the tool keep writing into the new document. Escape ends a hand pan or a laser stroke.
  A line or arrow being placed ends cleanly when its shape is undone or deleted by a peer, and its open undo step is rolled back.
- Undo and redo: a change landing while a step is still open (a line being placed) ends the redo line at that change, so a redo can
  no longer restore stale indexes and parents. The redo steps come back if the step is canceled or nets to nothing. Undo and redo
  that throw put the step back instead of losing it. Color pickers and opacity drags in the style panel make one undo step each,
  however the control is dismissed.
- Pasted content is repaired rather than trusted: missing or wrong-typed props take the shape's defaults, parent cycles are cut,
  groups of one dissolve, and copies stay in the frame their originals share. Copying a spec shape carries its spec asset, so a paste
  into another document still draws. A spec shape whose asset arrives after it, or is removed, gets its outline back instead of
  staying a plain box.
- Text: measuring and wrapping are grapheme-aware (emoji, flags, combining marks), and very long text wraps in linear time. Flipping
  text, or resizing a selection from its top or bottom handle, no longer switches auto-size text to a fixed width. Text typed right
  after starting a text edit reaches the text: the editor now opens and takes focus on `edit-start`, where it used to open on the next
  painted frame ("abc" arrived as "bc", "a" picked the arrow tool, and iOS Safari didn't raise the keyboard). IME and Android keyboards
  (keyCode 229) no longer commit or close text editing on the wrong key.
- Shortcuts match the typed character, so Dvorak works. Only layouts that type no Latin letter or digit (Arabic, Cyrillic) use the
  physical key.
- Hostile or damaged documents: wrong-typed props in a file or from a peer no longer break unrelated work (moving the target of a
  corrupt arrow, flipping a target with an anchor-less binding, resizing or restyling a selection that contains a corrupt arrow,
  copying or duplicating a board or page with a corrupt shape). Lines, arrows and strokes with malformed points (`null` points, a
  missing `points`, `start` or `end`, a `mid` that isn't a list) are made safe where they enter the editor. `loadSnapshot` repairs damaged
  document, page, binding and asset records instead of failing later. A shape whose parent chain loops, or frames nested tens of
  thousands deep, no longer hang or overflow the stack (nesting is cut at 512 levels). Shapes that throw while rendering stay blank
  without taking the page down.
- Limits: a pointer event at `NaN` or `Infinity` is dropped (a release there still ends the gesture), the camera refuses
  positions beyond 1e15, and pasting or duplicating more than about 125000 shapes at once no longer overflows the call stack.
- Performance: bring forward and send backward are near-linear on a large selection (they used to compare every selected shape with
  every other, which got slow with thousands selected). Adding or removing shapes patches only the child lists of the touched parents. Moving or
  deleting shapes connected by arrows is about 12 times faster on large boards (binding lookups are indexed), and looking for a binding
  target while dragging an arrow end uses the spatial index on big pages.
- Smaller fixes: `placeSpec` in a view-only editor returns `null` and writes nothing, and `createAsset` writes nothing there either.
  `snapAngle` and `snapToStep` return the value unchanged for a `NaN` step, like `Vec.snapToGrid`. Arcs whose radii or endpoints are
  vanishingly small (`1e-200`) flatten to a straight line instead of `NaN` vertices, and `segmentIntersection` returns `null` for
  non-finite input. A restored page reports whether it's empty. Releasing Space inside a text edit ends pan mode. Restored session
  state is validated key by key (camera, page, theme, grid, styles, selection and the rest), and invalid values are ignored
  (`sanitizeSession` is exported).
- New exports from `canvasflow`: `nameFromText`, `splitGraphemes`, `drawWidthFor`, `highlightWidthFor` and the geometry helpers
  (`polylinesIntersect`, `sampleCatmullRom`, `segmentDistance` and others). `registerMigration` returns an unregister function.
  `isSafeHref` (core) and `isSafeUrl` (dom) are public.

#### Default UI

- Context menu from the keyboard: Shift+F10 and the ContextMenu key open the menu at the center of the selection (clamped into view),
  or at the center of the canvas when nothing is selected. The browser's own `contextmenu` that follows is swallowed, so one menu opens.
- Safe-area insets: every edge-anchored slot of the default UI, toasts and dialogs included, honors `env(safe-area-inset-*)` on all four
  edges (it was only the bottom on mobile). Start and end swap in right-to-left. The values are exposed as `--cfu-safe-top`,
  `--cfu-safe-right`, `--cfu-safe-bottom` and `--cfu-safe-left` on `.cfu-root`.
- Layers panel on a big board: the list is windowed, so only the rows in and around the visible part are built (a selection change
  used to rebuild every row, which was slow with thousands of shapes). Rows carry `aria-posinset` and `aria-setsize`. Home and End jump to
  the first and last layer, PageUp and PageDown move a screenful, ArrowDown and ArrowUp no longer stop at the last built row, and
  Shift, Ctrl or Cmd with Enter or Space extends the selection like the same keys with a click. The eye, lock and expand buttons name
  their layer ("Hide Header").
- Layers panel behavior: only one rename field is open at a time, like a native tree (starting another row's rename saves the open
  one first), and one Escape closes it. Dragging a row keeps working while the list scrolls: the dragged row and a row with an open
  rename field stay in the list across rebuilds, holding a dragged row near the top or bottom edge scrolls the list, and the drop mark
  no longer flickers. Deleting the focused row moves focus to the next row (the previous one at the end, the canvas when the last row
  goes). Deleting from the panel no longer removes locked layers, and it offers Undo.
- Keyboard focus: one tab stop for the toolbar and the layers tree, Tab leaves the canvas when there's nothing left to walk, and
  Alt+Arrow reorders pages. Shift+Tab and Tab no longer trap focus in the canvas, and focus stays on the control you used after a
  rebuild. A press on the canvas takes focus from the interface control that held it (the tool button you just clicked), so arrows,
  Enter and Space act on the canvas again. A panel that hides while one of its controls has focus hands focus to the canvas instead of
  the page body.
- Dialogs: a dialog returns focus to its opener only when focus is inside the dialog or nowhere, so Escape closes a dialog without
  also ending a text edit that began behind it. A dialog opened in the middle of a canvas gesture (the command palette or the
  shortcuts, with a button still held) ends the gesture, as when the window loses focus.
- Accessibility: accent text reaches 4.5:1 in the light theme through the new `--cf-accent-text` (the accent darkened in the light
  theme, unchanged in the dark one), muted small text clears 4.5:1 on a highlighted row in the dark theme, and the canvas focus ring is
  the accent itself instead of a 12% tint. In forced colors (high contrast), pressed tools, selected layers, the active palette row and
  menu focus use the system highlight while swatches and the drawing keep their colors. The Menu, Pages and Zoom buttons say
  `aria-expanded="false"` before first use, the G badge of a grouped layer reads "In a group", and repeated announcements ("Undo move"
  twice) are spoken again. Shortcut hints such as `⌘⇧D` keep their left-to-right order in right-to-left layouts.
- Input: a pinch or Ctrl+wheel over a panel no longer zooms the whole browser page. Text and links dropped on the canvas from another
  page are inserted as text (a link that embeds becomes an embed), like a paste, instead of the browser navigating to the link; text
  fields keep their own drag and drop, and a read-only board refuses the drop. Dropping text into a text field no longer also adds a
  text shape. Pasting HTML keeps its line breaks, a dropped image uploads without `fetch` (so it works under a strict `connect-src`),
  the hover outline clears when the pointer leaves, and Alt, Ctrl or Meta plus an arrow no longer changes a style option.
- Smaller fixes: the hand tool's glide no longer jumps after a background tab pauses animation frames; a provided editor honors
  reduced motion; a toast is swiped away only by a swipe that began on it; file names keep whole characters; a `dir` change on a shadow
  host reaches the canvas; apostrophes in messages are typographic everywhere.
- The web component: replacing `.extensions` undoes the earlier run first, moving the element to another parent keeps its document,
  and a missing `readonly` attribute no longer overrides `options.readonly`.

#### Rendering and export

- SVG export falls back to `padding: 32` and `scale: 1` when the value is negative, zero or not a finite number. It escapes
  characters XML can't carry (a stray control character in `fontCss` used to make the whole SVG unparseable), and embedded font CSS
  can't close its `<style>` element.
- PNG export shrinks an oversized image to fit `maxPixels` and the browser's canvas limits, keeping its aspect ratio. `pngSize()` is
  exported from `canvasflow/dom`.
- PNG export embeds the page's web fonts. `exportPng`, `downloadPng` and `copyAsPng` read the document's `@font-face` rules for the
  families the picture uses, fetch the files (same origin or CORS, bounded in size, count and time) and embed them as `data:` URLs,
  so text no longer comes out in a fallback face. `inlineFonts: false` skips it, and a given `fontCss` wins. `inlineFonts(svg, options)`
  is exported from `canvasflow/dom`. Only base64 font `data:` URLs are embedded.
- PNG export draws pictures that live at a URL. An image shape pointing at an uploaded asset (`editor.assets`) or a `blob:` URL used to
  come out blank in the PNG and in Copy as PNG. `exportPng` now embeds them as data URLs first (`inlineImages`, exported from
  `canvasflow/dom`); one that can't be read, say for lack of CORS, stays as it was. `inlineImages` takes `timeoutMs` (default 15 s) and
  `maxTotalBytes` (default 96 MB), skips pictures over 25 MB, and rebuilds data URLs from a checked `image/*` type, so a server's
  `Content-Type` can't reach the markup. SVG export is unchanged.
- Pattern fills in the React Native renderer and the SVG string export cap the gap (512, or 8 when unusable), treat an unknown kind as
  hachure and share one pattern between values that draw the same, like the DOM renderer. `clampPatternGap` and `patternKind` are
  exported.
- Text width in Firefox: `text-rendering: geometricPrecision` made Firefox draw SVG text about 3% narrower than the engine measures
  it, so selection boxes, alignment and wrapping drifted. Firefox now uses its default text rendering, while Chromium and WebKit keep
  `geometricPrecision`. Drawn text, the text editor and exported SVG also pin a variable font's optical size (`opsz`) to the size the
  text was measured at, so the macOS system font no longer comes out tighter when zoomed in.

#### Storage and autosave

- Storage adapters may implement `subscribe(key, cb)` (`localStorageAdapter` and `indexedDBAdapter` do). A clean tab reloads what
  another tab saved. A tab with unsaved edits reports the new `'conflict'` status, saves to `canvasflow:doc:<key>:conflict` and waits
  for `controller.resolveConflict('local' | 'external')`. With `persistenceKey`, the app shows a "Keep mine" / "Use theirs" toast.
  `safeLocalStorage()` is exported from `canvasflow/dom`.
- A board saved by a newer build opens read-only with a warning toast (`editor.isFromNewerVersion` tells you), and saving it again keeps
  its version.
- Overlapping or failed saves no longer lose edits: a failed save retries, and an unreadable store is never overwritten. A corrupt
  stored document is kept as `canvasflow:doc:<key>:corrupt` before it's replaced.
- A host callback that throws no longer breaks autosave. An `onStatus` that threw used to make the editor's constructor throw or stop
  saving from the first change; an `onLoaded` or a `storage.subscribe` that threw left `controller.loaded` pending forever. Each is
  caught and logged now, and `loaded` settles before `onLoaded` runs.
- IndexedDB: a failed open is retried, another tab upgrading the database is no longer blocked, and an old crash-recovery copy can't
  overwrite newer text.
- `createCanvasFlow` with both `editor` and `persistenceKey` now installs autosave on the provided editor (it used to return a
  controller that never saved).

#### Collaboration

- Wire protocol v2. `PROTOCOL_VERSION` (2) is exported from `canvasflow/collab` and carried as `v` on `hello`, `state` and `presence`;
  a message without `v` is a legacy (v1) peer. While one is in the room (`CollabClient.legacyPeers`), ops and states go out in the v1
  encoding (a real `null` as plain `null`; new `toLegacyOps`, `toLegacyState` and `SyncDoc.getState({ legacy: true })`). Between v2
  peers the `{__cfNull}` tag is kept, and a field whose real value is `null` survives a sync round trip. The server forwards `v`
  untouched, answers hellos with its own `v`, and gives a v1 hello a v1-encoded state.
- `SyncDoc` additions: `compactTombstones(ttlMs)`, `now`, `getState({ legacy, seen })`, `mergeState(state, { trustSeen })`,
  `isDeleted(id)` and `lastDeleted(typeName)`.
- Clocks: a local stamp is always one past every accepted remote stamp, up to 2^48 - 1. At the limit the local clock stays there and
  ties go to the larger client id on every replica. Writes with an identical stamp and different values converge (ordered by JSON
  text) instead of leaving replicas apart. A peer that sends an out-of-range Lamport clock can no longer stop every replica from syncing.
- Concurrent structure edits no longer leave invisible records. A shape drawn into a frame or onto a page a peer deleted at the same
  moment, a binding to a deleted shape, frames moved into each other, a shape whose frame moved to another page, and two pages deleted
  at once by two people are repaired by every `CollabClient` with the same rules, and the repair is sent like an edit. A shape whose
  frame is gone moves onto its page in place, one whose page is gone is removed, a loop of frames is cut at its smallest id, and the
  page deleted last comes back when none is left.
- Joining: a client that joins a room blank takes the room's document and blank page, with no stamps of its own. Before, its seeded
  `document` record could outrank the room's on a clock tie, and a peer's later edit to that record landed on some replicas and not
  others. Edits that arrive before the room state are kept. A blank client no longer ends up with an extra empty page when a peer's
  edit reaches it before the room's state (it's blank until the user edits, not until the document has content), doesn't hand its
  own blank page to peers that say hello, and shares the document with its first edit.
- Hello traffic: a client answers a hello with a presence addressed to the newcomer (`to` on `presence`), and the relay server forwards
  it only there, so a join costs O(N) presence messages instead of O(N squared). Clients ignore presence addressed to someone else.
  The server marks its state answer `server: true`, and a client that has seen one no longer answers other peers' hellos with a full
  state, so N clients joining through the server exchange O(N) full states. Rooms without a server behave as before. `CollabClient`
  also no longer greets the room twice on a transport that goes online inside `connect()` (BroadcastChannel, memory pairs, and every
  restart), where each peer used to answer twice.
- Presence is validated and capped (names, ids, colors, selection size, laser points, peer count) before it's used or sent, and a
  peer's oversized `pageId`, `editingId` or selection ids are dropped. A peer that says hello again takes over its cursor at once.
  `createPresenceAvatars` returns an element with `dispose()`.
- Client lifecycle: `CollabClient.stop()` sends the edits still waiting in its batch before it says goodbye, and `status` is `offline`
  afterward. Starting twice is a no-op. A huge batch of edits no longer overflows the stack. `CollabClient.start()` keeps pages made
  while the offline cache was being read: only the blank page the editor started with is replaced, and only while nothing is on it.
  Applying a remote batch no longer calls `editor.getSortedChildren` for deleted or moved records (that rebuilt the editor's whole
  child index for every batch with a deletion); the client keeps its own children index, updated from change events.
- Offline cache: `CollabClient` accepts a `cache`. One that answers late (past the 5 s wait) is merged when it answers and sent to the
  room, and nothing is written over it before. One that never answers (a blocked IndexedDB) no longer keeps the client offline: after
  5 s it starts without the cache. Cache writes happen one at a time, so they don't pile up behind a slow store.
- Reconnects: the offline queue is flushed before the hello, so the hello with the client key reserves the id (a key-less queued
  message used to take it first). `RelayTransport` keeps `v` on the presence it derives from a hello (relay peers took the sender for a
  v1 client).
- `WebSocketTransport` takes `connectTimeoutMs` (default 10 000) and sends a long offline queue as a few combined messages. It keeps
  the queue within 50 000 ops as well as 5000 messages, flushes it before announcing `online` so the greeting isn't overwritten by
  stale queued presence, and no longer waits forever on a hung handshake. A Node client whose WebSocket errored while connecting used
  to crash with a stack overflow; it doesn't now.
- Malformed input: records from peers with no id or kind are dropped, and pages, bindings, assets and documents are made readable
  before they enter the store (`sanitizeRemoteRecord`). Record ids that are names on `Object.prototype` (`constructor`, `toString`)
  work as page ids and show up correctly in store diffs.
- Client ids: the relay server reserves a client's id for `idClaimMs` (default 30 s) after its connection closes. `CollabClient` says
  hello with a secret `key` (per editor, stored in the offline cache, or `CollabOptions.clientKey`) and only that key gets the id back,
  so a peer can't take the id of a client whose network dropped. The key is never relayed. A client id also belongs to one connection
  at a time: anything another connection sends under an id in use (edits, presence, hello, goodbye) is dropped, and a hello closes
  that connection with 4009. A refused hello pings the holder, so a half-open socket gives the id back within 3 s. `authorize` may
  return a string to pin the connection to that client id. Sockets from the bundled WebSocket server gain `probe(timeoutMs)`.
- The WebSocket layer answers an invalid close frame with 1002 or 1007, closes with 1009 a message in more than 65 536 pieces, and
  drops a socket whose backlog passes 16 times `maxPayload` at once. A burst past twice `maxPayload` in one turn of the event loop gets
  `closeTimeoutMs` to drain first. The 30 s pinger and `probe()` no longer interfere with each other: both judge by what they've heard
  since their own mark, and the pinger leaves a socket alone while a probe window is open. Half-closed server sockets no longer linger.

#### Relay server

- `startServer` takes `authorize` (refused sockets close with 1008, as does one whose check throws), `allowedOrigins` (a missing or
  unlisted `Origin` gets HTTP 403 before the upgrade), `maxRooms` (default 1000), `idleRoomMs` (default 10 minutes),
  `maxClientsPerRoom` (default 200), `maxMessagesPerSecond` (default 200; a burst of up to two seconds is allowed), `maxRoomBytes`
  (default 64 MB), `closeTimeoutMs` (default 3000), `idClaimMs` (default 30 s) and a documented `maxPayload` (default 32 MB). A `NaN`
  limit means the default. It returns `{ close, rooms, listening }`, where `listening` is a promise of the port the server listens
  on (the real one when `port` is `0`).
- `tombstoneTtlMs` is opt-in. It forgets deleted records after the TTL when a room is saved, and a room that still has clients is
  compacted on a timer (every quarter of the TTL, at least once a minute). Room files carry `deletedSeen` for each tombstone. A client
  offline longer than the TTL can bring a deleted shape back. Timer delays are capped, so a TTL over about 99 days or
  `idleRoomMs: Infinity` doesn't run its timer every millisecond.
- Room files: uppercase letters in a room name are written as `~` plus the lowercase letter (`Room` is `~room.json`), so two rooms never
  share a file on macOS or Windows, and an older `Room.json` is still read. Names of 100 or more capitals are stored under a hash
  (the file name used to pass 255 characters, so the room could never be saved), and long names saved before the cap are still found.
  With a `dataDir`, Windows device names (`CON`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9` and so on) are refused as room names
  (`isReservedRoomName` is exported, as is `roomFileName`). Files are written atomically: flushed (`fsync`) before the rename that
  publishes them, and the directory after it (best effort). A room file that can't be read is kept as `<name>.json.corrupt-<time>`
  instead of being overwritten.
- Saves: a room that's slow to save waits ten times as long as its last save took (up to 10 s) before the next one. A room kept in
  memory after a failed save is released once the retried save works. `startServer().close()` no longer hangs while a connection is
  still sending its request headers.
- Message handling: a state is relayed as the records it changed, a hello is answered from a cached serialization, and one message to a
  room is encoded once, so 200 clients and a 30 MB board don't cost a full copy per client per message. A room near `maxRoomBytes`
  serializes its document once per message instead of twice, and the size it measures includes the tombstone ages the room file keeps.
  A message handler that throws closes its socket with 1011 instead of crashing the process, as does a handler that throws while a
  connection opens or closes; a reserved opcode closes with 1002; goodbyes are sent only for ids up to 256 characters; messages with
  no string `from` are ignored; and a state addressed to one peer is no longer merged (it isn't relayed).
- Case-insensitive file systems: the server no longer reads another room's file on a case-insensitive file system (`Room` was handed
  `room.json`). The data directory is listed only for names with capitals.

#### Convex

- The compacted board is stored as one document per record (`cf_records`) behind a head with a `format: 2` marker and an `epoch`. A
  compaction step reads only the records the next log entries touch, so boards of any size (tested at 30 MB under a 2 MB per-call
  cap) keep compacting, and the old 12 MB ceiling is gone. `load` returns the board in bounded pages and `loadRecords` serves the rest
  (a compaction mid-load restarts it). Rooms in the chunked or single-document format keep loading and convert lazily in bounded
  steps, deleting their old rows.
- New options: `compactBatch`, `compactBytes`, `internalMutation`, `compactRef`, `snapshotChunkBytes`, `loadInlineBytes` and
  `maxRecordBytes`. New functions: `loadRecords`, `loadChunk` (for older rooms) and `compactStep`. `maxCompactBytes` and
  `snapshotStepBytes` are deprecated and ignored. See "Upgrading Convex" below.
- `canvasflowFunctions` takes `identify(ctx, room)`, which returns the one client id the caller may use. `push`, `setPresence` and
  `leave` refuse any other id (and a caller `identify` gives no id), so one client can't overwrite or delete another's presence row or
  push under its id. Without it, behavior is unchanged. See "Client ids" in the README's Convex section.
- Presence scales. A cursor move wakes the `presence` query of every subscriber, so a room of N active clients used to cost N squared
  rows per round of moves (100, 2500 and 40 000 rows for 10, 50 and 200 clients). `presenceLimit` (default 50) caps the rows the
  query returns to the most recently updated, newest first, and stops at rows more than 30 s older than the newest, so a round now
  sends at most N times the limit (100, 2500 and 10 000 rows). `presenceMinInterval` (default 100 ms) makes `setPresence` write
  nothing for a client that wrote less than that ago: it answers `{ throttled: true, retryAfter }` and wakes no subscriber, and
  `ConvexTransport` sends its latest presence again after `retryAfter`, so the last position is never lost. The sweep of stale rows
  when a client joins reads and deletes at most 32 rows instead of scanning the room. `presenceLimit: Infinity` and
  `presenceMinInterval: 0` restore the old behavior. `PRESENCE_STALE_MS` is exported. The wire format, `identify`, `leave` and the
  other options are unchanged.
- `ConvexTransport` takes `maxPushBytes`, `maxOutboxBytes` and `onError`, and stamps `v` (protocol version) on the presence and state
  it delivers and `server: true` on the room snapshot. When a client greets the room with its whole replica, it pushes only the records
  that differ from the board it loaded (every reconnect used to push the whole board, 75 pushes for 30 MB), and it publishes the
  presence in a client's hello, so peers see a newcomer at once instead of at its next heartbeat. It no longer reports `online`, or
  gives up retrying, while the socket is up but the board has failed to load.
- A failing compaction no longer wedges a room. `push` used to run the compaction step inline at every `compactEvery` boundary, so a
  step that threw (a missing legacy chunk, a read limit) failed the push and every retry after it. With `compactRef` and
  `internalMutation` the push now schedules the step in its own transaction; otherwise a failure of the inline step is swallowed.
  Converting an older snapshot looks up a record's rows before writing it, so a step that stopped halfway and runs again patches
  instead of inserting duplicates, and a fold moves the head before it deletes the log entries it folded. An op naming `toString`,
  `constructor` or `__proto__` without a valid stamp can no longer make every compaction step throw.
- Presence is size-limited, and a scheduled compaction step runs as an internal mutation that skips `authorize`.

#### Framework bindings

- Every binding follows `dir` and `readonly` after mount, and the ready-made hooks (`useDirection`, `useCamera` and the rest) exist in
  every binding (Angular signals, Svelte `flowStores`). All bindings re-export `shallowEqual`, which treats two different Sets, Maps
  or Dates as different (any two used to compare equal, so a `useValue` selector returning one never updated), and an array isn't
  equal to an object. The React entry shares the one implementation.
- React Native exports `useEditorEvent`, `useSelectedIds`, `useTool`, `useCamera`, `useCanUndo`, `useCanRedo`, `useTheme`,
  `useDirection` and `shallowEqual`, like the other bindings.
- React Native pen input: `CanvasFlowView` now reads W3C pointer events (`onPointerDown/Move/Up/Cancel`, with `pointerType`,
  `pointerId` and `pressure`) in addition to the responder events. Each pointer is its own editor pointer with its own type and
  pressure, like the web's `InputManager`. An Apple Pencil draws with pen semantics and a finger is a finger. The first pen event turns
  pen mode on (fingers then pan or pinch), a touch that starts while a pen is down is ignored (palm rejection), and a pen that lands
  on fingers already down cancels them. A pen with no event for 5 s is taken as lost, so a missed release can't reject fingers forever.
- The new prop `inputEvents?: 'auto' | 'pointer' | 'responder'` defaults to `'responder'`, so nothing changes until an app opts in
  (`'auto'` and `'pointer'` are meant to become the default once verified on devices). With `'auto'`, responder events serve until the
  first pointer event arrives and are ignored from then on, so one contact never reaches the editor through both systems (a responder
  contact that raced ahead of its pointer down is canceled and restarted from the pointer event). Apps on a build without pointer
  events keep the responder path unchanged. `pointerType`, when given, still forces the type of every contact on both paths. Omitted,
  it follows the device on the pointer path (still `touch` on the responder path). **Pen input is not yet verified on a physical
  device.**
- React Native `followSystemTheme`: `CanvasFlowView` follows `Appearance` the way the web follows `prefers-color-scheme`. It's on by
  default, `false` starts light, it stops once the user picks a theme with the dark mode action, `initialState.theme` wins at start,
  and the listener is removed on unmount.
- React Native fixes: pattern fills, rounded image corners and unknown node types are skipped instead of crashing. `readonly`,
  `themes`, `fonts` and `pointerType` follow later changes. Under Strict Mode the development double render no longer leaves a second,
  never-disposed editor (both calls share the first), and one element placed twice (`{el}{el}`) no longer gives both views the same
  editor. The drawing surface is labeled "Canvas" instead of the root, so VoiceOver and TalkBack can reach the text input and toolbars
  you pass as children. The view follows the system reduced-motion setting (`AccessibilityInfo`). A replacement `editor` prop gets the
  view's size at once (it used to keep a 1x1 viewport until the next layout). A finger still down when the view unmounts or the editor
  is replaced is canceled in the editor, and a cancel that lists only some of the fingers cancels the rest too. The text input opens
  with the edited shape's own text on its first render, not the previous edit's.
- Angular `destroy()` is idempotent and stops late subscriptions.
- ShadowJS: `class` and `style` of `CanvasFlow` follow later changes (they were read once), and a dropped one is dropped from the element,
  as in Solid, Preact and React.
- Solid: `useValue` and the ready-made primitives no longer notify on every editor change, so a value that didn't change doesn't
  re-run the effects and memos that read it.

#### Command line

- `canvasflow-server` takes `--port`, `--data`, `--origin` (repeatable), `--tombstone-ttl`, `--max-rooms`, `--max-clients-per-room`,
  `--max-messages-per-second`, `--max-room-bytes` and `--help`. Bad values are reported and exit with status 1 (`parseArgs`, a pure
  parser, lives in `src/collab/args.ts`). A bad `PORT` gets one line instead of a stack trace, and an empty `PORT` means the default.
- On SIGINT or SIGTERM it writes every room before it exits (the last second of edits used to be lost).

#### Tooling and packaging

- `npm run test:browsers` runs Playwright specs (`e2e/`) against the playground in Chromium, Firefox and WebKit: drawing, arrows, text,
  the viewport and touch, keyboard, clipboard, export, appearance, accessibility (every control has a name, in every state), contrast,
  forced colors, right-to-left hints, focus return and a 10,000-shape layers panel, plus a stress run and a seeded input fuzzer. The
  one-finger touch tests run in Firefox and WebKit as well, with dispatched touch pointer events where Playwright can't inject a
  finger. It isn't part of `npm run check`.
- `npm run bench` is a headless benchmark of the editor's hot paths. Every TypeScript block in the README is type-checked by the test
  suite.
- The package includes `AGENTS.md` (a map of the source, the rules the code follows and recipes for common tasks), for coding agents
  that read `node_modules/canvasflow`.

#### Security

- Documents, pasted content, plugin specs and peer messages are treated as untrusted: colors are allow-listed, numbers are checked
  before they reach markup, and nothing is run or injected as HTML.
- `javascript:`, `vbscript:` and non-image `data:` URLs are refused for images, frames, links and forms, including when a scheme is
  hidden by tabs, newlines or control characters. Dropped HTML is parsed in an inert document.
- The relay server applies a per-connection rate limit, a room size cap, room and message-size limits and a bounded wait for
  connections still being authorized, and an `authorize` that throws refuses the socket.

### Behavior you may notice

- Opening a stored board no longer saves it back. A board from a newer build isn't rewritten by viewing it, and two tabs on one board no
  longer trade writes.
- A document always keeps a page. When peers each delete one of the last two pages, or an undo removes the last one, the editor
  restores a page (`page:restored`, the same id on every peer).
- A new editor's blank first page has the fixed id `page:first`. Two blank clients that open an empty room through a server (the relay
  or Convex) at the same moment used to keep a page each, and what one drew didn't show on the other's screen until they switched pages.
  Their two seeds now merge into one page. Boards saved earlier keep their page ids.
- `createShape({ id })`, and page operations, refuse ids of other record kinds: pass a page or document id and the shape gets a fresh
  id. Clearing a shape name no longer makes an empty undo step.
- A `CollabClient` that's stopped and started again on the same editor sends the edits, moves and deletes made while it was stopped.
- `CollabClient.doc` is now a getter, because a client that adopts a room's document starts a new replica. Read it when you need it
  and don't keep the reference.
- `startServer` returns `listening` (a promise of the port) and throws at once on a port or `PORT` that isn't a whole number from 0 to 65535, instead of failing later inside `listen`.
- Events are typed strictly. `EditorEvents` no longer has a string index signature, so a misspelled `editor.on('chnage', ...)` is a
  compile error. Plugins use `editor.onCustom(name, fn)` and `editor.emitCustom(name, payload)`, and declare payload types by augmenting
  the exported `CustomEvents` interface. `Emitter` accepts any object type as its event map.
- `select` fires whenever the selection changes (a delete, a page switch, a peer removing the shape, `loadSnapshot`), not only from
  `setSelectedIds`, and `page` fires when the current page changes for any reason, including a peer or an undo removing it. Both fire
  once per change. A listener that changes state no longer delivers its nested event ahead of the one being delivered: `editor.state`
  is current at once, but the nested event reaches every listener of the outer event first, in order, none dropped or repeated. Store
  listeners get changes in order even when a listener edits the store. Without nesting, delivery is still synchronous.
- Listeners passed to `actions.onChange` are isolated like the other listeners: one that throws is logged and the rest still run, and
  `register` and `rebind` are no longer aborted after the change was made.
- `historyLimit: NaN` keeps the default limit (300) instead of an unbounded stack, and merging nudges follows the editor's scheduler.
- `presenceLimit` (50) and `presenceMinInterval` (100 ms) apply to Convex rooms by default. Presence beyond the limit shows again as
  soon as that client moves.

### Upgrading Convex

If you're already running the Convex adapter, three things change.

1. **Deploy the schema.** The presence index `by_room` is replaced by `by_room_updated` (`room`, `updatedAt`), and the compacted board
   now lives in `cf_records`.
2. **Export `loadRecords`.** `canvasflowFunctions` returns the new functions `loadRecords`, `loadChunk` (older rooms) and `compactStep`;
   export them from your Convex module next to `load`, `pull`, `push` and the rest, and deploy the new client together with them.
3. Optional: pass `compactRef: internal.canvasflow.compactStep` and `internalMutation` so a big board's compaction continues by itself
   in its own transactions.

Existing rooms keep loading and convert lazily, in bounded steps. `maxCompactBytes` and `snapshotStepBytes` are ignored now.
