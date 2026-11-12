/** Base styles for the canvas host (injected once per document). Everything is overridable with CSS. */
export const CANVAS_CSS = `
.cf-root{position:relative;overflow:hidden;width:100%;height:100%;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;background:var(--cf-background);color:var(--cf-text);outline:none;contain:strict;isolation:isolate;
  --cf-d-fast:110ms;--cf-d-base:200ms;--cf-d-slow:340ms;--cf-ease-out:cubic-bezier(.2,.8,.2,1);--cf-ease-in-out:cubic-bezier(.65,0,.35,1);
  --cf-sel:var(--cf-accent);--cf-accent-text:var(--cf-accent);--cf-snap:#f0386b;--cf-laser:#ff3b30;--cf-handle-fill:#fff}
/* The accent as the color of small text: darkened in the light theme, where the accent itself is under 4.5:1 on white. */
@supports (color:color-mix(in srgb,red,blue)){.cf-root:not([data-theme="dark"]){--cf-accent-text:color-mix(in srgb,var(--cf-accent) 68%,#000)}}
.cf-root[data-theme="dark"]{--cf-handle-fill:#1c1d20;color-scheme:dark}
.cf-root:focus-visible{box-shadow:inset 0 0 0 2px var(--cf-accent)}
.cf-grid{position:absolute;inset:0;pointer-events:none}
.cf-canvas,.cf-overlay{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.cf-canvas{shape-rendering:geometricPrecision;text-rendering:geometricPrecision}
@supports (-moz-appearance:none){.cf-canvas{text-rendering:auto}}
.cf-overlay{pointer-events:none}
.cf-shape{transform-box:view-box}
.cf-shape.cf-erasing{opacity:.25;transition:opacity var(--cf-d-fast) var(--cf-ease-out)}
.cf-shape image{image-rendering:auto}
.cf-html-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.cf-html-camera{position:absolute;left:0;top:0;transform-origin:0 0;width:0;height:0}
.cf-html-shape{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;border-radius:8px;overflow:hidden}
.cf-html-shape.cf-interactive{pointer-events:auto;box-shadow:0 0 0 2px var(--cf-accent)}
.cf-ind-hover{fill:none;stroke:var(--cf-sel);stroke-width:1.5;opacity:.55}
.cf-ind-selected{fill:none;stroke:var(--cf-sel);stroke-width:1.5}
.cf-ind-bind{fill:var(--cf-accent-soft);stroke:var(--cf-sel);stroke-width:2.5}
.cf-ind-drop{fill:var(--cf-accent-soft);stroke:var(--cf-sel);stroke-width:2}
.cf-sel-box{fill:none;stroke:var(--cf-sel);stroke-width:1}
.cf-sel-box.cf-locked{stroke-dasharray:4 4;opacity:.7}
.cf-handle{fill:var(--cf-handle-fill);stroke:var(--cf-sel);stroke-width:1.5}
.cf-handle.cf-rotate{fill:var(--cf-handle-fill)}
.cf-handle.cf-virtual{fill:var(--cf-sel);stroke:none;opacity:.35}
.cf-handle.cf-bend{fill:var(--cf-sel);stroke:var(--cf-handle-fill);stroke-width:2}
.cf-handle.cf-vertex.cf-bound{fill:var(--cf-sel)}
.cf-brush{fill:var(--cf-accent-soft);stroke:var(--cf-sel);stroke-width:1}
.cf-lasso{fill:var(--cf-accent-soft);stroke:var(--cf-sel);stroke-width:1;stroke-dasharray:4 3}
.cf-snap{fill:none;stroke:var(--cf-snap);stroke-width:1}
.cf-snap.cf-gap{stroke-dasharray:3 3}
.cf-snap-x{fill:none;stroke:var(--cf-snap);stroke-width:1}
.cf-laser{fill:none;stroke:var(--cf-laser);stroke-linecap:round;filter:drop-shadow(0 0 3px rgba(255,59,48,.6))}
.cf-laser-dot{fill:var(--cf-laser)}
.cf-readout rect{fill:var(--cf-sel)}
.cf-readout text{fill:#fff;font:600 11px/1 ui-sans-serif,system-ui,-apple-system,sans-serif;font-variant-numeric:tabular-nums}
.cf-text-editor{position:absolute;left:0;top:0;transform-origin:0 0;display:flex;pointer-events:auto;z-index:2}
.cf-text-editor[hidden]{display:none}
.cf-text-editor textarea{display:block;border:0;outline:0;margin:0;padding:0;resize:none;overflow:hidden;background:transparent;min-width:2px;caret-color:var(--cf-accent);font-kerning:normal;white-space:pre-wrap;word-break:break-word;overflow-wrap:break-word;-webkit-user-select:text;user-select:text;touch-action:auto}
.cf-text-editor textarea::selection{background:var(--cf-accent-soft)}
.cf-text-editor textarea::placeholder{color:currentColor;opacity:.45}
.cf-live{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
.cf-root[data-dragging-file="true"]::after{content:attr(data-drop-label);position:absolute;inset:12px;border:2px dashed var(--cf-accent);border-radius:16px;background:var(--cf-accent-soft);display:flex;align-items:center;justify-content:center;font:600 15px/1.3 ui-sans-serif,system-ui,sans-serif;color:var(--cf-accent-text);pointer-events:none;z-index:50}
@media (prefers-reduced-motion: reduce){.cf-root{--cf-d-fast:0ms;--cf-d-base:0ms;--cf-d-slow:0ms}}
/* High contrast (forced colors): the drawing keeps its own colors, which are the document's, while the interface follows the system. */
@media (forced-colors:active){.cf-root{forced-color-adjust:none}}
`

/** Add a stylesheet once to a document, or to the shadow root `into` when a canvas lives inside one. */
export function injectStyles(doc: Document, css: string, id: string, into?: ShadowRoot) {
  if ((into ?? doc).getElementById(id)) return
  const style = doc.createElement('style')
  style.id = id
  style.textContent = css
  if (into) into.prepend(style)
  else doc.head.appendChild(style)
}

export function injectCanvasStyles(doc: Document, into?: ShadowRoot) {
  injectStyles(doc, CANVAS_CSS, 'canvasflow-canvas-css', into)
}

const svgCursor = (svg: string, x: number, y: number, fallback: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`

export function rotateCursor(rad: number): string {
  const deg = Math.round((rad * 180) / Math.PI)
  return svgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g transform="rotate(${deg} 12 12)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M7 15a6.5 6.5 0 1 1 10 0" stroke="#fff" stroke-width="4"/><path d="M14.5 15.5h3v-3" stroke="#fff" stroke-width="4"/><path d="M7 15a6.5 6.5 0 1 1 10 0" stroke="#111" stroke-width="1.6"/><path d="M14.5 15.5h3v-3" stroke="#111" stroke-width="1.6"/></g></svg>`,
    12,
    12,
    'grab',
  )
}

export const ERASER_CURSOR = /* @__PURE__ */ svgCursor(
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="7" fill="rgba(255,255,255,.6)" stroke="#111" stroke-width="1.5"/></svg>`,
  10,
  10,
  'crosshair',
)

export const LASER_CURSOR = /* @__PURE__ */ svgCursor(
  `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="4" fill="#ff3b30" stroke="#fff" stroke-width="2"/></svg>`,
  10,
  10,
  'crosshair',
)

export function cssCursor(type: string, rotation: number): string {
  switch (type) {
    case 'cross':
      return 'crosshair'
    case 'rotate':
      return rotateCursor(rotation)
    case 'eraser':
      return ERASER_CURSOR
    case 'laser':
      return LASER_CURSOR
    default:
      return type
  }
}
