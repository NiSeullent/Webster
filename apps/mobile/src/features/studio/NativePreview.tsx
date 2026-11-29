/**
 * Studio preview on mobile: the server compiles the working copy in its sandbox (compileSite, kind preview), the app
 * downloads and verifies the bundle and renders it with @webster/runtime + @webster/renderer-native inside the
 * viewport engine's native host in **preview** mode (platform actions are simulated, runtime.md §7.4).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Share, View, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { Schema } from '@webster/sdk';
import { createApiPlatformHost } from '@webster/sdk/platform-host';
import { createRuntime, type WebsterRuntime } from '@webster/runtime';
import { WebsterPage, nativeSupportsComponent } from '@webster/renderer-native';
import { NativeViewportHost, type EngineSite, type NativeViewportHandle as ViewportHandle } from '@webster/viewport/native';
import { api } from '@/lib/api';
import { API_ORIGIN } from '@/lib/config';
import { Text } from '@/ui';
import { errorText } from './errors';

export interface PreviewState {
  build: Schema<'Build'> | null;
  error: string | null;
  loading: boolean;
}

/** Compile the working copy on the server and load the bundle. `nonce` re-runs it (after saving). */
export function usePreviewBuild(siteId: string, nonce: number): PreviewState & { runtimeBundle: Uint8Array | null } {
  const [st, setSt] = useState<PreviewState & { runtimeBundle: Uint8Array | null }>({ build: null, error: null, loading: true, runtimeBundle: null });
  useEffect(() => {
    let alive = true;
    setSt((s) => ({ ...s, loading: true, error: null }));
    (async () => {
      try {
        const build = await api.call('compileSite', { path: { siteId }, body: { kind: 'preview', wait: true } });
        if (build.status !== 'succeeded') {
          if (alive) setSt({ build, error: null, loading: false, runtimeBundle: null });
          return;
        }
        const res = await api.fetchRaw('downloadPreviewBundle', { path: { siteId, buildId: build.id } });
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (alive) setSt({ build, error: null, loading: false, runtimeBundle: bytes });
      } catch (e) {
        if (alive) setSt({ build: null, error: errorText(e), loading: false, runtimeBundle: null });
      }
    })();
    return () => {
      alive = false;
    };
  }, [siteId, nonce]);
  return st;
}

export function NativePreview({ siteId, ownerId, build, bundle }: { siteId: string; ownerId: string; build: Schema<'Build'>; bundle: Uint8Array }) {
  const { width } = useWindowDimensions();
  const canvas = { width: Math.min(width - 32, 420), height: Math.round(Math.min(width - 32, 420) * (844 / 390)) };
  const handle = useRef<ViewportHandle | null>(null);
  const page = useRef('home');
  const host = useMemo(
    () =>
      createApiPlatformHost({
        api,
        primaryOrigin: API_ORIGIN,
        getSiteContext: () => ({ siteId, pageId: page.current, buildId: build.id, ownerId, kind: 'page', mode: 'preview', visibility: 'private', pageIndex: 0, pageCount: build.page_count ?? 1, storyId: null, shareUrl: `${API_ORIGIN}/s/${siteId}` }),
        getViewer: () => ({ authenticated: true, userId: ownerId, handle: null, displayName: null, isOwner: true, relation: null, locale: 'ko-KR', timeZone: 'Asia/Seoul', appearance: { colorScheme: 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1 } as never, dataSaver: false, singleKeyShortcuts: false }),
        getPublicSite: () => null,
        navigatePage: async (t) => handle.current?.navigate(t) ?? { ok: false, code: 'unavailable', message: 'not ready' },
        ui: {
          requestSignIn: async () => false,
          share: async ({ url }) => (await Share.share({ message: url }), true),
          copyText: (t) => Clipboard.setStringAsync(t).then(() => undefined),
          showToast: ({ message }) => Alert.alert('Preview', message),
          confirmExternalUrl: (info) => new Promise((ok) => Alert.alert('Open link?', info.url, [{ text: 'Cancel', style: 'cancel', onPress: () => ok(false) }, { text: 'Open', onPress: () => ok(true) }])),
          openExternal: () => undefined,
          navigate: () => undefined,
          openHandoff: () => undefined,
          openCommentSheet: () => Alert.alert('Preview', 'Comments are simulated in preview.'),
          openGuestbookSheet: () => Alert.alert('Preview', 'The guestbook is simulated in preview.'),
          openDmComposer: () => Alert.alert('Preview', 'Messages are simulated in preview.'),
          pickCollection: async () => null,
          confirmBooking: async () => null,
          confirmCheckout: async () => null,
          onSimulated: (action) => Alert.alert('Simulated', action),
        },
      }),
    [siteId, ownerId, build],
  );
  const runtime = useMemo<WebsterRuntime>(() => createRuntime({ bundle, host, mode: 'preview', expect: { siteId, buildId: build.id, ...(build.content_hash ? { contentHash: build.content_hash } : {}) }, supportsComponent: nativeSupportsComponent }), [bundle, host, build, siteId]);
  useEffect(
    () => () => {
      runtime.dispose();
    },
    [runtime],
  );
  const site: EngineSite = useMemo(() => ({ siteId, buildId: build.id, title: 'Preview', pages: runtime.pageIds.map((id) => ({ id, title: runtime.pageInfo(id)?.title ?? id })) }), [runtime, siteId, build]);
  if (runtime.status === 'failed') return <Text>This preview could not be shown.</Text>;
  return (
    <View style={{ width: canvas.width, height: canvas.height, alignSelf: 'center', borderRadius: 20, overflow: 'hidden', borderWidth: 6, borderColor: '#111' }} accessibilityLabel="Site preview">
      <NativeViewportHost
        mode="preview"
        site={site}
        handleRef={handle}
        onPageChange={(i) => {
          if (i.pageId) page.current = i.pageId;
        }}
        renderPage={(p) => <WebsterPage instance={runtime} pageKey={p.pageId} inert={!p.current} canvas={canvas} />}
      />
    </View>
  );
}
