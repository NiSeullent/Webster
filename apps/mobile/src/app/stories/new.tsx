import { router } from 'expo-router';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, List, ListRow, LoadMore, notify, notifyError, QueryState, Screen, Segmented, Text, TextField } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';

type Visibility = 'public' | 'followers' | 'friends';
const HOURS = ['6', '12', '24', '48'] as const;

/**
 * Posting a story (G3 STORY, ADR-0306, same flow as the web CreateStoryScreen): a story is a published `story`-kind
 * site version with a lifetime. "Quick story" creates a project from the built-in story starter, saves a version and
 * posts it (createSite → saveVersion → createStory); "From a story project" posts the working copy of an existing
 * project (saveVersion → createStory). The server compiles the version before the story goes live.
 */
export default function NewStoryScreen() {
  const [title, setTitle] = useState('My story');
  const [visibility, setVisibility] = useState<Visibility>('followers');
  const [hours, setHours] = useState<(typeof HOURS)[number]>('24');
  const [busy, setBusy] = useState<string | null>(null);
  const projects = useCursorList('listStudioSites', { query: { kind: 'story' } });

  async function post(siteId: string) {
    const version = await api.call('saveVersion', { path: { siteId }, body: { message: 'Story' } });
    const story = await api.call('createStory', { body: { site_id: siteId, version_id: version.id, hours: Number(hours) } });
    notify('Story posted');
    router.replace(`/st/${story.id}`);
  }

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      notifyError(e, 'Story not posted');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Screen title="New story" subtitle="A short site that disappears after its lifetime">
      <Text variant="title3">Quick story</Text>
      <TextField label="Title" value={title} onChangeText={setTitle} maxLength={120} />
      <Segmented
        label="Who can see it"
        value={visibility}
        onChange={setVisibility}
        options={[
          { value: 'public', label: 'Everyone' },
          { value: 'followers', label: 'Followers' },
          { value: 'friends', label: 'Friends' },
        ]}
      />
      <Segmented label="Lifetime" value={hours} onChange={setHours} options={HOURS.map((h) => ({ value: h, label: `${h}h` }))} />
      <Text variant="footnote" secondary>
        Starts from the story template (three pages). Edit it in Studio to make it yours.
      </Text>
      <Button
        title="Post story"
        variant="primary"
        icon="story"
        loading={busy === 'quick'}
        disabled={busy !== null}
        onPress={() =>
          run('quick', async () => {
            const site: Schema<'StudioSite'> = await api.call('createSite', { body: { kind: 'story', title: title.trim() || 'My story', visibility, starter: 'story' } });
            await post(site.id);
          })
        }
      />
      <Text variant="title3">From a story project</Text>
      <QueryState loading={projects.loading} error={projects.error} onRetry={projects.reload} feature="Studio" empty={projects.items.length === 0} emptyTitle="No story projects" emptyIcon="story">
        <List>
          {projects.items.map((p) => (
            <ListRow
              key={p.id}
              icon="story"
              title={p.title}
              subtitle={`${p.visibility} · ${busy === p.id ? 'Posting…' : 'Tap Post to share the current version'}`}
              trailing={<Button title="Post" loading={busy === p.id} disabled={busy !== null} onPress={() => run(p.id, () => post(p.id))} />}
            />
          ))}
        </List>
        <LoadMore hasMore={projects.hasMore} loading={projects.loadingMore} onPress={projects.loadMore} />
      </QueryState>
    </Screen>
  );
}
