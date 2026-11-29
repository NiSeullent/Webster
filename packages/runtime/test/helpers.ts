import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AssetValue,
  HostChange,
  InvokeContext,
  PageTarget,
  PlatformActionName,
  PlatformHost,
  PlatformResult,
  RenderNode,
  RuntimeDiagnostic,
  ShareTarget,
  SiteContext,
  Viewer,
  WirDocument,
} from '@webster/wir';
import { createRuntime, type CreateRuntimeOptions, type WebsterRuntime } from '../src/index.js';

export const FIXTURES = join(import.meta.dirname, '..', '..', 'wir', 'fixtures', 'valid');

export function loadFixtures(): Array<{ name: string; doc: WirDocument }> {
  return readdirSync(FIXTURES)
    .filter((f) => f.endsWith('.wir.json'))
    .sort()
    .map((f) => ({ name: f.replace(/\.wir\.json$/, ''), doc: JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) as WirDocument }));
}

export function fixture(name: string): WirDocument {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.wir.json`), 'utf8')) as WirDocument;
}

export interface Call {
  method: string;
  args: unknown[];
}

/** A fully observable PlatformHost with a controllable clock and invoke results. */
export class FakeHost implements PlatformHost {
  calls: Call[] = [];
  diagnostics: RuntimeDiagnostic[] = [];
  clock = 1_700_000_000_000;
  invokeImpl: (action: PlatformActionName, args: unknown, ctx: InvokeContext) => Promise<PlatformResult> = async () => ({ ok: true });
  listeners = new Set<(c: HostChange) => void>();
  viewer: Viewer = {
    authenticated: true,
    userId: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW',
    handle: 'viewer',
    displayName: 'Viewer',
    isOwner: false,
    relation: { following: false, followedBy: true, friends: false },
    locale: 'ko-KR',
    timeZone: 'Asia/Seoul',
    appearance: { colorScheme: 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1 },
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

  private rec(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }
  callsOf(method: string): Call[] {
    return this.calls.filter((c) => c.method === method);
  }
  invoke<A extends PlatformActionName>(action: A, args: never, ctx: InvokeContext): Promise<never> {
    this.rec('invoke', action, args, ctx);
    return this.invokeImpl(action, args, ctx) as Promise<never>;
  }
  async navigatePage(target: PageTarget): Promise<PlatformResult<{ pageId: string; pageIndex: number }>> {
    this.rec('navigatePage', target);
    return { ok: true, data: { pageId: 'x', pageIndex: 0 } };
  }
  async openUrl(url: string, options: { external: boolean }): Promise<PlatformResult<{ opened: boolean }>> {
    this.rec('openUrl', url, options);
    return { ok: true, data: { opened: true } };
  }
  async share(target: ShareTarget): Promise<PlatformResult<{ completed: boolean }>> {
    this.rec('share', target);
    return { ok: true, data: { completed: true } };
  }
  async copy(text: string): Promise<PlatformResult> {
    this.rec('copy', text);
    return { ok: true };
  }
  toast(message: string, options?: unknown): void {
    this.rec('toast', message, options);
  }
  assetUrl(asset: AssetValue, options?: { width?: number }): string {
    return `https://media.webster.test/${encodeURIComponent(asset.ref)}?w=${options?.width ?? 0}`;
  }
  getViewer(): Viewer {
    return this.viewer;
  }
  getSiteContext(): SiteContext {
    return this.site;
  }
  reportDiagnostic(d: RuntimeDiagnostic): void {
    this.diagnostics.push(d);
  }
  now(): number {
    return this.clock;
  }
  subscribe(listener: (c: HostChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(c: HostChange): void {
    for (const l of this.listeners) l(c);
  }
  codes(): string[] {
    return this.diagnostics.map((d) => d.code);
  }
}

/** Synchronous frame scheduler for deterministic tests. */
export function makeRuntime(doc: WirDocument, opts: Partial<CreateRuntimeOptions> & { host?: FakeHost } = {}): { rt: WebsterRuntime; host: FakeHost } {
  const host = opts.host ?? new FakeHost();
  const rt = createRuntime({ wir: doc, host, mode: 'feed', scheduleFrame: (cb) => cb(), websterOrigins: ['https://webster.test'], ...opts });
  return { rt, host };
}

/** Find the first node matching a predicate (depth-first). */
export function find(root: RenderNode, pred: (n: RenderNode) => boolean): RenderNode | undefined {
  if (pred(root)) return root;
  for (const c of root.children) {
    const r = find(c, pred);
    if (r) return r;
  }
  return undefined;
}

export function findAll(root: RenderNode, pred: (n: RenderNode) => boolean, out: RenderNode[] = []): RenderNode[] {
  if (pred(root)) out.push(root);
  for (const c of root.children) findAll(c, pred, out);
  return out;
}

export function text(root: RenderNode): string {
  return findAll(root, (n) => n.type === '#text')
    .map((n) => n.props.value as string)
    .join('|');
}

export function tap(rt: WebsterRuntime, host: FakeHost, node: RenderNode, event = 'tap', payload: Record<string, unknown> = {}, userGesture = true): void {
  const h = node.handlers[event];
  if (!h) throw new Error(`node ${node.type} has no ${event} handler`);
  rt.dispatch({ handlerId: h.id, event, payload: payload as never, userGesture, timestamp: host.now() });
}

export const flushPromises = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Minimal valid WIR document builder for tests. */
export function doc(partial: Partial<WirDocument> & { pages: WirDocument['pages'] }): WirDocument {
  const base = fixture('profile-basic');
  return {
    wir: '1.0',
    lang: '1.0',
    site: { title: 'Test', kind: 'page', lang: 'en' },
    design: base.design,
    types: {},
    consts: [],
    state: [],
    actions: [],
    components: {},
    assets: [],
    ...partial,
  };
}

export const L = {
  str: (v: string) => ({ k: 'lit', t: 'string', v }) as const,
  int: (v: number) => ({ k: 'lit', t: 'int', v }) as const,
  float: (v: number) => ({ k: 'lit', t: 'float', v }) as const,
  bool: (v: boolean) => ({ k: 'lit', t: 'bool', v }) as const,
  none: () => ({ k: 'lit', t: 'none', v: null }) as const,
  enum: (v: string) => ({ k: 'lit', t: 'enum', v }) as const,
  url: (v: string) => ({ k: 'lit', t: 'url', v }) as const,
  px: (v: number) => ({ k: 'lit', t: 'length', v, unit: 'px' }) as const,
  site: (name: string) => ({ k: 'var', scope: 'site', name }) as const,
  page: (name: string) => ({ k: 'var', scope: 'page', name }) as const,
  local: (name: string) => ({ k: 'var', scope: 'local', name }) as const,
};

export function page(id: string, body: unknown[], extra: Record<string, unknown> = {}): WirDocument['pages'][number] {
  return { id, title: id, slug: id.toLowerCase().replace(/_/g, '-'), state: [], actions: [], body: body as never, ...extra } as WirDocument['pages'][number];
}
