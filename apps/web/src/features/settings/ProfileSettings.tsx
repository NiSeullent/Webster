'use client';
/**
 * Edit profile: photo (uploadMedia purpose avatar → setMyAvatar / removeMyAvatar), cover (purpose cover →
 * updateMyProfile cover_asset_id; removing it also deletes the asset), alt texts (updateAsset), name, bio, pronouns,
 * location and up to five links (updateMyProfile).
 */
import { useRef, useState, type FormEvent } from 'react';
import { uploadMedia, type Schema } from '@webster/sdk';
import { Avatar, Button, Card, Input, Section, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useMutation } from '@/lib/api/hooks';
import { errorMessage } from '@/lib/api/QueryState';
import { useSession, type Viewer } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';

const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/avif';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Uploads an image and waits until the media pipeline marks it ready (setMyAvatar requires status ready). */
async function uploadImage(file: File, purpose: 'avatar' | 'cover'): Promise<Schema<'Asset'>> {
  let a = await uploadMedia(browserApi(), { file, purpose });
  for (let i = 0; a.status === 'pending' && i < 40; i++) {
    await sleep(500);
    a = await browserApi().call('getAsset', { path: { assetId: a.id } });
  }
  if (a.status !== 'ready') throw new Error(`The image could not be processed (${a.status}).`);
  return a;
}

function toAssetRef(a: Schema<'Asset'>): Schema<'AssetRef'> {
  return { id: a.id, url: a.url, mime: a.mime, width: a.width, height: a.height, alt: a.alt, placeholder: a.placeholder };
}

function AltText({ asset, label, onSaved }: { asset: Schema<'AssetRef'>; label: string; onSaved: (alt: string | null) => void }) {
  const [alt, setAlt] = useState(asset.alt ?? '');
  const toast = useToast();
  const save = useMutation((v: string) => browserApi().call('updateAsset', { path: { assetId: asset.id }, body: { alt: v.trim() || null } }));
  return (
    <form
      style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await save.run(alt);
        if (r) {
          onSaved(r.alt);
          toast({ message: 'Description saved', tone: 'success' });
        }
      }}
    >
      <Input label={label} value={alt} maxLength={300} onChange={(e) => setAlt(e.target.value)} hint="Read aloud by screen readers." error={save.error ? errorMessage(save.error) : null} />
      <Button type="submit" size="sm" loading={save.pending} disabled={(asset.alt ?? '') === alt}>
        Save description
      </Button>
    </form>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error && !('status' in e) ? e.message : errorMessage(e);
}

export function EditProfileScreen() {
  const { viewer, setViewer } = useSession();
  const toast = useToast();
  const [display, setDisplay] = useState(viewer?.display_name ?? '');
  const [bio, setBio] = useState(viewer?.bio ?? '');
  const [pronouns, setPronouns] = useState(viewer?.pronouns ?? '');
  const [location, setLocation] = useState(viewer?.location ?? '');
  const [links, setLinks] = useState<Array<{ label: string; url: string }>>(viewer?.links ?? []);
  const [busy, setBusy] = useState<null | 'avatar' | 'cover'>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const save = useMutation((body: Schema<'ProfileUpdate'>) => browserApi().call('updateMyProfile', { body }));

  const adopt = (patch: Partial<Viewer>) => viewer && setViewer({ ...viewer, ...patch });

  async function onAvatar(file: File | undefined) {
    if (!file) return;
    setBusy('avatar');
    setMediaError(null);
    try {
      const a = await uploadImage(file, 'avatar');
      const p = await browserApi().call('setMyAvatar', { body: { asset_id: a.id } });
      adopt({ avatar: p.avatar ?? toAssetRef(a) });
      toast({ message: 'Profile photo updated', tone: 'success' });
    } catch (e) {
      setMediaError(errorText(e));
    } finally {
      setBusy(null);
      if (avatarInput.current) avatarInput.current.value = '';
    }
  }

  async function removeAvatar() {
    setBusy('avatar');
    try {
      await browserApi().call('removeMyAvatar');
      adopt({ avatar: null });
    } catch (e) {
      setMediaError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function onCover(file: File | undefined) {
    if (!file) return;
    setBusy('cover');
    setMediaError(null);
    try {
      const a = await uploadImage(file, 'cover');
      const p = await browserApi().call('updateMyProfile', { body: { cover_asset_id: a.id } });
      adopt({ cover: p.cover ?? toAssetRef(a) });
      toast({ message: 'Cover updated', tone: 'success' });
    } catch (e) {
      setMediaError(errorText(e));
    } finally {
      setBusy(null);
      if (coverInput.current) coverInput.current.value = '';
    }
  }

  async function removeCover() {
    const old = viewer?.cover;
    if (!old) return;
    setBusy('cover');
    try {
      await browserApi().call('updateMyProfile', { body: { cover_asset_id: null } });
      adopt({ cover: null });
      // The cover is no longer referenced: delete the upload (soft delete, objects removed after 7 days).
      await browserApi().call('deleteAsset', { path: { assetId: old.id } });
    } catch (e) {
      setMediaError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const clean = links.map((l) => ({ label: l.label.trim(), url: l.url.trim() })).filter((l) => l.label && l.url);
    const r = await save.run({ display_name: display.trim(), bio, pronouns: pronouns.trim() || null, location: location.trim() || null, links: clean });
    if (r) {
      adopt({ display_name: r.display_name, bio: r.bio, pronouns: r.pronouns ?? null, location: r.location ?? null, links: r.links });
      setLinks(r.links);
      toast({ message: 'Profile saved', tone: 'success' });
    }
  }

  const linkValid = (u: string) => !u.trim() || /^https?:\/\/[^\s]+$/i.test(u.trim());
  return (
    <Screen>
      <PageHeader title="Edit profile" backHref="/settings" />
      {mediaError ? <p role="alert" style={{ color: 'var(--wui-color-danger)', margin: 0 }}>{mediaError}</p> : null}
      <Section title="Profile photo">
        <Card padded style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <Avatar name={viewer?.display_name ?? ''} src={viewer?.avatar?.url} size={96} />
            <input ref={avatarInput} type="file" accept={IMAGE_TYPES} aria-label="Upload a profile photo" hidden onChange={(e) => void onAvatar(e.target.files?.[0])} />
            <Button onClick={() => avatarInput.current?.click()} loading={busy === 'avatar'}>
              {viewer?.avatar ? 'Change photo' : 'Upload photo'}
            </Button>
            {viewer?.avatar && (
              <Button variant="ghost" onClick={() => void removeAvatar()} disabled={busy !== null}>
                Remove photo
              </Button>
            )}
          </div>
          {viewer?.avatar && <AltText key={viewer.avatar.id} asset={viewer.avatar} label="Photo description" onSaved={(alt) => viewer.avatar && adopt({ avatar: { ...viewer.avatar, alt } })} />}
        </Card>
      </Section>
      <Section title="Cover">
        <Card padded style={{ display: 'grid', gap: 12 }}>
          {viewer?.cover && (
            // eslint-disable-next-line @next/next/no-img-element -- media-origin URL
            <img src={viewer.cover.url} alt={viewer.cover.alt ?? ''} style={{ width: '100%', maxHeight: 180, objectFit: 'cover', borderRadius: 12 }} />
          )}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <input ref={coverInput} type="file" accept={IMAGE_TYPES} aria-label="Upload a cover image" hidden onChange={(e) => void onCover(e.target.files?.[0])} />
            <Button onClick={() => coverInput.current?.click()} loading={busy === 'cover'}>
              {viewer?.cover ? 'Change cover' : 'Upload cover'}
            </Button>
            {viewer?.cover && (
              <Button variant="ghost" onClick={() => void removeCover()} disabled={busy !== null}>
                Remove cover
              </Button>
            )}
          </div>
          {viewer?.cover && <AltText key={viewer.cover.id} asset={viewer.cover} label="Cover description" onSaved={(alt) => viewer.cover && adopt({ cover: { ...viewer.cover, alt } })} />}
        </Card>
      </Section>
      <Section title="About you">
        <form onSubmit={onSubmit} style={{ display: 'grid', gap: 16 }}>
          {save.error ? <p role="alert" style={{ color: 'var(--wui-color-danger)', margin: 0 }}>{errorMessage(save.error)}</p> : null}
          <Input label="Name" value={display} maxLength={50} onChange={(e) => setDisplay(e.target.value)} />
          <TextArea label="Bio" value={bio} maxLength={300} onChange={(e) => setBio(e.target.value)} hint={`${bio.length}/300`} />
          <Input label="Pronouns" value={pronouns} maxLength={30} placeholder="e.g. she/her" onChange={(e) => setPronouns(e.target.value)} />
          <Input label="Location" value={location} maxLength={80} onChange={(e) => setLocation(e.target.value)} />
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 12 }}>
            <legend style={{ fontWeight: 600, marginBottom: 8 }}>Links</legend>
            {links.map((l, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,2fr) auto', gap: 8, alignItems: 'end' }}>
                <Input label={`Link ${i + 1} label`} value={l.label} maxLength={40} onChange={(e) => setLinks((xs) => xs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                <Input
                  label={`Link ${i + 1} URL`}
                  type="url"
                  value={l.url}
                  maxLength={2048}
                  placeholder="https://"
                  error={linkValid(l.url) ? null : 'Use an http(s) address.'}
                  onChange={(e) => setLinks((xs) => xs.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
                />
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove link ${i + 1}`} onClick={() => setLinks((xs) => xs.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              </div>
            ))}
            {links.length < 5 && (
              <Button type="button" size="sm" icon="plus" style={{ justifySelf: 'start' }} onClick={() => setLinks((xs) => [...xs, { label: '', url: '' }])}>
                Add link
              </Button>
            )}
          </fieldset>
          <Button type="submit" variant="primary" loading={save.pending} disabled={!display.trim() || links.some((l) => !linkValid(l.url))} style={{ justifySelf: 'start' }}>
            Save profile
          </Button>
        </form>
      </Section>
    </Screen>
  );
}
