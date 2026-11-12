// @vitest-environment happy-dom
import { createElement, act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { createEditor } from '../../src/core'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', async () => {
  const React = await import('react')
  return {
    Platform: { select: (o: Record<string, unknown>) => o.default },
    StyleSheet: { create: (s: unknown) => s, absoluteFill: {} },
    TextInput: () => null,
    View: (props: { children?: unknown }) => React.createElement('div', null, props.children as never),
    AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove() {} }) },
    Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  }
})
vi.mock('react-native-svg', () => {
  const host = () => null
  return { default: host, Defs: host, G: host, ClipPath: host, Ellipse: host, Image: host, Path: host, Pattern: host, Rect: host, Text: host, TSpan: host }
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('react-native hooks match the other bindings', () => {
  it('exports the ready-made hooks and shallowEqual', async () => {
    const rn = await import('../../src/react-native')
    for (const name of ['useEditorEvent', 'useSelectedIds', 'useTool', 'useCamera', 'useCanUndo', 'useCanRedo', 'useTheme', 'useDirection', 'shallowEqual']) {
      expect(typeof (rn as Record<string, unknown>)[name], name).toBe('function')
    }
  })

  it('useEditorEvent listens for the lifetime of the component', async () => {
    const { CanvasFlowView, useEditorEvent, useSelectedIds } = await import('../../src/react-native')
    const editor = createEditor()
    const seen: string[][] = []
    const events: unknown[] = []
    function Probe() {
      useEditorEvent('action', (p) => events.push(p))
      seen.push(useSelectedIds())
      return null
    }
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(CanvasFlowView, { editor }, createElement(Probe))))
    const id = editor.createShape({ type: 'geo', x: 0, y: 0 })
    await act(async () => editor.select(id))
    expect(seen.at(-1)).toEqual([id])
    const before = vi.spyOn(editor, 'on')
    await act(async () => root.unmount())
    expect(before).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })
})
