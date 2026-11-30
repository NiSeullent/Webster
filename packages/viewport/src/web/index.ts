export { ViewportHost, DefaultEndCard, type ViewportHostProps, type ViewportHandle, type PageKeyRef, type EndCardContext } from './ViewportHost.js';
export {
  DEFAULT_ANCHOR_ATTRIBUTE,
  DEFAULT_CAPTURE_SELECTOR,
  DEFAULT_GESTURE_SELECTOR,
  consumedByTarget,
  findAnchor,
  safeSessionStorage,
} from './dom.js';
export { VIEWPORT_CSS } from './styles.js';
export { browserAppearance, textScaleFromRootFontSize, type AppearanceWindow } from './appearance.js';
export type { PageChangeInfo, NextSiteResult, PrevSiteResult } from '../controller.js';
export type { EngineSite, EnginePage, EndCardAction, EndCardFollow } from '../engine/types.js';
