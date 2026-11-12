import type { IndexKey } from '../utils/fractional-index'

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined }
export type Meta = Record<string, JsonValue | undefined>

export interface BaseRecord {
  id: string
  typeName: string
}

export interface DocumentRecord extends BaseRecord {
  id: 'document'
  typeName: 'document'
  name: string
  /** Grid step in page units. */
  gridSize: number
  meta: Meta
}

export interface PageRecord extends BaseRecord {
  typeName: 'page'
  name: string
  index: IndexKey
  /** Page background color token or CSS color (empty = theme background). */
  background: string
  meta: Meta
}

export interface ShapeRecord<Props extends object = Record<string, any>, Type extends string = string>
  extends BaseRecord {
  typeName: 'shape'
  type: Type
  pageId: string
  /** Page id, or the id of a frame that contains the shape. */
  parentId: string
  index: IndexKey
  x: number
  y: number
  /** Radians, clockwise, around the shape origin (x, y). */
  rotation: number
  opacity: number
  locked: boolean
  hidden: boolean
  /** Group membership, innermost first. */
  groupIds: string[]
  props: Props
  meta: Meta
}

export interface BindingRecord<Props extends object = Record<string, any>> extends BaseRecord {
  typeName: 'binding'
  type: string
  /** The shape that owns the binding (e.g. an arrow). */
  fromId: string
  /** The shape it is attached to. */
  toId: string
  props: Props
  meta: Meta
}

export interface AssetRecord extends BaseRecord {
  typeName: 'asset'
  /** image/video/file: binary at `src`; shape: a data-driven shape spec in `data`. */
  type: 'image' | 'video' | 'file' | 'shape'
  props: {
    src: string
    w: number
    h: number
    mimeType: string
    name: string
    /** Structured payload (e.g. a ShapeSpec). */
    data?: JsonValue
  }
  meta: Meta
}

export type AnyRecord = DocumentRecord | PageRecord | ShapeRecord | BindingRecord | AssetRecord

export type TypeName = AnyRecord['typeName']

export const DOCUMENT_ID = 'document' as const

export function isShape(r: BaseRecord | undefined | null): r is ShapeRecord {
  return !!r && r.typeName === 'shape'
}

export function isPage(r: BaseRecord | undefined | null): r is PageRecord {
  return !!r && r.typeName === 'page'
}

export function isBinding(r: BaseRecord | undefined | null): r is BindingRecord {
  return !!r && r.typeName === 'binding'
}

export function isAsset(r: BaseRecord | undefined | null): r is AssetRecord {
  return !!r && r.typeName === 'asset'
}
