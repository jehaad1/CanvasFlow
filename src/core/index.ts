// Math & geometry
export * from './math/utils'
export * from './math/vec'
export * from './math/mat'
export * from './math/box'
export * from './geometry/Geometry'
export * from './geometry/intersect'
export * from './geometry/path'
export * from './geometry/freehand'
export * from './geometry/svgPath'

// Store
export * from './store/records'
export * from './store/diff'
export * from './store/Store'
export * from './store/History'

// Utils
export * from './utils/fractional-index'
export * from './utils/id'
export * from './utils/emitter'
export * from './utils/random'

// Design tokens
export * from './theme'
export * from './styles'
export * from './text'

// Rendering
export * from './render/nodes'
export * from './render/svg'
export * from './render/export'
export * from './render/overlay'

// Shapes
export * from './shapes/ShapeUtil'
export * from './shapes/defineShape'
export * from './shapes/shared'
export * from './shapes/GeoShape'
export * from './shapes/TextShape'
export * from './shapes/NoteShape'
export * from './shapes/DrawShape'
export * from './shapes/LineShape'
export * from './shapes/ArrowShape'
export * from './shapes/MediaShapes'
export * from './shapes/SpecShape'

// Editor
export * from './editor/types'
export * from './editor/StateNode'
export * from './editor/Editor'
export * from './editor/transforms'
export * from './editor/snapping'
export * from './editor/arrows'
export * from './editor/content'
export * from './editor/migrations'

// Tools & actions
export * from './tools/SelectTool'
export * from './tools/CreationTools'
export * from './tools/UtilityTools'
export * from './actions/ActionRegistry'
export * from './actions/shortcuts'
export * from './actions/defaultActions'

// Collaboration merge (transport-agnostic)
export * from './sync/crdt'

export * from './persistence'
export * from './plugins'
export * from './defaults'
