import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { SIMPLE_GROUPS, SIMPLE_TEMPLATES, buildFromTemplate, templateFields } from '@webster/studio-core';
import { Button, List, ListRow, Screen, Text, TextField } from '@/ui';
import { api } from '@/lib/api';
import { errorText } from '@/features/studio/errors';

/** Simple creation flow: choose a template, write the texts, the site source is generated (@webster/studio-core). */
export default function NewSiteScreen() {
  const router = useRouter();
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields = useMemo(() => (templateId ? templateFields(templateId).filter((f) => f.key !== 'intro.title') : []), [templateId]);
  const template = SIMPLE_TEMPLATES.find((t) => t.id === templateId);

  async function create() {
    if (!template || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ''));
      const source = buildFromTemplate(template.id, { ...filled, 'intro.title': title.trim() });
      const site = await api.call('createSite', { body: { kind: template.kind, title: title.trim(), starter: 'blank', visibility: 'private' } });
      const files = await api.call('listSiteFiles', { path: { siteId: site.id } });
      const main = files.items.find((f) => f.path === 'main.wview');
      await api.call('putSiteFile', { path: { siteId: site.id, filePath: 'main.wview' }, body: { content: source, base_revision: main?.revision ?? 0 } });
      router.replace({ pathname: '/studio/[siteId]', params: { siteId: site.id } });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!template) {
    return (
      <Screen title="New site" subtitle="Choose a template">
        <List>
          {SIMPLE_TEMPLATES.map((t) => (
            <ListRow key={t.id} icon="studio" title={`${t.title} · ${t.kind}`} subtitle={t.description} onPress={() => setTemplateId(t.id)} />
          ))}
        </List>
      </Screen>
    );
  }
  return (
    <Screen title={template.title} subtitle="Write your texts — empty fields keep the template text">
      {error ? (
        <Text variant="body" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <TextField label="Site title" value={title} onChangeText={setTitle} maxLength={120} />
      {SIMPLE_GROUPS.map((g) => {
        const fs = fields.filter((f) => f.group === g.id);
        if (!fs.length) return null;
        return (
          <View key={g.id} style={{ gap: 8 }}>
            <Text variant="title3">{`${g.labelKo} · ${g.label}`}</Text>
            {fs.map((f) => (
              <TextField key={f.key} label={f.label} placeholder={f.value} value={values[f.key] ?? ''} multiline={f.multiline} onChangeText={(v) => setValues((x) => ({ ...x, [f.key]: v }))} />
            ))}
          </View>
        );
      })}
      <Button title="Create site" variant="primary" loading={busy} disabled={!title.trim()} onPress={create} />
      <Button title="Choose another template" variant="ghost" onPress={() => setTemplateId(null)} />
    </Screen>
  );
}
