/** Create / edit a collection (createCollection, updateCollection bodies). */
import { useState } from 'react';
import { View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Button, Segmented, TextField } from '@/ui';

type Visibility = Schema<'Visibility'>;
export const COLLECTION_VISIBILITY: ReadonlyArray<{ value: Visibility; label: string }> = [
  { value: 'private', label: 'Only me' },
  { value: 'friends', label: 'Friends' },
  { value: 'followers', label: 'Followers' },
  { value: 'unlisted', label: 'Link only' },
  { value: 'public', label: 'Public' },
];

export function CollectionForm({ initial, submitLabel, pending, error, onSubmit }: { initial?: { title: string; description: string; visibility: Visibility }; submitLabel: string; pending: boolean; error?: string | null; onSubmit: (v: Schema<'CollectionCreate'>) => void }) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? 'private');
  return (
    <View style={{ gap: 12 }}>
      <TextField label="Name" value={title} onChangeText={setTitle} maxLength={80} error={error} />
      <TextField label="Description (optional)" value={description} onChangeText={setDescription} maxLength={500} multiline />
      <Segmented label="Who can see it" value={visibility} onChange={setVisibility} options={COLLECTION_VISIBILITY} />
      <Button title={submitLabel} variant="primary" loading={pending} disabled={!title.trim()} onPress={() => onSubmit({ title: title.trim(), description: description.trim(), visibility })} />
    </View>
  );
}
