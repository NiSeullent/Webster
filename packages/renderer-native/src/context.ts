/** Per-page render context shared by every native component. */
import type { ComponentType } from 'react';
import type { AssetUrlOptions, AssetValue, RenderNode, RenderValue, ViewerAppearance } from '@webster/wir';
import type { FormatLang, Theme, UiLang, WebsterRuntime } from '@webster/runtime';

/** Props an app-provided media player receives (Expo: wrap expo-video / expo-audio). */
export interface MediaPlayerProps {
  kind: 'video' | 'audio';
  uri: string;
  posterUri?: string | undefined;
  autoplay: boolean;
  muted: boolean;
  loop: boolean;
  controls: boolean;
  paused: boolean;
  accessibilityLabel?: string | undefined;
  onPlay(): void;
  onPause(): void;
  onEnd(): void;
}

export interface NativeRenderCtx {
  readonly instance: WebsterRuntime;
  readonly pageKey: string;
  readonly theme: Theme;
  readonly appearance: ViewerAppearance;
  readonly uiLang: UiLang;
  readonly formatLang: FormatLang;
  readonly inert: boolean;
  readonly hasH1: boolean;
  /** Canvas W×H for `vw`/`vh` (design.md D-10.10). */
  readonly canvas: { width: number; height: number };
  readonly insets: { top: number; right: number; bottom: number; left: number };
  readonly dpr: number;
  dispatch(node: RenderNode, event: string, payload?: Record<string, RenderValue>, userGesture?: boolean, path?: string): void;
  assetUrl(asset: AssetValue, opts?: AssetUrlOptions): string;
  now(): number;
  scopeFont(family: string): string;
  onGestureCapture(active: boolean): void;
  /** A nested vertical scroller moved its content during the current gesture (viewport.md V-7.4). */
  markNestedScroll(): void;
  /** Scroll anchor of a top-level node: key path, offset from the page content top, height; null removes (V-9.2). */
  reportAnchor(key: string, top: number | null, height?: number): void;
  report(code: 'WR4002' | 'WR4003' | 'WR4005', path: string, detail?: string): void;
  /** Optional media players supplied by the app (no native modules are bundled here). */
  readonly media?: { Video?: ComponentType<MediaPlayerProps>; Audio?: ComponentType<MediaPlayerProps> } | undefined;
  /** Open an in-canvas overlay (Sheet, Gallery viewer); rendered by WebsterPage above the page content. */
  setOverlay(key: string, el: unknown | null): void;
}
