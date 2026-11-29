/**
 * @webster/runtime — platform-neutral Webster runtime (docs/spec/runtime.md).
 *
 * Main entry: `createRuntime({ bundle | wir, host, ... })` → `WebsterRuntime` (implements host.ts `RuntimeInstance`).
 * Shared renderer logic (layout, a11y, icons, QR, rich text, formatting, canvas formulas) is exported too so that
 * renderer-web and renderer-native cannot drift.
 */
export * from './runtime.js';
export * from './values.js';
export * from './diagnostics.js';
export * from './format.js';
export * from './builtins.js';
export * from './url.js';
export * from './design.js';
export * from './canvas.js';
export * from './components.js';
export * from './actions.js';
export * from './a11y.js';
export * from './i18n.js';
export * from './richtext.js';
export * from './layout.js';
export * from './icons.js';
export * from './qr.js';
export * from './blurhash.js';
export { evaluate, buildAssets, type Env, type EvalContext } from './eval.js';
export { GESTURE_WINDOW_MS, INVOKE_THROTTLE, splitPath, findByPath, type Effect } from './exec.js';
export { deepEqualRender, FOLLOWUP_EVENT, type HandlerEntry, type HandlerAction, type RenderStats, type SocialSnapshot } from './render.js';
export { StateStore, Transaction, updateAtPath } from './state.js';
export { componentSampleDoc } from './samples.js';
