import { Editor } from './editor/Editor'
import type { EditorOptions } from './editor/Editor'
import type { StateNodeConstructor } from './editor/StateNode'
import { GeoShapeUtil } from './shapes/GeoShape'
import { TextShapeUtil } from './shapes/TextShape'
import { NoteShapeUtil } from './shapes/NoteShape'
import { DrawShapeUtil, HighlightShapeUtil } from './shapes/DrawShape'
import { LineShapeUtil } from './shapes/LineShape'
import { ArrowShapeUtil } from './shapes/ArrowShape'
import { EmbedShapeUtil, FrameShapeUtil, ImageShapeUtil } from './shapes/MediaShapes'
import { SpecShapeUtil } from './shapes/SpecShape'
import type { ShapeUtilConstructor } from './shapes/ShapeUtil'
import { SelectTool } from './tools/SelectTool'
import { ArrowTool, DrawTool, FrameTool, GEO_TOOLS, HighlightTool, LineTool, NoteTool, TextTool, createGeoTool } from './tools/CreationTools'
import { EraserTool, HandTool, LaserTool } from './tools/UtilityTools'
import { createDefaultActions } from './actions/defaultActions'

export const defaultShapeUtils: ShapeUtilConstructor<any>[] = [
  GeoShapeUtil,
  TextShapeUtil,
  NoteShapeUtil,
  DrawShapeUtil,
  HighlightShapeUtil,
  LineShapeUtil,
  ArrowShapeUtil,
  ImageShapeUtil,
  FrameShapeUtil,
  EmbedShapeUtil,
  SpecShapeUtil,
]

// `concat` instead of spread: a spread can run an iterator, so bundlers would keep every tool alive.
export const defaultTools: StateNodeConstructor[] = /* @__PURE__ */ [
  SelectTool,
  HandTool,
  DrawTool,
  HighlightTool,
  EraserTool,
  LaserTool,
  ArrowTool,
  LineTool,
  TextTool,
  NoteTool,
  FrameTool,
].concat(/* @__PURE__ */ GEO_TOOLS.map(([id, geo]) => createGeoTool(id, geo)))

/** An editor with every built-in shape, tool and action. Extra shapes/tools/plugins are merged in. */
export function createEditor(opts: EditorOptions = {}): Editor {
  const shapes = [...defaultShapeUtils.filter((d) => !(opts.shapes ?? []).some((s) => s.type === d.type)), ...(opts.shapes ?? [])]
  const tools = [...defaultTools.filter((d) => !(opts.tools ?? []).some((t) => t.id === d.id)), ...(opts.tools ?? [])]
  const editor = new Editor({ ...opts, shapes, tools })
  // Built-ins first so plugin actions with the same id override them.
  for (const a of createDefaultActions()) if (!editor.actions.get(a.id)) editor.actions.register(a)
  return editor
}
