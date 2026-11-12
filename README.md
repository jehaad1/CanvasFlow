<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./brand/lockup-dark.svg" />
  <img height="64" src="./brand/lockup.svg" alt="CanvasFlow" />
</picture>
<p><strong>A zero-dependency canvas and whiteboard engine.</strong></p>
<p>Use the headless core with your own UI, or mount the default one. It runs in browsers, on React Native and in Node, and has bindings for React, Vue, Solid, Svelte, Angular, Preact and ShadowJS.</p>
<p>
  <a href="https://www.npmjs.com/package/canvasflow"><img alt="npm version" src="https://img.shields.io/npm/v/canvasflow"></a>
  <a href="https://github.com/jehaad1/CanvasFlow/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/jehaad1/CanvasFlow/actions/workflows/ci.yml/badge.svg"></a>
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/npm/l/canvasflow"></a>
</p>
</div>

```sh
npm i canvasflow        # one package, zero runtime dependencies
```

Documentation, guides and live examples are at [canvasflow.dev](https://canvasflow.dev).

Runs in current browsers and on Node 18 or newer. A collaboration client running in Node uses the built-in `WebSocket` of Node 22
and later; on older Node, pass a `WebSocket` constructor to `WebSocketTransport`.

## Features

- Hit-testing uses the same outline a shape is drawn with, so clicks, hover, marquee, lasso, eraser, snapping and arrow bindings all agree with what you see. That holds for thin lines, arrowheads, hollow shapes, rotated shapes and hand-drawn styles.
- The web renderer draws plain SVG: one `<g data-shape-id>` per shape. It skips shapes that are off-screen and redraws only the shapes that changed.
- `canvasflow` never touches `window`, so the core runs in workers, Node, React Native, tests and servers.
- Collaboration uses a field-level CRDT merge, with presence, follow mode, and undo that only undoes your own changes. Transports are BroadcastChannel, WebSocket (with a bundled zero-dependency server), Convex, or your own.
- You can add custom shapes (classes or data), tools (state machines), actions (one declaration feeds shortcuts, menus, the palette and help), side effects, overlay layers, storage, asset stores and plugin manifests.
- Interaction defaults: Escape peels one layer at a time, gestures cancel cleanly, and destructive actions offer Undo instead of a confirmation. Everything works from the keyboard. Touch and pen input (palm rejection, pressure, pinch), reduced motion, right-to-left text and dark mode are supported.

## Entry points

| Import | What |
| --- | --- |
| `canvasflow` | Headless engine: editor, store, history, geometry, shapes, tools, actions, CRDT, storage, plugins, SVG export |
| `canvasflow/dom` | Web host: SVG renderer, input, text editing, clipboard, drag and drop, PNG/SVG export (`pngSize`), IndexedDB/localStorage adapters, `isSafeUrl`, the `<canvas-flow>` element |
| `canvasflow/ui` | Framework-free default UI: toolbar, style panel, menus, context menu, command palette (Mod+K), shortcuts sheet, layers, pages, zoom, toasts, minimap |
| `canvasflow/react` | `<CanvasFlow/>` (with UI), `<CanvasFlowCanvas/>` (headless), `useEditor`, `useValue`, `useEditorEvent`, ready-made hooks (`useSelectedIds`, `useTool`, `useCamera`, `useCanUndo`, `useCanRedo`, `useTheme`, `useDirection`), `reactNode()` for React shapes (Next.js ready) |
| `canvasflow/vue` | `<CanvasFlow/>`, `<CanvasFlowCanvas/>`, `useEditor`, `useValue` (a ref), `useEditorEvent` and the same ready-made composables |
| `canvasflow/solid` | `<CanvasFlow/>`, `<CanvasFlowCanvas/>`, `useEditor`, `useValue` (an accessor), `useEditorEvent` and the same ready-made hooks |
| `canvasflow/svelte` | `createFlow()`: a `use:` action that mounts the canvas, plus stores for the editor and any value; `flowStores(flow)` for the common ones (works with Svelte 3, 4 and 5) |
| `canvasflow/angular` | `mountCanvasFlow(el)`: mounts into an element and returns Angular signals (`selectedIds`, `tool`, `camera`, `canUndo`, `canRedo`, `theme`, `direction`, `value(selector)`) |
| `canvasflow/preact` | `<CanvasFlow/>`, `<CanvasFlowCanvas/>` and the same hooks as React, on Preact's own hooks |
| `canvasflow/shadow` | `<CanvasFlow/>`, `<CanvasFlowCanvas/>` and signal helpers (`useValue(editorSignal, selector)`, `useEditorEvent`, the ready-made ones) for ShadowJS |
| `canvasflow/react-native` | `<CanvasFlowView/>` on `react-native-svg`, multi-touch, native text editing |
| `canvasflow/collab` | `CollabClient`, presence layer and avatars, BroadcastChannel / WebSocket / relay transports |
| `canvasflow/server` | Zero-dependency WebSocket relay with room persistence (the `canvasflow-server` command) |
| `canvasflow/convex` | Tables, queries and mutations, and a transport for realtime sync on Convex |

Optional peers, each needed only for its own entry: `react` and `react-dom` (`/react`), `vue`, `solid-js`, `preact`, `@angular/core`, `@shadow-js/core`, `react-native` and `react-native-svg` (`/react-native`). Svelte needs nothing: its entry follows the store contract. Any other framework can use `canvasflow/dom` directly or the `<canvas-flow>` element.

### Tree-shaking

The package is ESM with `sideEffects: false` and one subpath per layer, so your bundle only contains what you import.

- A web or Next.js build never contains React Native: `canvasflow/react-native` is its own entry, and only Metro reads its `react-native` export condition (Metro needs package exports enabled, which is the default from React Native 0.79).
- Core, `/dom`, `/ui`, `/collab` and `/convex` never import a framework. Each binding imports only its own framework and has a headless variant (`CanvasFlowCanvas`, `createFlowCanvas`, `mountCanvasFlowCanvas`) that never references `canvasflow/ui`. In React, `<CanvasFlowCanvas/>` is the headless component; `<CanvasFlow ui={false}/>` still references the UI module.
- Importing one helper costs only that helper.

`npm run check:treeshake` bundles small consumer apps against `dist/` and fails on regressions (forbidden imports, a layer leaking in, size budgets). The sizes it measured on this tree, minified and not gzipped: headless editor 217 KB, canvas without UI 293 KB, canvas with the default UI 383 KB, `Vec` 2 KB, `SyncDoc` 6 KB, collab client 30 KB, Convex functions 21 KB, relay server 18 KB.

## Quick start

**Plain JS / any framework**

```ts
import { createCanvasFlow } from 'canvasflow/dom'
import { mountUI } from 'canvasflow/ui'

const app = createCanvasFlow(document.getElementById('board')!, { persistenceKey: 'my-board' })
mountUI(app) // or skip it for a headless canvas with your own UI
```

The interface stays clear of notches and home indicators: every edge-anchored slot is offset by `env(safe-area-inset-*)`. Add `viewport-fit=cover` to the page's viewport meta so the browser reports the insets. The values are read into `--cfu-safe-top`, `--cfu-safe-right`, `--cfu-safe-bottom` and `--cfu-safe-left` on `.cfu-root`; a canvas that does not touch the screen edge can set them to `0px`.

**React / Next.js**

```tsx
'use client'
import { CanvasFlow, useValue } from 'canvasflow/react'

export default function Board() {
  return (
    <CanvasFlow persistenceKey="board" onMount={(editor) => editor.zoomToFit()} style={{ height: '100vh' }}>
      <SelectionCount />
    </CanvasFlow>
  )
}

function SelectionCount() {
  const n = useValue((e) => e.getSelectedIds().length)
  return <div className="badge">{n} selected</div>
}
```

**Vue, Solid, Svelte, Angular, Preact, ShadowJS**

```vue
<script setup>
import { CanvasFlow } from 'canvasflow/vue'
</script>
<template>
  <CanvasFlow persistence-key="board" @mount="(editor) => editor.zoomToFit()" style="height: 100vh" />
</template>
```

```svelte
<script>
  import { createFlow } from 'canvasflow/svelte'
  const flow = createFlow()
  const selected = flow.value((e) => e.getSelectedIds().length)
</script>
<main style="height: 100vh">
  <div use:flow.action={{ persistenceKey: 'board' }}></div>
</main>
<p>{$selected ?? 0} selected</p>
```

Solid, Preact and ShadowJS mirror the React component (ShadowJS takes `class` and `style` as strings); Angular calls `mountCanvasFlow(this.host.nativeElement)` once the view exists. Every binding has the same pieces: a component or action that mounts the canvas, a headless variant (`CanvasFlowCanvas`, `createFlowCanvas`, `mountCanvasFlowCanvas`), a way to read any editor value reactively (`useValue(selector)`, which updates only when the result changes; Svelte and Angular `flow.value(selector)`), and a way to listen to editor events (`useEditorEvent`; Svelte and Angular `flow.on`). The React, Vue, Solid, Preact and ShadowJS entries add ready-made values: `useSelectedIds`, `useTool`, `useCamera`, `useCanUndo`, `useCanRedo`, `useTheme`, `useDirection` (Svelte `flowStores(flow)`, Angular signals of the same names); React, Vue, Solid and Preact also add `useEditor`. ShadowJS has no context, so its `useValue` and `useEditorEvent` take the editor signal you set from `onMount` as the first argument. Every binding also re-exports the whole `canvasflow` core and `shallowEqual` (for selectors that return a fresh array or object).

After mount, `dir` and `readonly` follow their latest value in every binding (an omitted value means its default: `'auto'`, `false`); other options (`persistenceKey`, `storage`, `ui`, `themes`, shapes, tools, plugins...) are read once at mount, so change the component's `key` to remount with new ones. Angular has no props: call `flow.app.setDirection()` / `flow.editor.setReadonly()`.

In Svelte a flow owns one canvas: mount it on one element at a time (`use:flow.action` on a second element while the first is mounted throws, because its stores can only describe one editor). Call `createFlow()` again for each additional canvas; the same flow can mount again after its element is destroyed. The action sets the element's `style` itself (it fills its parent), so size the parent, not the element.

**Right to left**

```ts
import { createCanvasFlow } from 'canvasflow/dom'
const app = createCanvasFlow(document.getElementById('board')!, { dir: 'rtl' })   // or 'ltr'; the default, 'auto', follows the page's `dir`
app.setDirection('rtl')                                                           // at runtime
```

The interface flips (toolbar, panels, menus, shortcuts' arrow keys, directional icons). The canvas itself is never flipped, and each text follows its own letters: a `dir` style (`auto`, `ltr`, `rtl`) on every text-bearing shape forces it. `start` and `end` alignment follow the text's direction, auto-size text keeps its anchor still as you type, and frame names sit at the start corner.

**Web component**

```html
<canvas-flow persistence-key="notes" theme="dark"></canvas-flow>
<script type="module">
  import { defineCanvasFlowElement } from 'canvasflow/dom'
  import { mountUI } from 'canvasflow/ui'
  defineCanvasFlowElement()
  const el = document.querySelector('canvas-flow')
  el.extensions = [(app) => { const ui = mountUI(app); return () => ui.destroy() }]   // optional: the default UI
  el.addEventListener('canvasflow-ready', (e) => e.detail.editor.zoomToFit())
</script>
```

Attributes: `theme="light|dark"`, `readonly`, `persistence-key`, `grid="dots|lines|none"`; the layout direction follows the element's own `dir` (or any ancestor's). Properties: `.editor`, `.app`, `.options` (set before it connects), `.extensions` (functions that run with the app and may return a cleanup).

**React Native**

```tsx
import { CanvasFlowView } from 'canvasflow/react-native'
export default () => <CanvasFlowView style={{ flex: 1 }} onReady={(e) => e.setTool('draw')} />
```

The view follows the system's reduced-motion setting and its color scheme (`Appearance`; like `followSystemTheme` on the web: on by default, off with `followSystemTheme={false}`, and it stops once the user picks a theme with the dark mode action; a theme in `initialState` wins at start). It labels the drawing surface for screen readers, so your own toolbars and the text input stay reachable, and it cancels any finger still down when it unmounts. Every contact is one pointer; two fingers pinch and pan.

*Choosing the input system.* `inputEvents` picks what feeds the editor, and a contact never goes through both:

- `'responder'` (default): React Native's responder events only. Every contact is a touch.
- `'auto'`: responder events serve until the first W3C pointer event arrives; from then on only pointer events are used. An app on a React Native build without pointer events behaves as with `'responder'`.
- `'pointer'`: pointer events only. Each contact keeps its type (`pen`, `touch`, `mouse`), `pointerId` and `pressure`; the first pen event turns the editor's pen mode on (one finger pans, two pinch; the `toggle-pen-mode` action switches it by hand), and the view rejects palms: a touch that starts while a pen is down is ignored, and a pen that lands while fingers are down cancels those fingers.

The `pointerType` prop (`'touch'` or `'pen'`), when given, forces the type of every contact on both paths. The pointer path is written against React Native's documented pointer-event API and tested with simulated events; it has not been verified on a physical iPad with an Apple Pencil yet.

**Headless (Node, tests, servers)**

```ts
import { createEditor, exportToSvgString } from 'canvasflow'
const editor = createEditor()
editor.createShape({ type: 'geo', x: 0, y: 0, props: { w: 200, h: 120, text: 'Hello', fill: 'semi', color: 'blue' } })
const { svg } = exportToSvgString(editor)!
```

## The editor in 60 seconds

```ts
import { createEditor } from 'canvasflow'
const editor = createEditor()
const p = { x: 10, y: 10 }
const box = { x: 0, y: 0, w: 400, h: 300 }
const id = editor.createShape({ type: 'arrow', props: { start: { x: 0, y: 0 }, end: { x: 200, y: 0 } } })
const ids = [id, editor.createShape({ type: 'geo', x: 50, y: 50 })]
editor.updateShape({ id, x: 100, props: { color: 'red' } })
editor.select(id); editor.alignShapes(ids, 'left'); editor.groupShapes(); editor.bringToFront()
editor.setTool('draw'); editor.setStyle('size', 'l'); editor.toggleToolLock()
editor.batch(() => { /* many changes, one undo step */ }, { label: 'import' })
editor.undo(); editor.redo()
editor.zoomToFit(); editor.setCamera({ x: 0, y: 0, z: 1 }, { animate: true })
editor.getShapeAtPoint(p); editor.getShapesInBox(box, 'contain')
editor.getShapesAtPoint(p, { includeLocked: false })  // everything under a point, top first (locked shapes included unless you say otherwise)
editor.getShapesNear(box)                             // shapes that may touch a page box, in paint order (uses a spatial index on big pages)
editor.isShapeHidden(id)                              // hidden itself or inside a hidden frame (a hidden frame hides what is in it)
editor.setReadonly(true); editor.isFromNewerVersion   // view-only mode; true when the board came from a newer build
const snap = editor.getSnapshot(); editor.loadSnapshot(snap)
editor.copy(); editor.paste(); editor.duplicateShapes()
editor.createPage('Ideas'); editor.setCurrentPage(id)
editor.actions.run('align-left'); editor.actions.shortcutText('duplicate') // "⌘D"
```

### Events

```ts
import { createEditor } from 'canvasflow'
const editor = createEditor()
editor.on('change', ({ diff, source }) => {})      // every document change ('user' | 'remote' | 'system')
editor.on('state', ({ keys }) => {})               // instance state (camera, tool, selection, theme…)
editor.on('select', ({ ids }) => {})                  // the selection changed, however (click, delete, undo, page switch, a peer)
editor.on('tool', ({ id, path }) => {})
editor.on('camera', (camera) => {})
editor.on('page', ({ id }) => {})                      // the current page changed, also when it was removed under you
editor.on('history', ({ canUndo, canRedo }) => {})
for (const name of ['shape:click', 'shape:dblclick', 'shape:pointerdown', 'shape:pointerup', 'shape:pointerenter', 'shape:pointerleave', 'shape:contextmenu'] as const) {
  editor.on(name, ({ shape, point, info }) => {})
}
editor.on('contextmenu', ({ point, shapeId }) => {})
editor.on('edit-start', ({ id }) => {})
editor.on('edit-end', ({ id, deleted }) => {})
editor.on('copy', ({ content, cut }) => {})
for (const name of ['request-paste', 'request-image', 'request-embed'] as const) editor.on(name, ({ point }) => {})   // the user asked for a paste, an image or an embed
editor.on('toast', ({ message, kind, undoable, action, actions, duration }) => {})
// kind: 'info' | 'success' | 'warning' | 'error'; undoable: the default UI adds an Undo button; action / actions: { label, run }
// custom buttons; duration: ms on screen (default UI: 3.5 s, 7 s with buttons; Infinity waits for a choice)
editor.on('dispose', () => {})                     // the editor was disposed
editor.on('action', ({ id, source }) => {})
editor.on('plugins', (e) => {})
editor.on('event', (rawInput) => {})              // every normalized input event
editor.subscribe(() => {})                         // anything changed (for renderers / state libraries)
```

`EditorEvents` is a closed list: `editor.on('chnage', ...)` does not compile. Plugins that need events of their own use `onCustom` and `emitCustom`, and can declare the payload types by augmenting `CustomEvents`:

```ts
import { createEditor } from 'canvasflow'
declare module 'canvasflow' {
  interface CustomEvents { 'my-plugin:ready': { count: number } }
}
const editor = createEditor()
const off = editor.onCustom('my-plugin:ready', ({ count }) => {})   // typed; undeclared names get an unknown payload
editor.emitCustom('my-plugin:ready', { count: 3 })
```

Custom events never reach `editor.on` listeners (and the reverse), and `dispose` removes them with the rest.

```ts
import { createEditor } from 'canvasflow'
const editor = createEditor()
const off = editor.store.registerSideEffects('shape', {
  beforeCreate: (shape) => shape,                     // return the record to store (it may be changed)
  afterChange: (prev, next, source) => {},
  beforeDelete: (shape) => true,                      // return false to veto
})
```

## Shapes

Built in: rectangle, ellipse, diamond, triangle, pentagon, hexagon, octagon, star, parallelogram, trapezoid, four arrows, cloud, heart, check/x boxes (all with labels), line and arrow (any number of points, sharp or curved, arrows also elbow; 15 line ends including circle, square, diamond, bar and crow's-foot marks; closable lines; arrows also have labels and bindings), freehand (with pressure), highlighter, text (auto or fixed width), sticky note, image, frame (clips and owns children), embed (YouTube, Vimeo, Figma), and data-driven `spec` shapes.

Styles: stroke color, background color, fill (none, tint, solid, hachure, cross-hatch, dots), stroke width, dash, sloppiness, edges, font, font size, text alignment and direction, opacity, arrowheads, arrow type. Colors are theme tokens, so switching between light and dark never rewrites documents.

**Custom shapes.** Extend `ShapeUtil` (`getDefaultProps`, `getGeometry`, `render`; optionally handles, resize rules, text editing, snapping, binding) or use `defineShape` for the short form. Register with `createEditor({ shapes: [MyShape] })` or `editor.registerShapeUtil`. `getGeometry` must describe the outline that `render` draws: hit-testing, snapping and bindings use it.

```ts
import { Geometry, createEditor, defineShape, rectVertices } from 'canvasflow'

const Badge = defineShape({
  type: 'badge',
  props: () => ({ w: 80, h: 40, color: 'blue' }),
  geometry: (shape) => new Geometry(rectVertices(shape.props.w, shape.props.h), { isClosed: true, isFilled: true }),
  render: (shape) => ({ type: 'rect', x: 0, y: 0, w: shape.props.w, h: shape.props.h, r: 8, fill: shape.props.color, stroke: 'black' }),
})
const editor = createEditor({ shapes: [Badge] })
editor.createShape({ type: 'badge', x: 40, y: 40 })
```

**Plugins.** `editor.use({ name, shapes, tools, actions, setup })` returns a cleanup. Calling it (or `editor.dispose()`) removes the actions, runs the `setup` cleanup and unregisters the tools and shape utils the plugin added; a built-in the plugin replaced comes back. Shapes of a removed type stay in the document and draw as a placeholder, as on a client without the plugin. A shape whose props contain points or lists can override `sanitizeProps(props)`: it runs once where records come in from outside (a peer, `loadSnapshot`, a paste) and must return `props` itself when nothing needs fixing.

**React content in a shape**: return `reactNode({ key, w, h, element })` from `render`.

```tsx
import { defineShape, Geometry, rectVertices } from 'canvasflow'
import { reactNode } from 'canvasflow/react'

export const Widget = defineShape({
  type: 'widget',
  props: () => ({ w: 200, h: 80 }),
  geometry: (shape) => new Geometry(rectVertices(shape.props.w, shape.props.h), { isClosed: true, isFilled: true }),
  render: (shape) => reactNode({ key: shape.id, w: shape.props.w, h: shape.props.h, element: <button>Hello</button> }),
})
```

**Data-driven shapes (safe for marketplaces)**: a `ShapeSpec` is SVG paths in a viewBox with style bindings. It is validated and never executes code. It lives inside the document, so collaborators without the plugin still see it.

```ts
import { createEditor, installPlugin, placeSpec, createSpecFromShapes } from 'canvasflow'
import type { PluginManifest } from 'canvasflow'
const editor = createEditor()
const manifest: PluginManifest = {
  id: 'acme.network-icons',
  name: 'Network icons',
  version: '1.0.0',
  shapes: [{ id: 'acme.server', version: 1, name: 'Server', viewBox: [0, 0, 24, 24], paths: [{ d: 'M3 3h18v8H3zM3 13h18v8H3z' }] }],
}
const uninstall = installPlugin(editor, manifest)       // adds tools `spec:<id>` + catalog entries
placeSpec(editor, 'acme.server', { x: 100, y: 100 })    // drop from a library panel
const ids = editor.getCurrentPageShapes().map((s) => s.id)
const spec = createSpecFromShapes(editor, ids, { id: 'me.logo', name: 'Logo', bindColors: true })
```

## Tools and actions

Lines and arrows: drag for two points, or click to start a path and click to add points (double-click, Enter, Escape or clicking the last point finishes; Backspace drops the last point; Shift snaps to 15 degrees). Drag a segment's midpoint handle to add a point, double-click a point to remove it. An arrow that lands on a shape binds and finishes by itself. Props: `arrowKind` (`straight` | `curved` | `elbow`), `mid` (arrows) or `points` (lines), `arrowheadStart` and `arrowheadEnd`.

**Context menu.** Right click, long press, Shift+F10 and the ContextMenu key open it. From the keyboard it opens at the center of the selection (clamped into view), or at the center of the canvas when nothing is selected.

Tools are hierarchical state machines (`StateNode`). The built-in ones are select (pointing, brushing, lasso, translating, resizing, rotating, dragging handles, editing text), hand, draw, highlighter, eraser, laser, one per geo shape, line, arrow, text, note and frame. Add your own with `editor.registerTool`.

An action bundles a label, icon, shortcut, enabled and checked state, and a run function. The registry handles keys (Mod is Cmd on Apple platforms and Ctrl elsewhere; layout-independent), feeds menus, the palette and help, supports `rebind` and reports conflicts.

## Storage, assets and sync

### Autosave

```ts
import { createEditor, persistencePlugin, memoryStorage } from 'canvasflow'
import { indexedDBAdapter, localStorageAdapter } from 'canvasflow/dom'

const yourAdapter = memoryStorage()   // or indexedDBAdapter(), localStorageAdapter(), or any object with get/set
const autosave = persistencePlugin({ key: 'doc', storage: yourAdapter, onStatus: (state, error) => {} })
const editor = createEditor({ plugins: [autosave] })
autosave.controller.status   // 'idle' | 'loading' | 'saving' | 'saved' | 'error' | 'conflict'
await autosave.controller.flush()

const uploadToS3 = async (blob: Blob) => 'https://cdn.example.com/' + blob.size
createEditor({ assets: { upload: async (blob, info) => ({ src: await uploadToS3(blob) }) } }) // images as URLs
```

Options: `key`, `storage`, `sessionStorage` (where camera, page and preferences go; default `storage`), `delay` (default 400 ms), `sessionKeys`, `onStatus(state, error)` and `onLoaded(found)`. `controller.loaded` resolves with the same `found` flag. A callback of yours that throws is logged and ignored: it cannot stop loading or saving.

`createCanvasFlow(el, { persistenceKey })` sets this up for you (IndexedDB, or localStorage where there is no IndexedDB, with session state in localStorage) and exposes the controller as `app.persistence`. When you also pass your own `editor`, the app installs the autosave plugin on it and removes it again when the app is destroyed. Saves are debounced and never overlap, failures retry, and the page is flushed when it is hidden or closed. Restored session state (camera, page, theme, grid, styles...) is checked key by key against the type it expects; a value of the wrong kind is ignored. A document that cannot be parsed is copied to `canvasflow:doc:<key>:corrupt` before it is replaced, and a store that cannot be read leaves the stored document alone.

**Several tabs on one key.** Give the adapter `subscribe(key, cb)` (`localStorageAdapter` and `indexedDBAdapter` have it; `memoryStorage` does not). A tab with no unsaved edits reloads what another tab saved. A tab with unsaved edits keeps working, reports status `'conflict'`, saves its version next to the stored one (`canvasflow:doc:<key>:conflict`) and leaves the other tab's document in place until you call `controller.resolveConflict('local' | 'external')`: `'local'` writes this tab's document over the stored one, `'external'` drops the local edits and loads the stored document. With `persistenceKey`, the app handles this for you: a toast says "This board was changed in another tab" with **Keep mine** and **Use theirs** buttons.

### Realtime collaboration

```ts
import { createCanvasFlow } from 'canvasflow/dom'
import { connect, createPresenceAvatars, createPresenceLayer } from 'canvasflow/collab'

const app = createCanvasFlow(document.getElementById('board')!)
const editor = app.editor
// Tabs on this device (user is optional: guests get a name and color). Pass `url` to go over the network instead:
// connect(editor, { room: 'demo', url: 'wss://your-server' }), with `npx canvasflow-server` running there.
const client = connect(editor, { room: 'demo', user: { name: 'Ada' } })
app.addOverlayLayer(createPresenceLayer(client), 10)                        // cursors glide, redrawn as peers move
const avatars = createPresenceAvatars(client, editor)                       // avatar stack; click one to follow that person
document.body.append(avatars); /* later: */ avatars.dispose()               // dispose() stops it listening when you remove it
client.stop()                                                               // sends any waiting edits, then says goodbye
```

`CollabClient` options: `room`, `user` (`name`, `color`), `presenceInterval` (default 50 ms), `peerTimeout` (default 15 s), and `cache` (a `StorageAdapter` that keeps the replica, so edits made offline survive a restart). Presence from peers is validated field by field before it is used (colors, lengths, counts), so a hostile peer cannot inject markup or grow your memory. `connect()` takes the same options plus `url`; to tune a transport, build it yourself and pass it to `new CollabClient(editor, transport, { room }).start()`.

**Wire protocol.** `PROTOCOL_VERSION` (2) is exported from `canvasflow/collab` and sent as `v` on `hello`, `state` and `presence`. A message without `v` comes from a legacy (version 1) peer; the only difference is how a field whose real value is `null` is written (version 2 uses a `{ "__cfNull": true }` tag, version 1 reads a plain `null` as "cleared"). While a legacy peer is in the room (`client.legacyPeers > 0`), a client re-encodes what it sends the version 1 way, so mixed rooms still merge. A custom transport or store that delivers `state` or `presence` for other clients should add `v: PROTOCOL_VERSION` (and `server: true` on a state that is the merged document), otherwise its peers count as legacy.

**Concurrent structure edits.** Deletes are per record, so two people can leave something hanging (a shape drawn into a frame as a peer deletes it, an arrow bound to a shape that is gone, two frames dropped into each other, no page left). Every `CollabClient` repairs what it sees by the same rules and sends the repair like an edit, so the room converges on a document where everything shows. A read-only client repairs nothing.

**Clock limit.** Edit stamps are Lamport clocks (a counter, then the client id). Counters stop at 2^48 - 1 and a peer that sends a stamp past that is ignored; replicas still converge at the limit, ordered by client id.

**Transports.** `WebSocketTransport(url, { maxDelay, connectTimeoutMs, WebSocket })` reconnects with jittered exponential backoff (from 500 ms up to `maxDelay`, default 10 s) and gives up on an attempt that has not opened after `connectTimeoutMs` (default 10 000, `0` waits forever); edits made while offline wait in a queue and go out as a few combined messages (the queue holds at most 5000 messages and 50 000 ops, oldest dropped first; a `CollabClient` that edited offline also sends its whole replica when it greets the room again, so nothing is lost). `BroadcastChannelTransport(room)` syncs tabs of one browser. `createMemoryTransportPair()` links two clients in memory (tests). `RelayTransport(store, live, { storePresenceInterval })` pairs a durable store with a socket relay: edits go to both, cursors go to the relay and reach the store only every `storePresenceInterval` (default 10 s) while the relay is up, so the store keeps seeing you; without the relay, cursors fall back to the store.

```ts
import { CollabClient, RelayTransport, WebSocketTransport } from 'canvasflow/collab'
import { ConvexTransport } from 'canvasflow/convex'
import type { CanvasFlowConvexApi, ConvexClientLike } from 'canvasflow/convex'
import { createEditor } from 'canvasflow'

// Your Convex client and generated `api`, and your relay's address.
declare const convexClient: ConvexClientLike
declare const api: { canvasflow: CanvasFlowConvexApi }
const editor = createEditor()
const room = 'demo'
const url = `wss://your-server/${room}`

// Convex keeps the board; a socket relay carries cursors and edits at socket speed.
const convexTransport = new ConvexTransport(convexClient, api.canvasflow, room, { onError: console.error })
new CollabClient(editor, convexTransport, { room }).start()                  // Convex alone
new CollabClient(editor, new RelayTransport(convexTransport, new WebSocketTransport(url)), { room }).start()   // Convex plus a relay
```

### Server

```ts
import { startServer } from 'canvasflow/server'
const checkToken = (req: unknown, room: string) => room.length > 0
const server = startServer({
  port: 8787,                                         // default: $PORT, else 8787; 0 picks a free port
  dataDir: './rooms',                                 // omit for memory only
  authorize: async (req, room) => checkToken(req, room), // false (or a throw) closes with 1008; a string pins the client id
  maxRooms: 1000,                                     // joins that would open more close with 1013
  idleRoomMs: 10 * 60_000,                            // empty memory-only rooms are freed after this
  maxClientsPerRoom: 200,                             // joins past this close with 1013
  maxMessagesPerSecond: 200,                          // per connection; allowance holds 2 s of messages; flooding closes with 1008 'rate limit' (0 = off)
  maxRoomBytes: 64 * 1024 * 1024,                     // serialized document size; an op past it is dropped and its sender closes with 1009
  maxPayload: 32 * 1024 * 1024,                       // largest single message; a bigger frame closes with 1009
  closeTimeoutMs: 3000,                               // a socket that sent a close frame (or is closing) but never hangs up is destroyed after this
  allowedOrigins: ['https://app.example.com'],        // omit to allow any; when set, a missing or unlisted Origin gets HTTP 403 before the upgrade
  tombstoneTtlMs: 30 * 24 * 3600_000,                 // omit to keep deleted records forever; see below
})
const port = await server.listening                   // the port it listens on (the real one when port is 0)
await server.close()                                  // saves every room; server.rooms is the live map
```

Clients connect to `ws://host:port/<room>`; a room name is 1 to 128 letters, digits, `_` or `-`. Rooms saved to `dataDir` use one file per room, written atomically. Saves are debounced to a second (a slow save of a big board backs off, up to 10 s), and the final save on close does not wait. Uppercase letters in a room name are written as `~` plus the lowercase letter (see `roomFileName`), so `Room` and `room` never share a file on macOS or Windows. With a `dataDir`, Windows device names such as `CON` and `NUL` are refused as room names (`isReservedRoomName`).

**Command line.** The package installs a `canvasflow-server` command (after `npm i canvasflow`, run `npx canvasflow-server`). It takes `--port <n>`, `--data <dir>` (default `./canvasflow-data`), `--origin <origin>` (repeat it for several; same as `allowedOrigins`), `--tombstone-ttl <ms>`, `--max-rooms <n>`, `--max-clients-per-room <n>`, `--max-messages-per-second <n>` (0 = off), `--max-room-bytes <n>` and `-h` / `--help`. Values come as `--flag value` or `--flag=value`; a bad value or an unknown flag prints the reason and the help and exits with status 1. The command writes every room before it exits on SIGINT or SIGTERM. When you embed `startServer`, call `await server.close()` yourself.

**Client ids.** A client id belongs to the first connection that speaks as it, until that connection closes. Anything another connection sends under an id in use is dropped, and a hello closes it with 4009 `client id in use`. After a connection drops, its id stays reserved for 30 s (`idClaimMs`) for the client that held it: a `CollabClient` says hello with a secret key (kept in the offline `cache` when there is one, or `clientKey` if you pass it), and only a hello with that key gets the id back. To bind ids to your users, have `authorize` return the id the connection must use (one your backend issued and the app passed to `createEditor({ clientId })`): messages from any other id are dropped, and a hello from one closes the socket with 1008.

**Origins.** `allowedOrigins` compares the `Origin` header to the list (case and a trailing slash ignored) and answers `403 Forbidden` before upgrading. Browsers always send `Origin`, so this keeps other websites from using your server. Clients that send none (Node scripts, mobile apps) are refused too, so leave the option unset for them or authenticate with `authorize`; it is not a substitute for authentication.

**Tombstones.** A deleted record stays in the document as a tombstone, which is what stops an old copy from coming back. With `tombstoneTtlMs`, the server forgets records it first saw deleted longer ago than the TTL, so a busy room's file stops growing with every shape ever deleted. The trade-off: a client that was offline longer than the TTL and still holds a deleted shape brings it back to life when it reconnects, so choose a TTL longer than anyone stays offline. `SyncDoc.compactTombstones(ttlMs)` does the same on any replica.

If a room file cannot be read, the server logs it and moves the file to `<name>.json.corrupt-<time>` instead of overwriting it with an empty room on the next save. Delays such as `idleRoomMs` and `tombstoneTtlMs` are capped at 2^31 - 1 ms, the longest a timer holds.

### Convex

The Convex adapter takes your Convex builders (`defineTable`, `v`, `query`, `mutation`), so it adds no dependency and never bundles Convex itself. Add the tables to your schema, then export the functions from a file in `convex/`:

<!-- snippet: skip (needs a Convex project: the generated server and api modules) -->
```ts
// convex/schema.ts
import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { canvasflowTables } from 'canvasflow/convex'
export default defineSchema({ ...canvasflowTables({ defineTable, v }) })

// convex/canvasflow.ts
import { query, mutation, internalMutation } from './_generated/server'
import { internal } from './_generated/api'
import { v } from 'convex/values'
import { canvasflowFunctions } from 'canvasflow/convex'
export const { load, loadRecords, loadChunk, pull, push, presence, setPresence, leave, compact, compactStep } = canvasflowFunctions({
  query, mutation, v,
  authorize: async (ctx, room, access) => { /* throw to deny; access is 'read' | 'write' */ },
  internalMutation,                          // makes compactStep internal: a scheduled step has no user identity, so it skips authorize
  compactRef: internal.canvasflow.compactStep, // lets a big board's compaction continue by itself
  identify: async (ctx) => (await ctx.auth.getUserIdentity())?.subject ?? '', // optional: binds client ids to users (below)
})
```

The board is stored as one document per record (`cf_records`) behind one head document per room, and compaction runs in bounded steps, so large boards stay inside Convex's read limits. Rooms stored by earlier versions (`cf_snapshots`, `cf_snapshot_chunks`) keep loading and convert on their own; keep those tables in your schema until every room has converted, and deploy the new client together with the new functions (a client that only knows the old `load` cannot read a room stored as records).

`canvasflowFunctions` options: `compactEvery` (log entries between compactions, default 400), `compactBatch` (entries folded per step, default 200), `compactBytes` (bytes one step reads, default 4 MB), `snapshotChunkBytes` (largest piece of one record in one document, default 900 KB), `loadInlineBytes` (size of a `load` / `loadRecords` page, default 4 MB), `maxRecordBytes` (default 3 MB: a record bigger than this stops accepting edits instead of wedging the room), `presenceTtl` (default 30 s), `presenceLimit` (rows a presence query returns, default 50; `Infinity` for no limit), `presenceMinInterval` (default 100 ms: a faster `setPresence` from the same client writes nothing and answers `{ throttled: true, retryAfter }`) and `maxPayload` (per push, default 900 KB). `maxCompactBytes` and `snapshotStepBytes` are deprecated and ignored.

**Client ids.** Without `identify`, `push`, `setPresence` and `leave` accept any `clientId` the caller names, so one signed-in client can overwrite another's presence row or push under its id. Pass `identify(ctx, room)` to bind ids to callers: it returns the one id this caller must use (a stable id derived from `ctx.auth`, the same one the app gives `createEditor({ clientId })`), and those three functions refuse any other id. Throw to refuse the caller. This is the Convex counterpart of the relay server's `authorize` returning an id. Reads are not bound; `authorize` decides who may read a room.

With `compactRef` and `internalMutation`, a push that crosses a `compactEvery` boundary only schedules the compaction step, which runs in its own transaction, so a failing step never blocks pushes. Setting both is the recommended setup.

`ConvexTransport(client, api, room, options)` options: `maxPushBytes` (largest push, default 400 000; bigger edits are split), `maxOutboxBytes` (default 4 000 000: edits kept waiting while offline; past that they are merged into one full-state push, so nothing is lost), `presenceInterval` (default 150 ms) and `onError`. After a reconnect only the records that differ from the loaded board are pushed. It retries a failed reload after 1 s, 2 s, 4 s and so on up to 30 s, and it stamps the protocol version on what it delivers, so `CollabClient` sees no legacy peers over Convex.

## Import and export

You can copy, cut and paste (between tabs and apps), paste text, URLs, SVG and images, and drag files, text or links onto the canvas (a link or text dropped from another page becomes text, as a paste does). `.canvasflow` files are versioned and migrated. Export covers SVG and PNG (selection or page, scale, padding, background, theme), copy as PNG or SVG, and a DOM-free SVG export for servers.

```ts
import { createEditor, exportToSvgString } from 'canvasflow'
import { exportPng, pngSize } from 'canvasflow/dom'
const editor = createEditor()
const ids = editor.getCurrentPageShapes().map((s) => s.id)
const result = exportToSvgString(editor, { ids, padding: 32, scale: 1, background: true, theme: 'dark' }) // { svg, width, height, bounds } or null when empty
const png = await exportPng(editor, { scale: 2, pixelRatio: 2, maxPixels: 16_000_000 })                   // Blob or null
pngSize(1200, 800, 2, 16_000_000)                                                                         // { w, h }: the pixel size a PNG would get
```

Export options: `ids` (default: the selection, else the page), `padding` (default 32 page units; negative counts as 0), `scale` (default 1; scales the SVG's width and height), `background` (default `true`), `theme` (default: the editor's), `fontCss`. A `padding` or `scale` that is not a usable number falls back to its default. For PNG, `pixelRatio` multiplies on top of `scale` (default: the device's, at most 2) and `maxPixels` caps the result (default 16 million pixels, never past the browser's canvas limits of 16384 px a side); an image that would be bigger is shrunk with its aspect ratio kept, so `pngSize` tells you the real size beforehand. A PNG is drawn from SVG markup, which cannot load anything, so `exportPng` first reads the pictures that live at a URL (an uploaded asset, a `blob:` URL) and embeds them (`inlineImages(svg)`); one that cannot be fetched, say for lack of CORS, stays blank. The page's own web fonts are embedded too (`inlineFonts(svg)`, on by default, `inlineFonts: false` to skip): the `@font-face` rules of the document's style sheets for the font families the picture uses (and, by `unicode-range`, the subsets its text needs) are read, their files fetched and embedded as `data:` URLs, so the PNG matches the screen. It is best effort and bounded (3 MB a file, 10 MB and 24 rules in all, 4 seconds): a font that cannot be fetched (no CORS, offline) stays a fallback face, and a style sheet from another origin is only read when its server allows it. Passing `fontCss` yourself turns this off; it is also the way to embed fonts in an SVG export, which is not a picture and is left as it is.

**Boards from newer versions.** A `.canvasflow` file or stored document written by a newer build of CanvasFlow opens read-only with a warning toast (`editor.isFromNewerVersion` is `true`), because this build cannot know what changed. Saving it again keeps its version, so an older build never downgrades it. Call `editor.setReadonly(false)` to opt in to editing anyway. Older documents are migrated on load; add your own migration with `registerMigration(fn)` (it runs on every load, so it must be idempotent, and it returns a function that removes it).

**Safe by default.** Documents and peers are untrusted data: image and frame URLs are checked (`isSafeUrl` from `canvasflow/dom`, `isSafeHref` from `canvasflow`: no `javascript:` and no non-image `data:` URLs), colors are allow-listed, plugin specs are validated, and nothing from a document is run as code or injected as HTML.

## Develop

```sh
npm install
npm run check            # the gate: typecheck, tests, build, tree-shaking budgets
npm test                 # vitest (core, dom, ui, bindings, collab, convex, ssr, README snippets)
npm run typecheck        # web, react-native and e2e configs
npm run build            # tsup, output in dist/
npm run check:treeshake  # bundle budgets and no React Native, React or UI leaks (run after build)
npm run example          # vanilla playground (Vite) on :5173
npm run test:browsers    # Playwright: the playground in Chromium, Firefox and WebKit (run npx playwright install first)
npm run server           # local sync server on :8787 (run build first)
```

Every TypeScript block in this README is type-checked against `src/` by `test/docs/readme-snippets.test.ts`. A block that is deliberately partial is marked with `<!-- snippet: skip (reason) -->` on the line before it.

[MIT](./LICENSE) © Jehaad Aljohani
