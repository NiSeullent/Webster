import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Alert, Image, View } from 'react-native';
import { isApiError, uploadMedia, type Schema } from '@webster/sdk';
import { Button, Screen, Text, TextField, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { InlineError, Section, errorText, longDate } from '@/features/settings/ui';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Upload, then wait until the media pipeline marks the asset ready (setMyAvatar requires it). */
async function uploadAvatar(a: ImagePicker.ImagePickerAsset): Promise<Schema<'Asset'>> {
  const name = a.fileName || 'avatar.jpg';
  const type = a.mimeType || 'image/jpeg';
  let asset = await uploadMedia(api, { file: { uri: a.uri, name, type }, purpose: 'avatar' });
  for (let i = 0; asset.status === 'pending' && i < 40; i++) {
    await sleep(500);
    asset = await api.call('getAsset', { path: { assetId: asset.id } });
  }
  if (asset.status !== 'ready') throw new Error(`The photo could not be processed (${asset.status}).`);
  return asset;
}

/** Edit profile: photo (expo-image-picker → uploadMedia → setMyAvatar / removeMyAvatar), profile fields, handle. */
export default function EditProfileScreen() {
  const { viewer, setViewer } = useSession();
  const { c } = useTokens();
  const [name, setName] = useState(viewer?.display_name ?? '');
  const [bio, setBio] = useState(viewer?.bio ?? '');
  const [pronouns, setPronouns] = useState(viewer?.pronouns ?? '');
  const [location, setLocation] = useState(viewer?.location ?? '');
  const [handle, setHandle] = useState(viewer?.handle ?? '');
  const [busy, setBusy] = useState<null | 'photo' | 'profile' | 'handle'>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [handleError, setHandleError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  if (!viewer) return null;

  async function pickPhoto() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Photos unavailable', 'Allow access to your photos to choose a profile picture.');
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.9 });
    const a = picked.canceled ? null : picked.assets[0];
    if (!a || !viewer) return;
    setBusy('photo');
    setPhotoError(null);
    try {
      const asset = await uploadAvatar(a);
      const p = await api.call('setMyAvatar', { body: { asset_id: asset.id } });
      setViewer({ ...viewer, avatar: p.avatar });
    } catch (e) {
      setPhotoError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function removePhoto() {
    if (!viewer) return;
    setBusy('photo');
    try {
      await api.call('removeMyAvatar');
      setViewer({ ...viewer, avatar: null });
    } catch (e) {
      setPhotoError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function saveProfile() {
    if (!viewer) return;
    setBusy('profile');
    setProfileError(null);
    try {
      const p = await api.call('updateMyProfile', { body: { display_name: name.trim(), bio, pronouns: pronouns.trim() || null, location: location.trim() || null } });
      setViewer({ ...viewer, display_name: p.display_name, bio: p.bio, pronouns: p.pronouns ?? null, location: p.location ?? null });
      Alert.alert('Saved', 'Your profile was updated.');
    } catch (e) {
      setProfileError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function saveHandle() {
    if (!viewer) return;
    setBusy('handle');
    setHandleError(null);
    try {
      const me = await api.call('updateMyAccount', { body: { handle: handle.trim().toLowerCase() } });
      setViewer(me);
      Alert.alert('Handle changed', `You are now @${me.handle}. Links to your old handle keep working.`);
    } catch (e) {
      // 403 with details.next_change_at: one change per 14 days. 409: taken.
      const next = isApiError(e) ? (e.details as { next_change_at?: string } | undefined)?.next_change_at : undefined;
      setHandleError(next ? `${errorText(e)} Next change possible on ${longDate(next)}.` : isApiError(e) && e.status === 409 ? 'That handle is taken.' : errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen title="Edit profile">
      <Section title="Photo">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          {viewer.avatar ? (
            <Image source={{ uri: viewer.avatar.url }} accessibilityLabel={viewer.avatar.alt ?? viewer.display_name} style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: c.surface }} />
          ) : (
            <View style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
              <Text variant="title2">{Array.from(viewer.display_name)[0] ?? '?'}</Text>
            </View>
          )}
          <View style={{ gap: 8, flex: 1 }}>
            <Button title={viewer.avatar ? 'Change photo' : 'Choose photo'} icon="plus" loading={busy === 'photo'} onPress={() => void pickPhoto()} />
            {viewer.avatar ? <Button title="Remove photo" variant="ghost" disabled={busy !== null} onPress={() => void removePhoto()} /> : null}
          </View>
        </View>
        <InlineError message={photoError} />
      </Section>
      <Section title="About you">
        <TextField label="Name" value={name} maxLength={50} onChangeText={setName} />
        <TextField label="Bio" value={bio} maxLength={300} multiline onChangeText={setBio} />
        <TextField label="Pronouns" value={pronouns} maxLength={30} onChangeText={setPronouns} />
        <TextField label="Location" value={location} maxLength={80} onChangeText={setLocation} />
        <InlineError message={profileError} />
        <Button title="Save profile" variant="primary" loading={busy === 'profile'} disabled={!name.trim()} onPress={() => void saveProfile()} />
      </Section>
      <Section title="Handle">
        <TextField label="Handle" value={handle} autoCapitalize="none" autoCorrect={false} maxLength={30} onChangeText={(t) => setHandle(t.toLowerCase())} error={handleError} />
        <Text variant="footnote" secondary>
          You can change your handle once every 14 days; links to your old handle keep working.
        </Text>
        <Button title="Save handle" loading={busy === 'handle'} disabled={!handle.trim() || handle === viewer.handle} onPress={() => void saveHandle()} />
      </Section>
    </Screen>
  );
}
