import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Autosaver, SIMPLE_GROUPS, Studio, sdkConflict, setSimpleField, simpleFields, type AutosaveState, type StudioBackend } from '@webster/studio-core';
import { Button, List, ListRow, QueryState, Screen, Text, TextField } from '@/ui';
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

async function loadFiles(siteId: string) {
  const list = await api.call('listSiteFiles', { path: { siteId } });
  const files = await Promise.all(list.items.map(async (m) => api.call('getSiteFile', { path: { siteId, filePath: m.path } })));
  return files.map((f) => ({ path: f.path, content: f.content, revision: f.revision }));
}

/**
 * Mobile Studio project: the Simple editor (intro / composition / component texts) on the shared studio-core state
 * with autosave, a server-compiled preview rendered natively, and publishing behind an explicit confirmation.
 * Like the web Studio: versions (listVersions / saveVersion / restoreVersion), conflict resolution after a 409
 * ("Reload theirs" / "Keep mine (overwrite)" through the autosaver), and Unpublish / Delete (unpublishSite /
 * deleteSite, typed confirmation) — A5.mobile, G8.7.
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
  const [versions, setVersions] = useState<Schema<'SiteVersionSummary'>[] | null>(null);
  const [versionMessage, setVersionMessage] = useState('');
  const [deleteText, setDeleteText] = useState('');
  const preview = usePreviewBuild(siteId, showPreview ? previewNonce : -1);

  async function loadVersions() {
    try {
      setVersions((await api.call('listVersions', { path: { siteId }, query: { limit: 20 } })).items);
    } catch (e) {
      Alert.alert('Versions', errorText(e));
    }
  }

  async function saveVersion() {
    setBusy(true);
    try {
      await autosaver.current?.flush();
      await api.call('saveVersion', { path: { siteId }, body: { message: versionMessage.trim() } });
      setVersionMessage('');
      await loadVersions();
    } catch (e) {
      Alert.alert('Not saved', errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function doRestore(v: Schema<'SiteVersionSummary'>) {
    setBusy(true);
    try {
      await autosaver.current?.flush();
      await api.call('restoreVersion', { path: { siteId, versionId: v.id } });
      const files = await loadFiles(siteId);
      const cur = studio.sources();
      // one undoable transaction, like the web editor; then the restored revisions are the saved state
      studio.applyPatch([...files.map((f) => ({ path: f.path, content: f.content })), ...Object.keys(cur).filter((p) => !files.some((f) => f.path === p)).map((p) => ({ path: p, content: null }))], `Restore version ${v.number}`, 'system');
      for (const f of files) studio.markSaved(f.path, f.revision, f.content);
      for (const p of Object.keys(studio.getState().saved)) if (!files.some((f) => f.path === p)) studio.markDeleted(p);
      await loadVersions();
      Alert.alert('Restored', `Version ${v.number} is your working copy again.`);
    } catch (e) {
      Alert.alert('Not restored', errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function confirmRestore(v: Schema<'SiteVersionSummary'>) {
    Alert.alert(`Restore version ${v.number}?`, 'Your working copy is replaced (you can undo it; saved versions never change).', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Restore', style: 'destructive', onPress: () => void doRestore(v) },
    ]);
  }

  function confirmUnpublish() {
    if (!site) return;
    Alert.alert('Unpublish site?', `“${site.title}” stops being available to others until you publish again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unpublish',
        style: 'destructive',
        onPress: async () => {
          try {
            setSite(await api.call('unpublishSite', { path: { siteId }, body: { confirm: true } }));
          } catch (e) {
            Alert.alert('Not unpublished', errorText(e));
          }
        },
      },
    ]);
  }

  async function doDelete() {
    try {
      await api.call('deleteSite', { path: { siteId } });
      router.replace('/(tabs)/studio');
    } catch (e) {
      Alert.alert('Not deleted', errorText(e));
    }
  }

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
        void loadVersions();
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

  const status = save ? (save.status === 'saving' ? 'Saving…' : save.status === 'conflict' ? 'Changed elsewhere' : save.status === 'error' ? 'Save failed' : state.dirty.length ? 'Unsaved changes' : 'All changes saved') : '';
  const errs = preview.build?.diagnostics.filter((d) => d.severity === 'error') ?? [];

  return (
    <Screen title={site?.title ?? 'Studio'} subtitle={site ? `${site.kind} · ${site.state} · ${status}` : undefined}>
      <Stack.Screen options={{ title: site?.title ?? '' }} />
      <QueryState loading={!loaded && !error} error={error} feature="Studio">
        {save?.conflicts.map((c) => (
          <View key={c.path} accessibilityRole="alert" style={{ gap: 8 }}>
            <Text>{`${c.path} was changed on another device (revision ${c.serverRevision ?? 'deleted'}).`}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button title="Reload theirs" onPress={() => void autosaver.current?.resolve(c.path, 'theirs')} />
              <Button title="Keep mine (overwrite)" variant="primary" onPress={() => void autosaver.current?.resolve(c.path, 'mine')} />
            </View>
          </View>
        ))}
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
        <Text variant="title3">Versions</Text>
        <TextField label="Version message" value={versionMessage} onChangeText={setVersionMessage} maxLength={500} placeholder="What changed?" />
        <Button title="Save version" loading={busy} onPress={saveVersion} />
        {versions === null ? (
          <Text secondary>Loading versions…</Text>
        ) : versions.length === 0 ? (
          <Text secondary>No versions yet.</Text>
        ) : (
          <List>
            {versions.map((v) => (
              <ListRow
                key={v.id}
                title={`v${v.number}${v.published ? ' · published' : ''}${v.message ? ` — ${v.message}` : ''}`}
                subtitle={`${new Date(v.created_at).toLocaleString()}${v.restored_from_version_id ? ' · restored' : ''} · tap to restore`}
                icon="activity"
                onPress={() => confirmRestore(v)}
              />
            ))}
          </List>
        )}
        <Text variant="title3">Danger zone</Text>
        {site?.state === 'published' ? <Button title="Unpublish" onPress={confirmUnpublish} /> : null}
        <TextField label={`Type “${site?.title ?? ''}” to delete this site`} value={deleteText} onChangeText={setDeleteText} autoCapitalize="none" autoCorrect={false} />
        <Button
          title="Delete site"
          variant="danger"
          disabled={!site || deleteText.trim() !== site.title.trim()}
          onPress={() =>
            Alert.alert('Delete site?', 'It is unpublished now and can be restored from Studio on the web for 30 days.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Delete', style: 'destructive', onPress: () => void doDelete() },
            ])
          }
        />
      </QueryState>
    </Screen>
  );
}
