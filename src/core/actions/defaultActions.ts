import type { Editor } from '../editor/Editor'
import type { ActionDefinition } from './ActionRegistry'

const hasSelection = (e: Editor) => e.getSelectedIds().length > 0
const hasMany = (n: number) => (e: Editor) => e.getSelectedIds().length >= n
const notEditing = (e: Editor) => !e.state.editingId

export interface ToolShortcut {
  id: string
  label: string
  kbd?: string
  icon?: string
}

export const DEFAULT_TOOL_SHORTCUTS: ToolShortcut[] = [
  { id: 'select', label: 'Select', kbd: 'v,1', icon: 'pointer' },
  { id: 'hand', label: 'Hand', kbd: 'h', icon: 'hand' },
  { id: 'rectangle', label: 'Rectangle', kbd: 'r,2', icon: 'rectangle' },
  { id: 'diamond', label: 'Diamond', kbd: 'd,3', icon: 'diamond' },
  { id: 'ellipse', label: 'Ellipse', kbd: 'o,4', icon: 'ellipse' },
  { id: 'arrow', label: 'Arrow', kbd: 'a,5', icon: 'arrow' },
  { id: 'line', label: 'Line', kbd: 'l,6', icon: 'line' },
  { id: 'draw', label: 'Draw', kbd: 'p,7', icon: 'pencil' },
  { id: 'text', label: 'Text', kbd: 't,8', icon: 'text' },
  { id: 'image', label: 'Image', kbd: '9', icon: 'image' },
  { id: 'eraser', label: 'Eraser', kbd: 'e,0', icon: 'eraser' },
  { id: 'note', label: 'Sticky note', kbd: 'n', icon: 'note' },
  { id: 'frame', label: 'Frame', kbd: 'f', icon: 'frame' },
  { id: 'laser', label: 'Laser pointer', kbd: 'k', icon: 'laser' },
  { id: 'highlight', label: 'Highlighter', kbd: 'shift+d', icon: 'highlighter' },
  { id: 'triangle', label: 'Triangle', icon: 'triangle' },
  { id: 'star', label: 'Star', icon: 'star' },
  { id: 'hexagon', label: 'Hexagon', icon: 'hexagon' },
  { id: 'cloud', label: 'Cloud', icon: 'cloud' },
  { id: 'heart', label: 'Heart', icon: 'heart' },
  { id: 'embed', label: 'Embed', icon: 'embed' },
]

export function createDefaultActions(tools: ToolShortcut[] = DEFAULT_TOOL_SHORTCUTS): ActionDefinition[] {
  const toolActions: ActionDefinition[] = tools.map((t) => ({
    id: `tool.${t.id}`,
    label: t.label,
    kbd: t.kbd,
    icon: t.icon,
    group: 'tools',
    readonlyOk: t.id === 'select' || t.id === 'hand' || t.id === 'laser',
    // Image and embed are requests the host answers (a file picker, a URL prompt), not tools of the state machine.
    enabled: (e) => t.id === 'image' || t.id === 'embed' || !!e.root.children?.[t.id],
    checked: (e) => e.state.toolId === t.id,
    run: (e) => {
      if (t.id === 'image') {
        e.emit('request-image', { point: null })
        return
      }
      if (t.id === 'embed') {
        e.emit('request-embed', { point: null })
        return
      }
      e.setTool(t.id)
    },
  }))

  const actions: ActionDefinition[] = [
    ...toolActions,
    { id: 'undo', label: 'Undo', kbd: 'mod+z', group: 'edit', icon: 'undo', enabled: (e) => e.canUndo, run: (e) => e.undo() },
    { id: 'redo', label: 'Redo', kbd: 'mod+shift+z,mod+y', group: 'edit', icon: 'redo', enabled: (e) => e.canRedo, run: (e) => e.redo() },
    { id: 'select-all', label: 'Select all', kbd: 'mod+a', group: 'select', readonlyOk: true, run: (e) => {
      if (e.state.toolId !== 'select') e.setTool('select')
      e.selectAll()
    } },
    { id: 'delete', label: 'Delete', kbd: 'delete,backspace', group: 'edit', icon: 'trash', enabled: hasSelection, run: (e) => e.deleteSelected() },
    { id: 'duplicate', label: 'Duplicate', kbd: 'mod+d', group: 'edit', icon: 'duplicate', enabled: hasSelection, run: (e) => e.duplicateShapes() },
    { id: 'copy', label: 'Copy', group: 'edit', icon: 'copy', readonlyOk: true, enabled: hasSelection, run: (e) => e.copy() },
    { id: 'cut', label: 'Cut', group: 'edit', icon: 'cut', enabled: hasSelection, run: (e) => e.cut() },
    { id: 'paste', label: 'Paste', group: 'edit', icon: 'paste', run: (e) => e.emit('request-paste', { point: null }) },
    { id: 'group', label: 'Group', kbd: 'mod+g', group: 'arrange', icon: 'group', enabled: hasMany(2), run: (e) => e.groupShapes() },
    { id: 'ungroup', label: 'Ungroup', kbd: 'mod+shift+g', group: 'arrange', icon: 'ungroup', enabled: (e) => e.getSelectedShapes().some((s) => s.groupIds.length > 0), run: (e) => e.ungroupShapes() },
    { id: 'bring-forward', label: 'Bring forward', kbd: 'mod+],]', group: 'arrange', icon: 'bring-forward', enabled: hasSelection, run: (e) => e.bringForward() },
    { id: 'bring-to-front', label: 'Bring to front', kbd: 'mod+shift+],shift+]', group: 'arrange', icon: 'bring-front', enabled: hasSelection, run: (e) => e.bringToFront() },
    { id: 'send-backward', label: 'Send backward', kbd: 'mod+[,[', group: 'arrange', icon: 'send-backward', enabled: hasSelection, run: (e) => e.sendBackward() },
    { id: 'send-to-back', label: 'Send to back', kbd: 'mod+shift+[,shift+[', group: 'arrange', icon: 'send-back', enabled: hasSelection, run: (e) => e.sendToBack() },
    { id: 'align-left', label: 'Align left', kbd: 'alt+a', group: 'align', icon: 'align-left', enabled: hasSelection, run: (e) => e.alignShapes(e.getSelectedIds(), 'left') },
    { id: 'align-center-horizontal', label: 'Align center', kbd: 'alt+h', group: 'align', icon: 'align-center-h', enabled: hasSelection, run: (e) => e.alignShapes(e.getSelectedIds(), 'center-horizontal') },
    { id: 'align-right', label: 'Align right', kbd: 'alt+d', group: 'align', icon: 'align-right', enabled: hasSelection, run: (e) => e.alignShapes(e.getSelectedIds(), 'right') },
    { id: 'align-top', label: 'Align top', kbd: 'alt+w', group: 'align', icon: 'align-top', enabled: hasSelection, run: (e) => e.alignShapes(e.getSelectedIds(), 'top') },
    { id: 'align-center-vertical', label: 'Align middle', kbd: 'alt+v', group: 'align', icon: 'align-center-v', enabled: hasSelection, run: (e) => e.alignShapes(e.getSelectedIds(), 'center-vertical') },
    { id: 'align-bottom', label: 'Align bottom', kbd: 'alt+s', group: 'align', icon: 'align-bottom', enabled: hasSelection, run: (e) => e.alignShapes(e.getSelectedIds(), 'bottom') },
    { id: 'distribute-horizontal', label: 'Distribute horizontally', kbd: 'alt+shift+h', group: 'align', icon: 'distribute-h', enabled: hasMany(3), run: (e) => e.distributeShapes(e.getSelectedIds(), 'horizontal') },
    { id: 'distribute-vertical', label: 'Distribute vertically', kbd: 'alt+shift+v', group: 'align', icon: 'distribute-v', enabled: hasMany(3), run: (e) => e.distributeShapes(e.getSelectedIds(), 'vertical') },
    { id: 'stack-horizontal', label: 'Stack horizontally', group: 'align', icon: 'stack-h', enabled: hasMany(2), run: (e) => e.stackShapes(e.getSelectedIds(), 'horizontal') },
    { id: 'stack-vertical', label: 'Stack vertically', group: 'align', icon: 'stack-v', enabled: hasMany(2), run: (e) => e.stackShapes(e.getSelectedIds(), 'vertical') },
    { id: 'flip-horizontal', label: 'Flip horizontal', kbd: 'shift+h', group: 'transform', icon: 'flip-h', enabled: hasSelection, run: (e) => e.flipShapes(e.getSelectedIds(), 'horizontal') },
    { id: 'flip-vertical', label: 'Flip vertical', kbd: 'shift+v', group: 'transform', icon: 'flip-v', enabled: hasSelection, run: (e) => e.flipShapes(e.getSelectedIds(), 'vertical') },
    { id: 'rotate-cw', label: 'Rotate 90° clockwise', kbd: 'shift+.', group: 'transform', icon: 'rotate-cw', enabled: hasSelection, run: (e) => e.rotateShapesBy(e.getSelectedIds(), Math.PI / 2) },
    { id: 'rotate-ccw', label: 'Rotate 90° counter-clockwise', kbd: 'shift+,', group: 'transform', icon: 'rotate-ccw', enabled: hasSelection, run: (e) => e.rotateShapesBy(e.getSelectedIds(), -Math.PI / 2) },
    { id: 'toggle-lock', label: 'Lock / unlock', kbd: 'mod+shift+l', group: 'arrange', icon: 'lock', enabled: hasSelection, run: (e) => e.toggleLock() },
    { id: 'toggle-hidden', label: 'Hide / show', kbd: 'mod+shift+h', group: 'arrange', icon: 'eye', enabled: hasSelection, run: (e) => e.toggleHidden() },
    { id: 'copy-styles', label: 'Copy styles', kbd: 'mod+alt+c', group: 'edit', enabled: hasSelection, run: (e) => e.copyStyles() },
    { id: 'paste-styles', label: 'Paste styles', kbd: 'mod+alt+v', group: 'edit', enabled: hasSelection, run: (e) => e.pasteStyles() },
    { id: 'select-next', label: 'Select next shape', kbd: 'tab', group: 'select', readonlyOk: true, hidden: true, run: (e) => e.selectAdjacent(1) },
    { id: 'select-previous', label: 'Select previous shape', kbd: 'shift+tab', group: 'select', readonlyOk: true, hidden: true, run: (e) => e.selectAdjacent(-1) },
    { id: 'zoom-in', label: 'Zoom in', kbd: 'mod+=,=', group: 'view', icon: 'zoom-in', readonlyOk: true, run: (e) => e.zoomIn() },
    { id: 'zoom-out', label: 'Zoom out', kbd: 'mod+-,-', group: 'view', icon: 'zoom-out', readonlyOk: true, run: (e) => e.zoomOut() },
    { id: 'zoom-reset', label: 'Zoom to 100%', kbd: 'shift+0,mod+0', group: 'view', readonlyOk: true, run: (e) => e.resetZoom() },
    { id: 'zoom-to-fit', label: 'Zoom to fit', kbd: 'shift+1', group: 'view', icon: 'fit', readonlyOk: true, run: (e) => e.zoomToFit() },
    { id: 'zoom-to-selection', label: 'Zoom to selection', kbd: 'shift+2', group: 'view', readonlyOk: true, enabled: hasSelection, run: (e) => e.zoomToSelection() },
    { id: 'toggle-grid', label: 'Show grid', kbd: "mod+'", group: 'view', icon: 'grid', readonlyOk: true, checked: (e) => e.state.grid !== 'none', run: (e) => e.updateState({ grid: e.state.grid === 'none' ? 'dots' : 'none', gridSnap: e.state.grid === 'none' }) },
    { id: 'toggle-grid-snap', label: 'Snap to grid', group: 'view', checked: (e) => e.state.gridSnap, run: (e) => e.updateState({ gridSnap: !e.state.gridSnap }) },
    { id: 'toggle-object-snap', label: 'Snap to objects', kbd: "mod+shift+'", group: 'view', checked: (e) => e.state.objectSnap, run: (e) => e.updateState({ objectSnap: !e.state.objectSnap }) },
    { id: 'toggle-tool-lock', label: 'Keep tool active', kbd: 'q', group: 'tools', icon: 'lock', readonlyOk: false, checked: (e) => e.state.toolLocked, run: (e) => e.toggleToolLock() },
    { id: 'toggle-dark-mode', label: 'Dark mode', kbd: 'alt+shift+d', group: 'view', icon: 'moon', readonlyOk: true, checked: (e) => e.state.theme === 'dark', run: (e) => e.setTheme(e.state.theme === 'dark' ? 'light' : 'dark') },
    { id: 'toggle-focus-mode', label: 'Focus mode', kbd: 'alt+z', group: 'view', readonlyOk: true, checked: (e) => e.state.isFocusMode, run: (e) => e.updateState({ isFocusMode: !e.state.isFocusMode }) },
    { id: 'toggle-readonly', label: 'View mode', kbd: 'alt+r', group: 'view', readonlyOk: true, checked: (e) => e.state.readonly, run: (e) => e.setReadonly(!e.state.readonly) },
    { id: 'toggle-pen-mode', label: 'Pen mode (fingers pan)', group: 'view', readonlyOk: true, checked: (e) => e.state.isPenMode, run: (e) => e.updateState({ isPenMode: !e.state.isPenMode }) },
    { id: 'edit', label: 'Edit text / enter group', kbd: 'enter', group: 'edit', hidden: true, enabled: (e) => hasSelection(e) && notEditing(e), run: (e) => {
      const ids = e.getSelectedIds()
      const gid = e.getCommonGroupId(ids)
      if (gid) {
        e.focusGroup(gid)
        const first = e.getShape(ids[0])
        if (first) e.setSelectedIds(e.getSelectionTargetIds(first))
        return
      }
      const only = e.getOnlySelectedShape()
      if (only && e.canEditShape(only)) e.startEditing(only.id)
    } },
    { id: 'select-parent', label: 'Select group', kbd: 'shift+enter', group: 'select', hidden: true, readonlyOk: true, run: (e) => {
      const focused = e.state.focusedGroupId
      if (!focused) return
      const members = e.getCurrentPageShapes().filter((s) => s.groupIds.includes(focused))
      const outer = members[0]?.groupIds[members[0].groupIds.indexOf(focused) + 1] ?? null
      e.focusGroup(outer)
      e.setSelectedIds(members.map((m) => m.id))
    } },
    { id: 'clear-page', label: 'Clear canvas', group: 'edit', icon: 'trash', enabled: (e) => e.getCurrentPageShapes().length > 0, run: (e) => e.clearPage() },
    { id: 'new-page', label: 'New page', group: 'pages', icon: 'plus', run: (e) => e.createPage() },
  ]

  // Arrow-key nudges (Shift = 10 px, or one grid step).
  const nudges: [string, number, number][] = [
    ['left', -1, 0],
    ['right', 1, 0],
    ['up', 0, -1],
    ['down', 0, 1],
  ]
  for (const [dir, dx, dy] of nudges) {
    actions.push({
      id: `nudge-${dir}`,
      label: `Nudge ${dir}`,
      kbd: `arrow${dir}`,
      group: 'transform',
      hidden: true,
      enabled: hasSelection,
      run: (e) => e.nudgeShapes(e.getSelectedIds(), dx, dy),
    })
    actions.push({
      id: `nudge-${dir}-big`,
      label: `Nudge ${dir} more`,
      kbd: `shift+arrow${dir}`,
      group: 'transform',
      hidden: true,
      enabled: hasSelection,
      run: (e) => {
        const grid = e.getDocument().gridSize
        const step = e.state.gridSnap && grid > 0 ? grid : 10
        e.nudgeShapes(e.getSelectedIds(), dx * step, dy * step)
      },
    })
  }
  return actions
}
