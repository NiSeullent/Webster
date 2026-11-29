'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, ButtonLink, Input, List, ListRow, Section, SegmentedControl, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';
import s from './stories.module.css';

type Visibility = 'public' | 'followers' | 'friends';
const HOURS = ['6', '12', '24', '48'] as const;

/**
 * Posting a story (ADR-0306): a story is a published `story`-kind site version with a lifetime. "Quick story" creates
 * a project from the built-in story starter, saves a version and posts it (createSite → saveVersion → createStory);
 * "From a project" posts the current working copy of an existing story project (saveVersion → createStory).
 */
export function CreateStoryScreen() {
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState('My story');
  const [visibility, setVisibility] = useState<Visibility>('followers');
  const [hours, setHours] = useState<(typeof HOURS)[number]>('24');
  const [busy, setBusy] = useState<string | null>(null);
  const projects = useCursorList('listStudioSites', { query: { kind: 'story' } });

  async function post(siteId: string, key: string) {
    setBusy(key);
    try {
      const version = await browserApi().call('saveVersion', { path: { siteId }, body: { message: 'Story' } });
      const story = await browserApi().call('createStory', { body: { site_id: siteId, version_id: version.id, hours: Number(hours) } });
      toast({ message: 'Story posted', tone: 'success' });
      router.push(`/st/${story.id}`);
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function quick() {
    setBusy('quick');
    try {
      const site: Schema<'StudioSite'> = await browserApi().call('createSite', {
        body: { kind: 'story', title: title.trim() || 'My story', visibility, starter: 'story' },
      });
      await post(site.id, 'quick');
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
      setBusy(null);
    }
  }

  return (
    <Screen>
      <PageHeader title="New story" subtitle="A short site that disappears after its lifetime" backHref="/stories" />
      <Section title="Quick story">
        <form
          className={s.form}
          onSubmit={(e) => {
            e.preventDefault();
            void quick();
          }}
        >
          <Input label="Title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          <SegmentedControl
            label="Who can see it"
            value={visibility}
            onChange={setVisibility}
            options={[
              { value: 'public', label: 'Everyone' },
              { value: 'followers', label: 'Followers' },
              { value: 'friends', label: 'Friends' },
            ]}
          />
          <SegmentedControl label="Lifetime (hours)" value={hours} onChange={setHours} options={HOURS.map((h) => ({ value: h, label: `${h}h` }))} />
          <p className={s.hint}>Starts from the story template (three pages). Edit it in Studio to make it yours.</p>
          <div className={s.row}>
            <Button type="submit" variant="primary" icon="story" loading={busy === 'quick'} disabled={busy !== null}>
              Post story
            </Button>
            <ButtonLink href="/studio">Open Studio</ButtonLink>
          </div>
        </form>
      </Section>
      <Section title="From a story project">
        <QueryState
          loading={projects.loading}
          error={projects.error}
          onRetry={projects.reload}
          feature="Studio"
          skeletonRows={2}
          empty={projects.items.length === 0}
          emptyState={{ icon: 'story', title: 'No story projects', description: 'Create a project of kind “story” in Studio.' }}
        >
          <List label="Story projects">
            {projects.items.map((p) => (
              <ListRow
                key={p.id}
                icon="story"
                title={p.title}
                subtitle={`${p.visibility} · edited ${timeAgo(p.updated_at)}`}
                trailing={
                  <Button size="sm" loading={busy === p.id} disabled={busy !== null} onClick={() => void post(p.id, p.id)}>
                    Post
                  </Button>
                }
              />
            ))}
          </List>
          <LoadMore hasMore={projects.hasMore} loading={projects.loadingMore} onClick={projects.loadMore} />
        </QueryState>
      </Section>
    </Screen>
  );
}
