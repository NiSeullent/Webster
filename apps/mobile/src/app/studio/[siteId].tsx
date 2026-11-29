import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Autosaver, SIMPLE_GROUPS, Studio, sdkConflict, setSimpleField, simpleFields, type AutosaveState, type StudioBackend } from '@webster/studio-core';
import { Button, QueryState, Screen, Text, TextField } from '@/ui';
import { api } from '@/lib/api';
import { errorText } from '@/features/studio/errors';
import { NativePreview, usePreviewBuild } from '@/features/studio/NativePreview';

type Visibility = Schema<'Visibility'>;
const AUDIENCES: { value: Visibility; label: string }[] = [
  { value: 'public', label: 'Public' },
  { value: 'unlisted', label: 'Unlisted' },
  { value: 'followers', label: 'Followers' },
  { value: 'friends', label: 'Friends' },
  { value: 'private', label: 'Only me' },
];

function backend(siteId: string): StudioBackend {
  return {
    putFile: async (path, content, base) => ({ revision: (await api.call('putSiteFile', { path: { siteId, filePath: path }, body: { content, base_revision: base } })).revision }),
    deleteFile: async (path, base) => void (await api.call('deleteSiteFile', { path: { siteId, filePath: path }, query: { base_revision: base } })),
    getFile: async (path) => {
      try {
        const f = await api.call('getSiteFile', { path: { siteId, filePath: path } });
        return { content: f.content, revision: f.revision };
      } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
    },
  };
}

/**
 * Mobile Studio project: the Simple editor (intro / composition / component texts) on the shared studio-core state
 * with autosave, a server-compiled preview rendered natively, and publishing behind an explicit confirmation.
 */
export default function StudioProjectScreen() {
  const { siteId } = useLocalSearchParams<{ siteId: string }>();
  const studio = useMemo(() => new Studio(), []);
  const state = useSyncExternalStore((cb) => studio.subscribe(cb), () => studio.getState());
  const [site, setSite] = useState<Schema<'StudioSite'> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loaded, setLoaded] = useState(false);
  const [save, setSave] = useState<AutosaveState | null>(null);
  const autosaver = useRef<Autosaver | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [previewNonce, setPreviewNonce] = useState(0);
  const [showPreview, setShowPreview] = useState(false);
  const [audience, setAudience] = useState<Visibility>('public');
  const [busy, setBusy] = useState(false);
  const preview = usePreviewBuild(siteId, showPreview ? previewNonce : -1);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [s, list] = await Promise.all([api.call('getStudioSite', { path: { siteId } }), api.call('listSiteFiles', { path: { siteId } })]);
        const files = await Promise.all(list.items.map(async (m) => api.call('getSiteFile', { path: { siteId, filePath: m.path } })));
        if (!alive) return;
        setSite(s);
        if (s.visibility !== 'private') setAudience(s.visibility);
        studio.load(files.map((f) => ({ path: f.path, content: f.content, revision: f.revision })));
        autosaver.current = new Autosaver(studio, backend(siteId), { onChange: setSave, isConflict: sdkConflict });
        setLoaded(true);
      } catch (e) {
        if (alive) setError(e);
      }
    })();
    return () => {
      alive = false;
      autosaver.current?.dispose();
    };
  }, [siteId, studio]);

  const entry = state.entry;
  const file = state.files[entry];
  const fields = file ? simpleFields(file.ast) : [];

  async function refreshPreview() {
    try {
      await autosaver.current?.flush();
    } catch (e) {
      Alert.alert('Save failed', errorText(e));
      return;
    }
    setShowPreview(true);
    setPreviewNonce((n) => n + 1);
  }

  async function doPublish() {
    if (!site) return;
    setBusy(true);
    try {
      await autosaver.current?.flush();
      const v = await api.call('saveVersion', { path: { siteId }, body: { message: 'Published from WEBSTER mobile' } });
      const pub = await api.call('publishSite', { path: { siteId }, body: { version_id: v.id, confirm: true, visibility: audience } });
      setSite(await api.call('getStudioSite', { path: { siteId } }));
      Alert.alert('Published', `“${site.title}” is live: ${pub.share_url}`);
    } catch (e) {
      Alert.alert('Not published', errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function confirmPublish() {
    if (!site) return;
    // explicit confirmation: nothing is published unless the user presses "Publish" here
    Alert.alert('Publish site?', `Publish “${site.title}” for: ${AUDIENCES.find((a) => a.value === audience)?.label ?? audience}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Publish', style: 'default', onPress: () => void doPublish() },
    ]);
  }

  const status = save ? (save.status === 'saving' ? 'Saving…' : save.status === 'conflict' ? 'Changed elsewhere — reload' : save.status === 'error' ? 'Save failed' : state.dirty.length ? 'Unsaved changes' : 'All changes saved') : '';
  const errs = preview.build?.diagnostics.filter((d) => d.severity === 'error') ?? [];

  return (
    <Screen title={site?.title ?? 'Studio'} subtitle={site ? `${site.kind} · ${site.state} · ${status}` : undefined}>
      <Stack.Screen options={{ title: site?.title ?? '' }} />
      <QueryState loading={!loaded && !error} error={error} feature="Studio">
        {fields.length === 0 ? <Text secondary>This site has no Simple fields: edit it in Studio on the web (Visual, Code or AI Mode).</Text> : null}
        {SIMPLE_GROUPS.map((g) => {
          const fs = fields.filter((f) => f.group === g.id);
          if (!fs.length) return null;
          return (
            <View key={g.id} style={{ gap: 8 }}>
              <Text variant="title3">{`${g.labelKo} · ${g.label}`}</Text>
              {fs.map((f) => (
                <TextField
                  key={f.key}
                  label={f.label}
                  value={drafts[f.key] ?? f.value}
                  editable={!f.locked}
                  multiline={f.multiline}
                  onChangeText={(v) => setDrafts((d) => ({ ...d, [f.key]: v }))}
                  onBlur={() => {
                    const v = drafts[f.key];
                    if (v === undefined) return;
                    const r = setSimpleField(studio, entry, f.key, v);
                    if (!r.ok) Alert.alert('Not changed', r.error ?? 'The text could not be changed');
                    setDrafts(({ [f.key]: _, ...rest }) => rest);
                  }}
                />
              ))}
            </View>
          );
        })}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button title="Undo" icon="back" disabled={!state.canUndo} onPress={() => studio.undo()} />
          <Button title="Redo" icon="forward" disabled={!state.canRedo} onPress={() => studio.redo()} />
          <Button title={showPreview ? 'Refresh preview' : 'Preview'} onPress={refreshPreview} />
        </View>
        {showPreview ? (
          preview.loading ? (
            <Text secondary>Compiling on the server…</Text>
          ) : preview.error ? (
            <Text accessibilityRole="alert">{preview.error}</Text>
          ) : errs.length ? (
            <View accessibilityRole="alert">
              {errs.slice(0, 5).map((d, i) => (
                <Text key={i}>{`${d.code} ${d.file}:${d.range.start.line} ${d.message}`}</Text>
              ))}
            </View>
          ) : preview.build && preview.runtimeBundle ? (
            <NativePreview siteId={siteId} ownerId={site?.owner_id ?? ''} build={preview.build} bundle={preview.runtimeBundle} />
          ) : null
        ) : null}
        <Text variant="title3">Publish</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {AUDIENCES.map((a) => (
            <Button key={a.value} title={a.label} variant={audience === a.value ? 'primary' : 'secondary'} onPress={() => setAudience(a.value)} />
          ))}
        </View>
        <Button title="Publish…" variant="primary" loading={busy} disabled={!site} onPress={confirmPublish} />
      </QueryState>
    </Screen>
  );
}
