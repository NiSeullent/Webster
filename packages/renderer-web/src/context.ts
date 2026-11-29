/**
 * Per-page render context shared by every web component.
 */
import type { AssetUrlOptions, AssetValue, RenderNode, RenderValue, ViewerAppearance } from '@webster/wir';
import type { FormatLang, Theme, UiLang, WebsterRuntime } from '@webster/runtime';

export interface WebRenderCtx {
  readonly instance: WebsterRuntime;
  readonly pageKey: string;
  readonly theme: Theme;
  readonly appearance: ViewerAppearance;
  readonly uiLang: UiLang;
  readonly formatLang: FormatLang;
  /** Off-screen mounted page: no events, media paused (viewport.md V-10.3). */
  readonly inert: boolean;
  /** The page already has a level-1 Heading (ProfileHeader uses h2 then). */
  readonly hasH1: boolean;
  /** Stable DOM id prefix for this page. */
  readonly idPrefix: string;
  /** Safe-area / chrome insets of the canvas (design.md §10.2). */
  readonly insets: { top: number; right: number; bottom: number; left: number };
  /** Dispatch a component event of `node` into the runtime. */
  dispatch(node: RenderNode, event: string, payload?: Record<string, RenderValue>, userGesture?: boolean, path?: string): void;
  assetUrl(asset: AssetValue, opts?: AssetUrlOptions): string;
  now(): number;
  /** Scoped family name for project font assets (design.md D-4.19). */
  scopeFont(family: string): string;
  /** A component captured a gesture in both axes (viewport.md V-7.2). */
  onGestureCapture(active: boolean): void;
  /** Report a renderer diagnostic (WR4002, WR4003, WR4005). */
  report(code: 'WR4002' | 'WR4003' | 'WR4005', path: string, detail?: string): void;
  /** Previous measured heights of top-level children (error boundary placeholder height, R-9.4). */
  readonly heights: Map<string, number>;
}

/** Stable short hash (djb2, base36) for DOM ids derived from identity paths. */
export function hashPath(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function domId(ctx: WebRenderCtx, path: string, suffix = ''): string {
  return `${ctx.idPrefix}-${hashPath(path)}${suffix ? `-${suffix}` : ''}`;
}
