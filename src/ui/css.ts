export const UI_CSS = `
.cfu-root{position:absolute;inset:0;pointer-events:none;font:13px/1.35 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Arabic",sans-serif;color:var(--cf-text);
  --cfu-panel:rgba(255,255,255,.94);--cfu-border:rgba(20,20,30,.08);--cfu-shadow:0 1px 2px rgba(0,0,0,.06),0 6px 24px rgba(16,24,40,.08);--cfu-hover:rgba(20,20,30,.06);--cfu-active:rgba(20,20,30,.1);--cfu-muted:rgba(29,29,31,.68);--cfu-pressed:var(--cf-accent-soft);--cfu-pressed-fg:var(--cf-accent-text,var(--cf-accent));--cfu-gap:10px;--cfu-btn:34px;--cfu-radius:12px;
  --cfu-safe-top:env(safe-area-inset-top,0px);--cfu-safe-right:env(safe-area-inset-right,0px);--cfu-safe-bottom:env(safe-area-inset-bottom,0px);--cfu-safe-left:env(safe-area-inset-left,0px);--cfu-safe-start:var(--cfu-safe-left);--cfu-safe-end:var(--cfu-safe-right)}
.cfu-root[data-dir="rtl"]{--cfu-safe-start:var(--cfu-safe-right);--cfu-safe-end:var(--cfu-safe-left)}
.cfu-root[data-theme="dark"]{--cfu-panel:rgba(32,33,37,.94);--cfu-border:rgba(255,255,255,.08);--cfu-shadow:0 1px 2px rgba(0,0,0,.3),0 8px 28px rgba(0,0,0,.35);--cfu-hover:rgba(255,255,255,.07);--cfu-active:rgba(255,255,255,.12);--cfu-muted:rgba(236,236,238,.66)}
.cfu-root.cfu-coarse{--cfu-btn:44px}
.cfu-root *{box-sizing:border-box}
.cfu-root [hidden]{display:none!important}
.cfu-slot{position:absolute;display:flex;gap:var(--cfu-gap);pointer-events:none}
.cfu-slot>*{pointer-events:auto}
.cfu-top-left{inset-block-start:calc(var(--cfu-gap) + var(--cfu-safe-top));inset-inline-start:calc(var(--cfu-gap) + var(--cfu-safe-start));align-items:flex-start}
.cfu-top-center{inset-block-start:calc(var(--cfu-gap) + var(--cfu-safe-top));inset-inline:calc(var(--cfu-gap) + var(--cfu-safe-start)) calc(var(--cfu-gap) + var(--cfu-safe-end));width:max-content;max-width:calc(100% - var(--cfu-gap) * 2 - var(--cfu-safe-left) - var(--cfu-safe-right));margin-inline:auto}
.cfu-top-center .cfu-toolbar{max-width:100%;overflow-x:auto;scrollbar-width:none}
.cfu-top-center .cfu-toolbar::-webkit-scrollbar{display:none}
.cfu-top-right{inset-block-start:calc(var(--cfu-gap) + var(--cfu-safe-top));inset-inline-end:calc(var(--cfu-gap) + var(--cfu-safe-end))}
.cfu-left{inset-block-start:calc(var(--cfu-gap) * 2 + 44px + var(--cfu-safe-top));inset-inline-start:calc(var(--cfu-gap) + var(--cfu-safe-start));bottom:calc(var(--cfu-gap) * 2 + 44px + var(--cfu-safe-bottom));flex-direction:column;align-items:flex-start}
.cfu-right{inset-block-start:calc(var(--cfu-gap) * 2 + 44px + var(--cfu-safe-top));inset-inline-end:calc(var(--cfu-gap) + var(--cfu-safe-end));bottom:calc(var(--cfu-gap) * 2 + 44px + var(--cfu-safe-bottom));flex-direction:column;align-items:flex-end}
.cfu-bottom-left-slot{inset-block-end:calc(var(--cfu-gap) + var(--cfu-safe-bottom));inset-inline-start:calc(var(--cfu-gap) + var(--cfu-safe-start))}
.cfu-bottom-center{inset-block-end:calc(var(--cfu-gap) + var(--cfu-safe-bottom));inset-inline:calc(var(--cfu-gap) + var(--cfu-safe-start)) calc(var(--cfu-gap) + var(--cfu-safe-end));width:max-content;max-width:calc(100% - var(--cfu-gap) * 2 - var(--cfu-safe-left) - var(--cfu-safe-right));margin-inline:auto}
.cfu-bottom-right{inset-block-end:calc(var(--cfu-gap) + var(--cfu-safe-bottom));inset-inline-end:calc(var(--cfu-gap) + var(--cfu-safe-end));align-items:flex-end}
.cfu-panel{background:var(--cfu-panel);border:1px solid var(--cfu-border);border-radius:var(--cfu-radius);box-shadow:var(--cfu-shadow);-webkit-backdrop-filter:blur(14px) saturate(1.4);backdrop-filter:blur(14px) saturate(1.4);display:flex;align-items:center;padding:4px;gap:2px}
@media (prefers-reduced-transparency: reduce){.cfu-panel,.cfu-popover{-webkit-backdrop-filter:none;backdrop-filter:none;--cfu-panel:var(--cf-background)}}
.cfu-btn{appearance:none;border:0;background:transparent;color:inherit;min-width:var(--cfu-btn);height:var(--cfu-btn);border-radius:8px;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:0 6px;cursor:pointer;font:inherit;transition:background-color var(--cf-d-fast) var(--cf-ease-out),transform var(--cf-d-fast) var(--cf-ease-out),color var(--cf-d-fast)}
@media (hover:hover){.cfu-btn:hover:not(:disabled):not([aria-disabled="true"]){background:var(--cfu-hover)}}
.cfu-btn:active:not(:disabled):not([aria-disabled="true"]){transform:scale(.94);background:var(--cfu-active)}
.cfu-btn[aria-pressed="true"],.cfu-btn[aria-checked="true"]{background:var(--cfu-pressed);color:var(--cfu-pressed-fg)}
.cfu-btn:disabled,.cfu-btn[aria-disabled="true"]{opacity:.35;cursor:default}
.cfu-btn:focus-visible,.cfu-swatch:focus-visible,.cfu-menu-item:focus-visible,.cfu-layer:focus-visible,.cfu-page-main:focus-visible,.cfu-input:focus-visible{outline:2px solid var(--cf-accent);outline-offset:1px}
.cfu-btn:focus:not(:focus-visible){outline:none}
.cfu-toast-action:focus-visible{outline:2px solid currentColor;outline-offset:1px}
.cfu-twisty:focus-visible{outline:2px solid var(--cf-accent);outline-offset:1px}
.cfu-icon{flex:none;display:block}
.cfu-root[data-dir="rtl"] .cfu-mirror{transform:scaleX(-1)}
.cfu-root[data-dir="rtl"] .cfu-popover{transform-origin:top right}
.cfu-divider{width:1px;align-self:stretch;margin:4px 3px;background:var(--cfu-border)}
.cfu-toolbar{flex-wrap:nowrap}
.cfu-tools{display:flex;align-items:center;gap:2px}
.cfu-more{min-width:22px;padding:0 2px}
.cfu-toolbar.cfu-readonly .cfu-tool:not([data-tool="select"]):not([data-tool="hand"]),.cfu-toolbar.cfu-readonly .cfu-lock,.cfu-toolbar.cfu-readonly .cfu-more,.cfu-toolbar.cfu-readonly .cfu-more-slot,.cfu-toolbar.cfu-readonly .cfu-divider{display:none}
.cfu-tool-grid{display:grid;grid-template-columns:repeat(5,var(--cfu-btn));gap:2px;padding:4px}
.cfu-topbar{gap:2px}
.cfu-page-btn{max-width:200px;padding:0 8px;font-weight:550}
.cfu-page-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfu-style-panel{flex-direction:column;align-items:stretch;width:224px;max-height:100%;overflow:auto;padding:10px;gap:0;overscroll-behavior:contain;scrollbar-width:thin}
.cfu-style-body{display:flex;flex-direction:column;gap:10px}
.cfu-section-title{font-size:11px;font-weight:600;color:var(--cfu-muted);margin:0 2px 5px;letter-spacing:.01em}
.cfu-options{display:flex;gap:3px;align-items:center}
.cfu-options.cfu-wrap,.cfu-swatches{flex-wrap:wrap}
.cfu-flip .cfu-opt svg{transform:scaleX(-1)}
.cfu-opt{min-width:30px;height:30px;padding:0 4px;font-weight:600;font-size:12px}
.cfu-coarse .cfu-opt{min-width:44px;height:44px}
.cfu-swatch{appearance:none;width:24px;height:24px;border-radius:50%;border:2px solid transparent;padding:0;cursor:pointer;background:var(--sw);box-shadow:inset 0 0 0 1px rgba(0,0,0,.12);transition:transform var(--cf-d-fast) var(--cf-ease-out)}
.cfu-coarse .cfu-swatch{width:34px;height:34px}
@media (hover:hover){.cfu-swatch:hover{transform:scale(1.1)}}
/* Coarse pointers: keep the visible dot, grow the tappable area to 44px. */
.cfu-coarse .cfu-swatch,.cfu-coarse .cfu-custom-color{position:relative}
.cfu-coarse .cfu-swatch::after,.cfu-coarse .cfu-custom-color::after{content:"";position:absolute;inset:-5px}
.cfu-coarse .cfu-more{min-width:var(--cfu-btn)}
.cfu-coarse .cfu-page-row{height:44px}
.cfu-coarse .cfu-page-row .cfu-btn{min-width:44px;height:44px}
.cfu-coarse .cfu-layer-toggle{min-width:44px;height:44px}
.cfu-coarse .cfu-twisty{position:relative}
.cfu-coarse .cfu-twisty::after{content:"";position:absolute;inset:-15px}
.cfu-coarse .cfu-palette-row{height:44px}
.cfu-coarse .cfu-toast-action{min-height:44px}
.cfu-coarse .cfu-input,.cfu-coarse .cfu-palette-input,.cfu-coarse .cfu-range{min-height:44px}
.cfu-swatch[aria-checked="true"]{border-color:var(--cf-panel,var(--cf-background));box-shadow:0 0 0 2px var(--cf-accent),inset 0 0 0 1px rgba(0,0,0,.12)}
.cfu-swatch-auto{background:conic-gradient(var(--cf-c-red),var(--cf-c-yellow),var(--cf-c-green),var(--cf-c-blue),var(--cf-c-violet),var(--cf-c-red))}
.cfu-custom-color{position:relative;width:24px;height:24px;border-radius:50%;border:1.5px dashed var(--cfu-muted);display:inline-flex;align-items:center;justify-content:center;color:var(--cfu-muted);cursor:pointer}
.cfu-coarse .cfu-custom-color{width:34px;height:34px}
.cfu-custom-color.cfu-checked{border:2px solid var(--cf-background);background:var(--sw);box-shadow:0 0 0 2px var(--cf-accent);color:transparent}
.cfu-custom-color:focus-within{outline:2px solid var(--cf-accent);outline-offset:1px}
.cfu-color-input{position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer;border:0;padding:0}
.cfu-range-row{display:flex;align-items:center;gap:8px}
.cfu-range{flex:1;accent-color:var(--cf-accent)}
.cfu-range-out{font-variant-numeric:tabular-nums;min-width:36px;text-align:end;color:var(--cfu-muted);font-size:12px}
.cfu-bottom-left{display:flex;gap:var(--cfu-gap)}
.cfu-zoom-pct{min-width:54px;font-variant-numeric:tabular-nums;font-size:12px;font-weight:550}
.cfu-top-right-row{display:flex;gap:var(--cfu-gap);align-items:center}
.cfu-popover{position:absolute;z-index:40;pointer-events:auto;background:var(--cfu-panel);border:1px solid var(--cfu-border);border-radius:var(--cfu-radius);box-shadow:var(--cfu-shadow),0 16px 40px rgba(16,24,40,.12);-webkit-backdrop-filter:blur(16px) saturate(1.4);backdrop-filter:blur(16px) saturate(1.4);opacity:0;transform:scale(.97);transform-origin:top left;transition:opacity var(--cf-d-fast) var(--cf-ease-out),transform var(--cf-d-fast) var(--cf-ease-out);max-height:calc(100% - 16px);overflow:auto}
.cfu-popover.cfu-open{opacity:1;transform:none}
.cfu-menu{display:flex;flex-direction:column;padding:4px;min-width:220px}
.cfu-menu-item{appearance:none;border:0;background:transparent;color:inherit;font:inherit;display:flex;align-items:center;gap:8px;padding:0 8px;height:32px;border-radius:7px;cursor:pointer;text-align:start;width:100%}
.cfu-coarse .cfu-menu-item{height:44px}
.cfu-menu-item:hover:not(:disabled),.cfu-menu-item:focus-visible{background:var(--cfu-hover)}
.cfu-menu-item:disabled{opacity:.4;cursor:default}
.cfu-menu-item.cfu-danger{color:var(--cf-c-red)}
.cfu-menu-icon{width:16px;height:16px;display:inline-flex;flex:none;color:var(--cfu-muted)}
.cfu-menu-item[aria-checked="true"] .cfu-menu-icon{color:var(--cf-accent)}
.cfu-menu-label{flex:1;white-space:nowrap}
.cfu-menu-chev{color:var(--cfu-muted);display:inline-flex}
.cfu-menu-heading{font-size:11px;font-weight:600;color:var(--cfu-muted);padding:8px 8px 4px}
.cfu-sep{height:1px;background:var(--cfu-border);margin:4px 2px}
.cfu-kbd{direction:ltr;unicode-bidi:isolate;font:500 11px/1 ui-sans-serif,system-ui,sans-serif;color:var(--cfu-muted);background:var(--cfu-hover);border-radius:5px;padding:3px 5px;white-space:nowrap;font-variant-numeric:tabular-nums}
.cfu-tooltip{position:absolute;left:0;top:0;z-index:60;background:#1d1d1f;color:#fff;border-radius:7px;padding:5px 8px;font-size:12px;display:flex;gap:8px;align-items:center;pointer-events:none;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.2)}
.cfu-tooltip .cfu-kbd{background:rgba(255,255,255,.14);color:rgba(255,255,255,.85)}
.cfu-root[data-theme="dark"] .cfu-tooltip{background:#ececee;color:#1d1d1f}
.cfu-root[data-theme="dark"] .cfu-tooltip .cfu-kbd{background:rgba(0,0,0,.08);color:rgba(0,0,0,.6)}
.cfu-pages-menu{min-width:240px}
.cfu-pages{display:flex;flex-direction:column;max-height:300px;overflow:auto}
.cfu-page-row{display:flex;align-items:center;gap:8px;height:34px;padding-block:0;padding-inline:8px 4px;border-radius:7px;cursor:pointer}
.cfu-page-row:hover{background:var(--cfu-hover)}
.cfu-page-row.cfu-current{font-weight:600}
.cfu-page-main{appearance:none;border:0;background:transparent;color:inherit;font:inherit;font-weight:inherit;display:flex;align-items:center;gap:8px;flex:1;min-width:0;height:100%;padding:0;text-align:start;cursor:pointer;border-radius:6px}
.cfu-page-row.cfu-current .cfu-page-main>span:first-child{color:var(--cf-accent)}
.cfu-page-label{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfu-page-row .cfu-btn{min-width:28px;height:28px;opacity:.6}
.cfu-input{font:inherit;color:inherit;background:var(--cf-background);border:1px solid var(--cfu-border);border-radius:7px;padding:5px 8px;outline:none;width:100%;font-size:16px}
@media (pointer:fine){.cfu-input{font-size:13px}}
.cfu-backdrop{position:absolute;inset:0;z-index:50;background:rgba(10,10,20,.2);display:flex;align-items:flex-start;justify-content:center;padding-block:calc(10vh + var(--cfu-safe-top)) calc(16px + var(--cfu-safe-bottom));padding-inline:calc(16px + var(--cfu-safe-start)) calc(16px + var(--cfu-safe-end));pointer-events:auto;opacity:0;transition:opacity var(--cf-d-base) var(--cf-ease-out)}
.cfu-backdrop.cfu-open{opacity:1}
.cfu-dialog{background:var(--cf-background);color:var(--cf-text);border:1px solid var(--cfu-border);border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.25);width:min(560px,100%);max-height:80vh;overflow:auto;padding:14px 16px 16px;transform:translateY(6px) scale(.98);transition:transform var(--cf-d-base) var(--cf-ease-out)}
.cfu-dialog:focus{outline:none}
.cfu-dialog.cfu-wide{width:min(860px,100%)}
.cfu-backdrop.cfu-open .cfu-dialog{transform:none}
.cfu-dialog-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
.cfu-dialog-head h2{font-size:15px;margin:0;font-weight:650}
.cfu-palette-search{display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--cfu-border);padding:2px 4px 10px;color:var(--cfu-muted)}
.cfu-palette-input{flex:1;font:inherit;font-size:16px;border:0;outline:0;background:transparent;color:var(--cf-text)}
.cfu-palette-list{max-height:52vh;overflow:auto;margin-top:6px}
.cfu-palette-row{display:flex;align-items:center;gap:10px;height:36px;padding:0 8px;border-radius:8px;cursor:pointer}
.cfu-palette-row.cfu-active{background:var(--cfu-pressed)}
.cfu-palette-label{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cfu-palette-label mark{background:none;color:var(--cf-accent-text,var(--cf-accent));font-weight:650}
.cfu-palette-hint{color:var(--cfu-muted);font-size:11px;text-transform:capitalize}
.cfu-palette-empty{padding:20px 8px;color:var(--cfu-muted)}
.cfu-shortcuts{columns:3 220px;column-gap:24px;margin-top:12px}
.cfu-shortcut-group{break-inside:avoid;margin-bottom:14px}
.cfu-shortcut-group h3{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--cfu-muted);margin:0 0 6px}
.cfu-shortcut-row{display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid var(--cfu-border)}
.cfu-toasts{position:absolute;bottom:calc(64px + var(--cfu-safe-bottom));left:50%;transform:translateX(-50%);display:flex;flex-direction:column;gap:8px;align-items:center;z-index:45;pointer-events:none}
.cfu-mobile .cfu-toasts{bottom:auto;top:calc(var(--cfu-safe-top) + 64px)}
.cfu-toast{pointer-events:auto;display:flex;align-items:center;gap:12px;background:#1d1d1f;color:#fff;border-radius:12px;padding-block:9px;padding-inline:14px 10px;box-shadow:0 8px 28px rgba(0,0,0,.25);opacity:0;transform:translateY(8px) scale(.98);transition:opacity var(--cf-d-base) var(--cf-ease-out),transform var(--cf-d-base) var(--cf-ease-out);max-width:min(440px,90vw)}
.cfu-root[data-theme="dark"] .cfu-toast{background:#ececee;color:#1d1d1f}
.cfu-toast.cfu-open{opacity:1;transform:none}
.cfu-toast.cfu-error{background:#b42318}
.cfu-root[data-theme="dark"] .cfu-toast.cfu-error{background:#b42318;color:#fff}
.cfu-root[data-theme="dark"] .cfu-toast.cfu-error .cfu-toast-action{background:rgba(255,255,255,.16)}
.cfu-toast-action{appearance:none;border:0;background:rgba(255,255,255,.14);color:inherit;font:inherit;font-weight:650;border-radius:8px;padding:5px 10px;cursor:pointer}
.cfu-root[data-theme="dark"] .cfu-toast-action{background:rgba(0,0,0,.08)}
.cfu-layers{flex-direction:column;align-items:stretch;width:260px;max-height:100%;padding:0;overflow:hidden}
.cfu-panel-head{display:flex;align-items:center;justify-content:space-between;padding-block:6px;padding-inline:12px 6px;border-bottom:1px solid var(--cfu-border)}
.cfu-panel-head h2{font-size:13px;margin:0;font-weight:650}
.cfu-layers-list{overflow:auto;padding:4px;overscroll-behavior:contain;position:relative}
.cfu-layer{display:flex;align-items:center;gap:6px;height:30px;padding-inline-end:4px;border-radius:7px;cursor:default;position:relative}
.cfu-coarse .cfu-layer{height:44px}
.cfu-layer:hover{background:var(--cfu-hover)}
.cfu-layer.cfu-selected{background:var(--cfu-pressed)}
.cfu-layer.cfu-hidden .cfu-layer-name,.cfu-layer.cfu-hidden .cfu-layer-icon{opacity:.4}
.cfu-layer.cfu-dragging{opacity:.4}
.cfu-layer.cfu-drop-before{box-shadow:inset 0 2px 0 var(--cf-accent)}
.cfu-layer.cfu-drop-after{box-shadow:inset 0 -2px 0 var(--cf-accent)}
.cfu-layer.cfu-drop-into{outline:2px solid var(--cf-accent);outline-offset:-2px}
.cfu-layer-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfu-layer-icon{display:inline-flex;color:var(--cfu-muted)}
.cfu-layer-badge{font-size:10px;font-weight:700;color:var(--cfu-muted);border:1px solid var(--cfu-border);border-radius:4px;padding:0 3px}
.cfu-layer-toggle{min-width:24px;height:24px;opacity:0}
.cfu-layer:hover .cfu-layer-toggle,.cfu-layer:focus-within .cfu-layer-toggle,.cfu-layer.cfu-hidden .cfu-layer-toggle,.cfu-layer.cfu-locked .cfu-layer-toggle,.cfu-coarse .cfu-layer-toggle{opacity:.8}
.cfu-twisty{appearance:none;border:0;background:none;color:var(--cfu-muted);width:14px;height:14px;padding:0;display:inline-flex;cursor:pointer;flex:none}
.cfu-layer-input{height:24px;padding:2px 6px}
.cfu-empty{padding:16px;color:var(--cfu-muted);text-align:center}
.cfu-minimap{padding:4px}
.cfu-minimap-canvas{display:block;border-radius:8px;cursor:pointer;touch-action:none}
.cfu-empty-hint{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);text-align:center;pointer-events:none;color:var(--cfu-muted);animation:cfu-fade var(--cf-d-slow) var(--cf-ease-out)}
.cfu-empty-title{font:400 28px/1.2 var(--cf-font-hand);color:var(--cf-text);opacity:.55;margin-bottom:8px}
.cfu-empty-sub{font-size:13px;display:flex;gap:4px;align-items:center;justify-content:center;flex-wrap:wrap;max-width:min(90vw,520px)}
@keyframes cfu-fade{from{opacity:0}to{opacity:1}}
.cfu-style-toggle{display:none}
/* Focus mode: only the canvas (and an exit). */
.cfu-focus-mode .cfu-left,.cfu-focus-mode .cfu-right,.cfu-focus-mode .cfu-top-center,.cfu-focus-mode .cfu-bottom-left-slot{display:none}
/* Compact & mobile layouts */
.cfu-compact .cfu-tool[data-tool="diamond"],.cfu-compact .cfu-tool[data-tool="line"],.cfu-compact .cfu-tool[data-tool="note"]{display:none}
.cfu-mobile{--cfu-gap:8px}
.cfu-mobile .cfu-top-center{top:auto;bottom:calc(var(--cfu-safe-bottom) + 8px);max-width:calc(100% - 16px - var(--cfu-safe-left) - var(--cfu-safe-right))}
.cfu-mobile .cfu-toolbar{overflow-x:auto;scrollbar-width:none;max-width:100%}
.cfu-mobile .cfu-toolbar::-webkit-scrollbar{display:none}
.cfu-mobile .cfu-tool[data-tool="diamond"],.cfu-mobile .cfu-tool[data-tool="line"],.cfu-mobile .cfu-tool[data-tool="note"],.cfu-mobile .cfu-tool[data-tool="image"]{display:none}
.cfu-mobile .cfu-bottom-left-slot{bottom:calc(var(--cfu-safe-bottom) + 70px)}
.cfu-mobile .cfu-zoom{display:none}
.cfu-mobile .cfu-bottom-right{bottom:calc(var(--cfu-safe-bottom) + 70px)}
.cfu-mobile .cfu-minimap{display:none}
.cfu-mobile .cfu-style-toggle{display:inline-flex;background:var(--cfu-panel);border:1px solid var(--cfu-border);box-shadow:var(--cfu-shadow);border-radius:50%;width:44px;height:44px}
.cfu-mobile .cfu-left{top:auto;bottom:calc(var(--cfu-safe-bottom) + 124px);inset-inline:calc(8px + var(--cfu-safe-start)) calc(8px + var(--cfu-safe-end))}
.cfu-mobile .cfu-style-panel{width:100%;max-height:44vh;display:none}
.cfu-mobile .cfu-style-panel.cfu-sheet-open{display:flex}
.cfu-mobile .cfu-style-body{flex-direction:row;flex-wrap:wrap;gap:12px}
.cfu-mobile .cfu-right{top:calc(56px + var(--cfu-safe-top));bottom:calc(124px + var(--cfu-safe-bottom))}
.cfu-mobile .cfu-layers{width:min(300px,calc(100vw - 16px))}
.cfu-mobile .cfu-page-btn{max-width:120px}
@media (prefers-reduced-motion: reduce){.cfu-root *{transition-duration:0ms!important;animation-duration:0ms!important}}
/* High contrast (forced colors) drops backgrounds and shadows: say what is on, selected or active with the system's own highlight. */
@media (forced-colors:active){
.cfu-root{forced-color-adjust:auto}
.cfu-btn[aria-pressed="true"],.cfu-btn[aria-checked="true"],.cfu-layer.cfu-selected,.cfu-palette-row.cfu-active{background:Highlight;color:HighlightText}
.cfu-menu-item:focus-visible,.cfu-menu-item:hover:not(:disabled){background:Highlight;color:HighlightText}
.cfu-menu-item:focus-visible .cfu-menu-icon,.cfu-menu-item:hover .cfu-menu-icon,.cfu-menu-item:focus-visible .cfu-kbd{color:HighlightText}
.cfu-swatch,.cfu-custom-color{forced-color-adjust:none}
.cfu-panel,.cfu-popover,.cfu-dialog,.cfu-toast,.cfu-tooltip{border:1px solid CanvasText}
}
`
