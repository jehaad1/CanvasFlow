import type { Editor } from './Editor'
import type { ClickEventInfo, EventInfo, KeyboardEventInfo, MiscEventInfo, PinchEventInfo, PointerEventInfo, WheelEventInfo } from './types'

export interface StateNodeConstructor {
  new (editor: Editor, parent?: StateNode): StateNode
  id: string
  initial?: string
  children?: () => StateNodeConstructor[]
  /** Tool can stay active after creating a shape (tool lock). */
  isLockable?: boolean
}

const HANDLERS = {
  pointer_down: 'onPointerDown',
  pointer_move: 'onPointerMove',
  pointer_up: 'onPointerUp',
  pointer_cancel: 'onCancel',
  double_click: 'onDoubleClick',
  long_press: 'onLongPress',
  right_click: 'onRightClick',
  key_down: 'onKeyDown',
  key_up: 'onKeyUp',
  key_repeat: 'onKeyRepeat',
  wheel: 'onWheel',
  pinch_start: 'onPinchStart',
  pinch: 'onPinch',
  pinch_end: 'onPinchEnd',
  cancel: 'onCancel',
  complete: 'onComplete',
  interrupt: 'onInterrupt',
  tick: 'onTick',
} as const

type Handler<T> = ((info: T) => void) | undefined

/**
 * Hierarchical state machine node. Tools are nodes; their interaction phases (pointing, dragging,
 * resizing…) are children. Events go to the parent first, then to the active child.
 */
export abstract class StateNode {
  static id: string
  static initial?: string
  static children?: () => StateNodeConstructor[]
  static isLockable = true

  readonly id: string
  children: Record<string, StateNode> | undefined
  current: StateNode | undefined
  isActive = false
  /** Info passed into the last `enter`. */
  enterInfo: unknown

  constructor(
    public editor: Editor,
    public parent?: StateNode,
  ) {
    const ctor = this.constructor as StateNodeConstructor
    this.id = ctor.id
    const kids = ctor.children?.()
    if (kids?.length) {
      this.children = {}
      for (const K of kids) this.children[K.id] = new K(editor, this)
      this.current = this.children[ctor.initial ?? kids[0]!.id]
    }
  }

  get path(): string {
    return this.parent && this.parent.parent ? `${this.parent.path}.${this.id}` : this.id
  }

  /** Active leaf path, e.g. "select.idle". */
  get activePath(): string {
    return this.current?.isActive ? `${this.id}.${this.current.activePath}` : this.id
  }

  /** Set on states (e.g. placing line points) that need Enter, Escape, Backspace… before the global shortcuts. */
  captureKeys = false

  /** The deepest active state. */
  get leaf(): StateNode {
    return this.current?.isActive ? this.current.leaf : this
  }

  getChild<T extends StateNode>(id: string): T | undefined {
    return this.children?.[id] as T | undefined
  }

  /** Move to a sibling child (or nested path "a.b"). */
  transition(id: string, info: unknown = {}): this {
    const [head, ...rest] = id.split('.')
    const next = this.children?.[head!]
    if (!next) throw new Error(`[canvasflow] ${this.id} has no child "${head}"`)
    const prev = this.current
    if (prev?.isActive) prev.exit(info, head!)
    this.current = next
    next.enter(info, prev?.id ?? '')
    if (rest.length) next.transition(rest.join('.'), info)
    this.editor._onToolPathChange()
    return this
  }

  enter(info: unknown, from: string) {
    this.isActive = true
    this.enterInfo = info
    this.onEnter?.(info, from)
    const ctor = this.constructor as StateNodeConstructor
    // `onEnter` may already have moved into a child; do not activate a second one.
    if (this.children && this.isActive && !this.current?.isActive) {
      this.current = this.children[ctor.initial ?? Object.keys(this.children)[0]!]
      this.current?.enter(info, from)
    }
  }

  exit(info: unknown, to: string) {
    this.isActive = false
    this.current?.isActive && this.current.exit(info, to)
    this.onExit?.(info, to)
  }

  handleEvent(info: EventInfo) {
    const name = HANDLERS[info.name as keyof typeof HANDLERS]
    const child = this.current
    const fn = (this as unknown as Record<string, Handler<EventInfo>>)[name]
    fn?.call(this, info)
    if (this.isActive && child && child === this.current && child.isActive) child.handleEvent(info)
  }

  onEnter?(info: unknown, from: string): void
  onExit?(info: unknown, to: string): void
  onPointerDown?(info: PointerEventInfo): void
  onPointerMove?(info: PointerEventInfo): void
  onPointerUp?(info: PointerEventInfo): void
  onDoubleClick?(info: ClickEventInfo): void
  onLongPress?(info: ClickEventInfo): void
  onRightClick?(info: ClickEventInfo): void
  onKeyDown?(info: KeyboardEventInfo): void
  onKeyUp?(info: KeyboardEventInfo): void
  onKeyRepeat?(info: KeyboardEventInfo): void
  onWheel?(info: WheelEventInfo): void
  onPinchStart?(info: PinchEventInfo): void
  onPinch?(info: PinchEventInfo): void
  onPinchEnd?(info: PinchEventInfo): void
  onCancel?(info: MiscEventInfo | PointerEventInfo): void
  onComplete?(info: MiscEventInfo): void
  onInterrupt?(info: MiscEventInfo): void
  onTick?(info: MiscEventInfo): void
}

export class RootState extends StateNode {
  static override id = 'root'
}
