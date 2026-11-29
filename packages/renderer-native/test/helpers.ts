import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AssetValue, InvokeContext, PlatformActionName, PlatformHost, PlatformResult, RuntimeDiagnostic, SiteContext, Viewer, WirDocument } from '@webster/wir';
import { createRuntime, type CreateRuntimeOptions, type WebsterRuntime } from '@webster/runtime';
import { nativeSupportsComponent } from '../src/index.js';

export const FIXTURE_NAMES = ['business-shop', 'portfolio-components', 'profile-basic', 'story-three-pages'] as const;

export function fixture(name: string): WirDocument {
  return JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'wir', 'fixtures', 'valid', `${name}.wir.json`), 'utf8')) as WirDocument;
}

export class TestHost implements PlatformHost {
  calls: Array<{ method: string; args: unknown[] }> = [];
  diagnostics: RuntimeDiagnostic[] = [];
  clock = 1_700_000_000_000;
  invokeImpl: (a: PlatformActionName, args: unknown) => Promise<PlatformResult> = async () => ({ ok: true });
  viewer: Viewer = {
    authenticated: true,
    userId: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW',
    handle: 'v',
    displayName: 'V',
    isOwner: false,
    relation: { following: false, followedBy: false, friends: false },
    locale: 'en-US',
    timeZone: 'Asia/Seoul',
    appearance: { colorScheme: 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1.5 },
    dataSaver: false,
    singleKeyShortcuts: true,
  };
  site: SiteContext = {
    siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4',
    pageId: 'home',
    buildId: 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5',
    ownerId: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VX',
    kind: 'profile',
    mode: 'feed',
    visibility: 'public',
    pageIndex: 0,
    pageCount: 1,
    storyId: null,
    shareUrl: 'https://webster.test/s/sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4',
  };
  of(method: string) {
    return this.calls.filter((c) => c.method === method);
  }
  invoke(action: PlatformActionName, args: never, ctx: InvokeContext): Promise<never> {
    this.calls.push({ method: 'invoke', args: [action, args, ctx] });
    return this.invokeImpl(action, args) as Promise<never>;
  }
  async navigatePage(t: unknown) {
    this.calls.push({ method: 'navigatePage', args: [t] });
    return { ok: true as const, data: { pageId: 'x', pageIndex: 0 } };
  }
  async openUrl(url: string, o: unknown) {
    this.calls.push({ method: 'openUrl', args: [url, o] });
    return { ok: true as const, data: { opened: true } };
  }
  async share(t: unknown) {
    this.calls.push({ method: 'share', args: [t] });
    return { ok: true as const, data: { completed: true } };
  }
  async copy(text: string) {
    this.calls.push({ method: 'copy', args: [text] });
    return { ok: true as const };
  }
  toast(m: string, o?: unknown) {
    this.calls.push({ method: 'toast', args: [m, o] });
  }
  assetUrl(a: AssetValue, o?: { width?: number }) {
    return `https://media.webster.test/${encodeURIComponent(a.ref)}?w=${o?.width ?? 0}`;
  }
  getViewer() {
    return this.viewer;
  }
  getSiteContext() {
    return this.site;
  }
  reportDiagnostic(d: RuntimeDiagnostic) {
    this.diagnostics.push(d);
  }
  now() {
    return this.clock;
  }
}

export function runtimeFor(doc: WirDocument, opts: Partial<CreateRuntimeOptions> = {}): { rt: WebsterRuntime; host: TestHost } {
  const host = (opts.host as TestHost | undefined) ?? new TestHost();
  const rt = createRuntime({ wir: doc, host, scheduleFrame: (cb) => cb(), websterOrigins: ['https://webster.test'], supportsComponent: nativeSupportsComponent, ...opts });
  return { rt, host };
}

export const tick = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
