/**
 * @webster/renderer-web — React 19 DOM renderer of the Webster system components.
 * SSR-safe: no `window`/`document` access at import time.
 */
export { WebsterPage, WebsterCanvas, siteBodyFont, type WebsterPageProps, type WebsterCanvasProps } from './WebsterPage.js';
export { WEB_COMPONENTS, webSupportsComponent } from './registry.js';
export { NodeView, Icon, type NodeProps } from './render.js';
export { STYLESHEET, CANVAS_STYLES, rootVars, cssDim } from './styles.js';
export type { WebRenderCtx } from './context.js';
export { srcSet, blurhashDataUrl } from './components/media.js';
export { TABBABLE, tabbables } from './a11y.js';

/** Data attribute on elements that claim horizontal gestures (viewport.md V-7.1). Values: `x` (horizontal), `xy` (both, V-7.2). */
export const GESTURE_ATTRIBUTE = 'data-wv-gesture';
