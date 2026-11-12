# CanvasFlow: guide for agents

CanvasFlow is a zero-dependency canvas/whiteboard engine published as one package, `canvasflow`,
with subpath entries. Apps and the examples consume it; nothing app-specific belongs here.

## Map

| Path | What |
| --- | --- |
| `src/core` | Headless engine (entry `canvasflow`). No DOM, no `window`, no globals at module scope. |
| `src/core/editor/Editor.ts` | The editor: state, input dispatch, camera, selection, hit-testing, structure ops, content |
| `src/core/store` | Immutable records, diffs, `Store` (transactions, side effects), `History` |
| `src/core/geometry` | Geometry (hit-testing), intersections, freehand outlines, sketch paths, SVG path parser |
| `src/core/shapes` | `ShapeUtil` base and every built-in shape (`SpecShape` = data-driven shapes) |
| `src/core/tools` | Tool state machines (select tool and creation tools) |
| `src/core/actions` | Action registry, shortcut parsing/matching, default actions |
| `src/core/sync/crdt.ts` | Field-level LWW CRDT (`SyncDoc`) used by every transport |
| `src/core/persistence.ts` | `StorageAdapter`, `persistencePlugin`, `AssetStore` |
| `src/core/plugins.ts` | Plugin manifests, catalog, spec tools, create-spec-from-shapes |
| `src/core/render` | Render-node types, SVG string export, renderer-agnostic overlay nodes |
| `src/dom` | Web host (entry `canvasflow/dom`) |
| `src/ui` | Default UI (entry `canvasflow/ui`), plain DOM + CSS-in-TS |
| `src/react`, `src/vue`, `src/solid`, `src/svelte`, `src/angular`, `src/preact`, `src/shadow`, `src/react-native` | Framework bindings (import the package by name: `canvasflow`); `src/bindings/shared.ts` is what they share |
| `src/collab`, `src/convex` | Collaboration client/transports/server, Convex adapter |
| `test/` | Vitest, mirrors `src/` |
| `e2e/` | Playwright specs run in real Chromium, Firefox and WebKit against `examples/vanilla` (`npm run test:browsers`) |
| `examples/vanilla` | Playground app (Vite) using the source directly |

## Rules

1. **Zero runtime dependencies.** Never add a `dependency`. Frameworks are optional peers. Need a
   helper? Write it (see `ws-lite.ts`, `fractional-index.ts`).
2. **Core is platform-free.** No `window`, `document`, `performance`, `structuredClone` without
   `globalThis` guards. RN typecheck (`tsconfig.rn.json`, lib ES2022 only) enforces it.
3. **One outline.** A shape's `getGeometry` must match what `render` draws (hit-testing, selection
   outline, snapping, bindings all use it). If render adds rounding or decoration, geometry must too.
4. **Records are immutable.** Always write new objects; caches key on identity (render cache keys on
   `props` identity, so a move never re-renders contents).
5. **Every mutation goes through the editor/store** inside `editor.batch` (one undo step). Gestures:
   `history.begin` on start, `end` on complete, `bail` on cancel/Escape.
6. **Untrusted data stays data.** Plugin/spec content is validated (`validateShapeSpec`,
   `validatePluginManifest`); colors are allow-listed; never `eval` or inject HTML from documents.
7. **Tree-shakeable.** No module-level side effects. Top-level calls that build values
   (`createLinearTool('line')`, `memo(...)`, `.map(...)`, `Object.keys(...)`) need `/* @__PURE__ */`;
   avoid top-level spreads (`[...a]` can run an iterator, so bundlers keep it): use `/* @__PURE__ */ x.concat(y)`.
   Web entries must never import `react-native*`; core/dom/ui/collab/convex never import React.
   `npm run check:treeshake` enforces it.
8. **UX defaults:** Escape peels one layer, no `confirm()` (toast with Undo), shortcuts come from the
   action registry, touch targets ≥ 44 px on coarse pointers, reduced motion respected.

## Common tasks

- **New shape:** subclass `ShapeUtil` in `src/core/shapes`, add to `defaultShapeUtils` in
  `src/core/defaults.ts`, export from `src/core/index.ts`, add tests in `test/core`.
- **New tool:** a `StateNode` with child states; for box-like creation use `createBoxTool`. A modal state that needs Enter/Escape/Backspace before the global shortcuts sets `captureKeys = true` (see line/arrow `placing`).
- **New line end:** add it to `ArrowheadStyle` and `ARROWHEADS` (`styles.ts`), draw it in `arrowheadNode` (`shapes/shared.ts`), add `arrowhead-<name>` to `ui/icons.ts` and a label in `ui/StylePanel.ts`.
- **Style keys are prop names.** A prop only shows in the style panel when its name is a `StyleKey` (arrows use `arrowKind`, not `kind`). Changing the shape of persisted props needs a migration in `editor/migrations.ts` (bump `SCHEMA_VERSION`).
- **New framework binding:** a folder `src/<name>/index.ts` that imports the engine by name, takes `mountFlow`/`createSelection`/`SELECTORS` from `src/bindings/shared.ts`, and offers a component or action, a headless variant (never references `canvasflow/ui`), `useEditor`, `useValue`, `useEditorEvent` in the framework's own reactivity. Add the entry to `tsup.config.ts`, `exports` and optional `peerDependencies`, a test in `test/bindings`, and a case in `scripts/check-treeshake.mjs`.
- **Text and direction:** text start/end are logical. Resolve a label's direction with `editor.resolveDirection(props.dir, text)` and pass it to `labelNode` (`extra.dir`); use `physicalAlign(align, dir)` when geometry must know the side. UI CSS uses logical properties; direction-sensitive icons are listed in `MIRRORED` (`ui/icons.ts`).
- **New action/shortcut:** add to `createDefaultActions`; the conflict test fails on duplicates.
- **New event:** add to `EditorEvents` in `src/core/editor/types.ts`, emit via `editor.emit`, document in README.
- **New transport:** implement `Transport` (`src/collab/protocol.ts`); `CollabClient` does the rest.

## Commands

```sh
npm run check   # the gate: typecheck, test, build, tree-shaking budgets (run before every commit)
npm run example                                  # playground on :5173
npm run test:browsers                            # real Chromium/Firefox/WebKit against the playground (e2e/); not part of check
npm run bench                                    # headless benchmark of the hot paths (needs a build)
```
