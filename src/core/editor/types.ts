import type { BoxLike, SelectionHandle } from '../math/box'
import type { VecLike } from '../math/vec'
import type { StoreChange } from '../store/Store'
import type { ShapeRecord } from '../store/records'
import type { SharedStyles } from '../styles'
import type { ShapeHandle } from '../shapes/ShapeUtil'

export interface Camera {
  x: number
  y: number
  z: number
}

export type CursorType =
  | 'default'
  | 'cross'
  | 'grab'
  | 'grabbing'
  | 'move'
  | 'text'
  | 'pointer'
  | 'ew-resize'
  | 'ns-resize'
  | 'nwse-resize'
  | 'nesw-resize'
  | 'rotate'
  | 'eraser'
  | 'laser'
  | 'zoom-in'
  | 'not-allowed'
  | 'copy'

export interface Cursor {
  type: CursorType
  /** Rotation in radians (resize/rotate cursors follow the selection). */
  rotation: number
}

export interface SnapLine {
  type: 'points' | 'gap'
  points: VecLike[]
}

export interface LaserPoint {
  x: number
  y: number
  t: number
}

export type GridMode = 'none' | 'dots' | 'lines'
export type BrushMode = 'touch' | 'contain'

export interface InstanceState {
  currentPageId: string
  /** Camera per page. */
  cameras: Record<string, Camera>
  /** Selection per page (current page's is `selectedIds`). */
  selections: Record<string, string[]>
  selectedIds: string[]
  /** Entered group (double-click into a group). */
  focusedGroupId: string | null
  hoveredId: string | null
  editingId: string | null
  erasingIds: string[]
  brush: BoxLike | null
  lasso: VecLike[] | null
  snapLines: SnapLine[]
  /** Frame highlighted as a drop target while dragging. */
  dropTargetId: string | null
  /** Shape highlighted as a binding target while dragging arrow ends. */
  bindingTargetId: string | null
  toolId: string
  /** Full path of the active state, e.g. "select.translating". */
  toolPath: string
  toolLocked: boolean
  styles: SharedStyles
  opacity: number
  /** Snap to the grid. */
  gridSnap: boolean
  grid: GridMode
  /** Object snapping on by default (Ctrl/Cmd inverts while dragging). */
  objectSnap: boolean
  brushMode: BrushMode
  readonly: boolean
  theme: 'light' | 'dark'
  /** Base direction of the document: where text with no strong direction of its own (empty, digits) flows, and the default for new text. */
  direction: 'ltr' | 'rtl'
  cursor: Cursor
  viewport: { w: number; h: number }
  isPenMode: boolean
  isCoarsePointer: boolean
  reduceMotion: boolean
  laser: LaserPoint[]
  followingId: string | null
  isFocusMode: boolean
  /** Screen-reader friendly status line (live region). */
  announcement: string
  /** Wheel without modifiers pans (trackpads) or zooms (mouse). */
  wheelBehavior: 'pan' | 'zoom'
  /** Hand-drawn text placeholder when nothing is on the canvas. */
  isEmpty: boolean
}

export interface Modifiers {
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

export type PointerType = 'mouse' | 'pen' | 'touch'

export interface PointerEventInfo extends Modifiers {
  type: 'pointer'
  name: 'pointer_down' | 'pointer_move' | 'pointer_up' | 'pointer_cancel'
  /** Screen point relative to the viewport. `z` carries pressure. */
  point: VecLike
  pointerId: number
  button: number
  pointerType: PointerType
  /** High-frequency points since the last event (freehand). */
  coalesced?: VecLike[]
}

export interface WheelEventInfo extends Modifiers {
  type: 'wheel'
  name: 'wheel'
  point: VecLike
  /** Pixel deltas. */
  delta: VecLike
}

export interface KeyboardEventInfo extends Modifiers {
  type: 'keyboard'
  name: 'key_down' | 'key_up' | 'key_repeat'
  key: string
  code: string
}

export interface PinchEventInfo extends Modifiers {
  type: 'pinch'
  name: 'pinch_start' | 'pinch' | 'pinch_end'
  /** Screen center of the gesture. */
  point: VecLike
  /** Total scale since the gesture began. */
  scale: number
}

export interface ClickEventInfo extends Modifiers {
  type: 'click'
  name: 'double_click' | 'long_press' | 'right_click'
  point: VecLike
  pointerType: PointerType
  pointerId: number
}

export interface MiscEventInfo {
  type: 'misc'
  name: 'cancel' | 'complete' | 'interrupt' | 'tick'
  elapsed?: number
}

export type EventInfo = PointerEventInfo | WheelEventInfo | KeyboardEventInfo | PinchEventInfo | ClickEventInfo | MiscEventInfo

export type HitTarget =
  | { type: 'canvas' }
  | { type: 'shape'; shape: ShapeRecord }
  | { type: 'selection' }
  | { type: 'resize'; handle: SelectionHandle }
  | { type: 'rotate'; corner: string }
  | { type: 'handle'; shape: ShapeRecord; handle: ShapeHandle }

export interface ShapeEventPayload {
  shape: ShapeRecord
  /** Page point. */
  point: VecLike
  info: EventInfo
}

export interface EditorEvents {
  change: StoreChange
  state: { prev: InstanceState; next: InstanceState; keys: (keyof InstanceState)[] }
  select: { ids: string[] }
  tool: { id: string; path: string }
  camera: Camera
  page: { id: string }
  event: EventInfo
  history: { canUndo: boolean; canRedo: boolean }
  'shape:pointerdown': ShapeEventPayload
  'shape:pointerup': ShapeEventPayload
  'shape:click': ShapeEventPayload
  'shape:dblclick': ShapeEventPayload
  'shape:pointerenter': ShapeEventPayload
  'shape:pointerleave': ShapeEventPayload
  'shape:contextmenu': ShapeEventPayload
  contextmenu: { point: VecLike; shapeId: string | null }
  'edit-start': { id: string }
  'edit-end': { id: string; deleted: boolean }
  copy: { content: import('./content').CanvasFlowContent; cut: boolean }
  'request-paste': { point: VecLike | null }
  'request-image': { point: VecLike | null }
  'request-embed': { point: VecLike | null }
  toast: {
    message: string
    /** The change just made can be undone: the default UI adds an Undo button. */
    undoable?: boolean
    /** Severity (default `info`). */
    kind?: 'info' | 'success' | 'warning' | 'error'
    /** One custom button; shorthand for a one-item `actions`. */
    action?: { label: string; run: () => void }
    /** Several choices (the first is the primary one). */
    actions?: { label: string; run: () => void }[]
    /** Milliseconds on screen (default UI: 3.5 s, or 7 s when there are buttons); Infinity keeps it until a choice is made. */
    duration?: number
  }
  action: { id: string; source: string }
  plugins: { installed?: string; uninstalled?: string }
  dispose: undefined
}

/**
 * Events owned by plugins. `EditorEvents` is closed (a typo in `editor.on('chnage', ...)` is a compile error);
 * plugins declare their own with module augmentation and use `editor.onCustom` / `editor.emitCustom`:
 *
 *     declare module 'canvasflow' {
 *       interface CustomEvents { 'my-plugin:ready': { count: number } }
 *     }
 *
 * Names that are not declared still work, with an `unknown` payload.
 */
export interface CustomEvents {}
