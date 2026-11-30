/**
 * Static CSS of the web binding (service UI chrome only; site content is never styled here, design.md D-2.4).
 * The next-page hint is drawn over site content and inherits the canvas root's (site body) font, not the service font
 * (A8.1); the end card, toasts and buttons are service UI.
 * Service tokens come from `--wui-*` custom properties (`@webster/design/service`) with fallbacks.
 */
export const VIEWPORT_CSS = `
[data-wv-viewport]{position:relative;overflow:hidden;width:100%;height:100%;overscroll-behavior:none;container-type:size;contain:strict;isolation:isolate;-webkit-tap-highlight-color:transparent;background:var(--wv-color-surface,transparent)}
[data-wv-surface]{position:absolute;inset:0;backface-visibility:hidden;will-change:transform;contain:strict}
[data-wv-surface][data-wv-role="current"]{z-index:2}
[data-wv-surface][data-wv-role="incoming"]{z-index:3}
[data-wv-scroller]{position:absolute;inset:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior-y:none;-webkit-overflow-scrolling:touch}
[data-wv-viewport][data-wv-chain="1"] [data-wv-scroller]{overscroll-behavior-y:auto}
[data-wv-quiet-focus]:focus{outline:none}
.wv-vh{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0 0 0 0)!important;white-space:nowrap!important;border:0!important}
.wv-skip{position:absolute;left:8px;top:8px;z-index:20;min-width:44px;min-height:44px;padding:10px 16px;border-radius:var(--wui-radius-full,999px);border:0;background:var(--wui-color-primary,#2F45C6);color:var(--wui-color-on-primary,#FFF);font:600 14px/1.3 var(--wui-font-ui,system-ui,sans-serif);transform:translateY(-200%);opacity:0;pointer-events:none}
.wv-skip:focus,.wv-skip:focus-visible{transform:none;opacity:1;pointer-events:auto;outline:3px solid var(--wui-color-focus,#2F45C6);outline-offset:2px}
.wv-card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:32px 24px;text-align:center;background:var(--wui-color-bg,#F5F5F7);color:var(--wui-color-text,#111114);font:400 15px/1.45 var(--wui-font-ui,system-ui,sans-serif)}
.wv-card h2{margin:0;font-size:22px;line-height:1.3;font-weight:700}
.wv-card p{margin:0;color:var(--wui-color-text-muted,#55565E)}
.wv-card .wv-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
.wv-btn{min-height:44px;min-width:44px;padding:10px 18px;border-radius:var(--wui-radius-full,999px);border:1px solid var(--wui-color-outline,#8A8C95);background:var(--wui-color-surface,#FFF);color:var(--wui-color-text,#111114);font:600 14px/1.2 var(--wui-font-ui,system-ui,sans-serif);cursor:pointer}
.wv-btn[data-primary]{background:var(--wui-color-primary,#2F45C6);border-color:transparent;color:var(--wui-color-on-primary,#FFF)}
.wv-btn:focus-visible{outline:3px solid var(--wui-color-focus,#2F45C6);outline-offset:2px}
.wv-skeleton{width:70%;max-width:320px;height:14px;border-radius:7px;background:var(--wui-color-outline,#8A8C95);opacity:.25}
.wv-indicator{position:absolute;left:50%;z-index:10;display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;background:var(--wui-color-surface-raised,#FFF);color:var(--wui-color-text,#111114);box-shadow:0 4px 16px #0000002E;font-family:inherit;font-weight:600;font-size:13px;line-height:1.2;transform:translateX(-50%);opacity:0;pointer-events:none;transition:opacity 120ms linear}
.wv-indicator[data-dir="next"]{bottom:calc(16px + var(--wv-inset-bottom,0px))}
.wv-indicator[data-dir="prev"]{top:calc(16px + var(--wv-inset-top,0px))}
.wv-indicator[data-armed="1"]{background:var(--wui-color-primary,#2F45C6);color:var(--wui-color-on-primary,#FFF)}
.wv-indicator .wv-bar{width:40px;height:4px;border-radius:2px;background:currentColor;opacity:.3;overflow:hidden;position:relative}
.wv-indicator .wv-bar>i{position:absolute;inset:0;background:currentColor;transform-origin:left;transform:scaleX(0)}
.wv-pill{position:absolute;left:50%;bottom:12px;z-index:10;display:flex;align-items:center;gap:4px;padding:0 4px;border-radius:999px;background:var(--wui-color-surface-raised,#FFF);color:var(--wui-color-text,#111114);box-shadow:0 2px 10px #00000026;transform:translateX(-50%);font:600 14px/1 var(--wui-font-ui,system-ui,sans-serif)}
.wv-pill button{min-width:44px;min-height:44px;border:0;background:transparent;color:inherit;font:inherit;font-size:20px;cursor:pointer}
.wv-toast{position:absolute;left:16px;right:16px;bottom:24px;z-index:12;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-radius:12px;background:var(--wui-color-text,#111114);color:var(--wui-color-bg,#F5F5F7);font:500 14px/1.3 var(--wui-font-ui,system-ui,sans-serif)}
@media (prefers-color-scheme: dark){[data-wv-viewport]:not([data-wui-scheme=light]) .wv-card{background:var(--wui-color-bg,#0B0B0D);color:var(--wui-color-text,#F3F3F6)}[data-wv-viewport]:not([data-wui-scheme=light]) .wv-card p{color:var(--wui-color-text-muted,#A7A8B0)}[data-wv-viewport]:not([data-wui-scheme=light]) .wv-btn{background:var(--wui-color-surface,#161619);color:var(--wui-color-text,#F3F3F6)}}
@media (forced-colors: active){.wv-indicator,.wv-pill,.wv-btn{border:1px solid CanvasText}}
`;
