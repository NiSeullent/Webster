'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Avatar, Badge, ButtonLink, EmptyState, List, ListRow, Section, Tabs } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { Screen } from '@/shell/PageHeader';
import { SECONDARY_NAV } from '@/shell/nav';
import { SiteCardItem, SiteGrid } from '../common/items';
import { compact, timeAgo } from '../common/format';
import { EngageBar } from '../engage/EngageBar';
import { ReportSheet } from '../moderation/ReportSheet';
import { RelationshipActions } from '../social/RelationshipActions';
import s from './profile.module.css';

type Tab = 'sites' | 'stories' | 'collections' | 'more';

/**
 * Profile of any user (getUser): header with counts and the relationship actions, the published sites grid
 * (listUserSites), active stories (listUserStories) and visible collections (listUserCollections). `userId` omitted
 * = the signed-in viewer. A restricted profile (privacy) shows the summary only; a blocked one only "Unblock".
 */
export function ProfileScreen({ userId }: { userId?: string }) {
  const { viewer } = useSession();
  const id = userId ?? viewer?.id ?? '';
  const isMe = Boolean(viewer && viewer.id === id);
  const profile = useApiQuery('getUser', { path: { userId: id } }, { enabled: Boolean(id) });
  const p = profile.data;
  const hidden = !p || p.restricted || Boolean(p.relationship?.blocking);
  const [tab, setTab] = useState<Tab>('sites');
  // Story-kind sites belong to the Stories tab: the server leaves them out (exclude_kind) so every page is full.
  const sites = useCursorList('listUserSites', { path: { userId: id }, query: { exclude_kind: 'story' } }, { enabled: Boolean(id) && tab === 'sites' && !hidden });
  const stories = useCursorList('listUserStories', { path: { userId: id } }, { enabled: Boolean(id) && tab === 'stories' && !hidden });
  const collections = useCursorList('listUserCollections', { path: { userId: id } }, { enabled: Boolean(id) && tab === 'collections' && !hidden });
  const [report, setReport] = useState(false);

  if (!id) return <QueryState loading={false} error={null} />;
  const rel = p?.relationship;
  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'sites', label: 'Sites' },
    { key: 'stories', label: 'Stories' },
    { key: 'collections', label: 'Collections' },
  ];
  if (isMe) tabs.push({ key: 'more', label: 'More' });

  return (
    <Screen>
      <QueryState loading={profile.loading && !p} error={profile.error} onRetry={profile.reload} feature="Profiles" skeletonRows={2}>
        {p && p.cover && !hidden && (
          // eslint-disable-next-line @next/next/no-img-element -- media-origin URL
          <img src={p.cover.url} alt={p.cover.alt ?? ''} style={{ width: '100%', maxHeight: 200, objectFit: 'cover', borderRadius: 16, display: 'block', marginBottom: 12 }} />
        )}
        {p && (
          <header className={s.header}>
            <Avatar name={p.display_name} src={p.avatar?.url} size={96} ring={p.has_active_story} />
            <div className={s.identity}>
              <h1 className={s.name}>{p.display_name}</h1>
              <p className={s.handle}>
                @{p.handle} {rel?.friend && <Badge tone="success">Friend</Badge>} {rel?.followed_by && !isMe && <Badge>Follows you</Badge>}
              </p>
            </div>
            {p.bio && <p className={s.bio}>{p.bio}</p>}
            {(p.pronouns || p.location || p.links.length > 0) && (
              <p className={s.meta}>
                {p.pronouns && <span>{p.pronouns}</span>}
                {p.location && <span>{p.location}</span>}
                {p.links.map((l) => (
                  <a key={l.url} className={s.metaLink} href={l.url} rel="noopener noreferrer nofollow ugc" target="_blank">
                    {l.label}
                  </a>
                ))}
              </p>
            )}
            {p.counts && (
              // A list of counters (a <dl> may not contain links as groups, axe definition-list/dlitem): each entry
              // reads "12 Followers", the number first as shown.
              <ul className={s.counts} aria-label="Profile counts">
                <li>
                  <Link href={`/u/${p.id}/followers`}>
                    <span className={s.countValue}>{compact(p.counts.followers)}</span> <span className={s.countLabel}>Followers</span>
                  </Link>
                </li>
                <li>
                  <Link href={`/u/${p.id}/following`}>
                    <span className={s.countValue}>{compact(p.counts.following)}</span> <span className={s.countLabel}>Following</span>
                  </Link>
                </li>
                <li>
                  <Link href={`/u/${p.id}/friends`}>
                    <span className={s.countValue}>{compact(p.counts.friends)}</span> <span className={s.countLabel}>Friends</span>
                  </Link>
                </li>
                <li>
                  <span className={s.countItem}>
                    <span className={s.countValue}>{compact(p.counts.sites)}</span> <span className={s.countLabel}>Sites</span>
                  </span>
                </li>
              </ul>
            )}
            <div className={s.actions}>
              {isMe ? (
                <>
                  <ButtonLink href="/settings/profile" icon="studio">Edit profile</ButtonLink>
                  <ButtonLink href="/stories/new" icon="story">New story</ButtonLink>
                  <ButtonLink href="/settings" icon="settings">Settings</ButtonLink>
                </>
              ) : (
                rel && <RelationshipActions user={p} rel={rel} guestbookId={p.guestbook_id} onChanged={profile.reload} onReport={() => setReport(true)} />
              )}
            </div>
          </header>
        )}
      </QueryState>

      {p && rel?.blocking ? (
        <EmptyState icon="block" title={`You blocked @${p.handle}`} description="You won’t see each other’s sites, stories, comments or search results." />
      ) : p?.restricted ? (
        <EmptyState icon="lock" title="This profile is private" description="Follow or befriend this person to see more." />
      ) : !p ? null : (
        <Tabs label="Profile sections" value={tab} onChange={setTab} items={tabs}>
          {tab === 'sites' && (
            <QueryState
              loading={sites.loading}
              error={sites.error}
              onRetry={sites.reload}
              feature="Sites"
              empty={sites.items.length === 0}
              emptyState={{ icon: 'feed', title: 'No sites yet', description: isMe ? 'Publish a site from Studio.' : undefined, action: isMe ? <ButtonLink href="/studio" variant="primary">Open Studio</ButtonLink> : undefined }}
            >
              <SiteGrid>
                {/* Story sites belong to the Stories tab (they expire), never to the Sites grid. */}
                {sites.items.map((site) => (
                  <SiteCardItem key={site.id} site={site}>
                    <EngageBar site={site} />
                  </SiteCardItem>
                ))}
              </SiteGrid>
              <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onClick={sites.loadMore} />
            </QueryState>
          )}
          {tab === 'stories' && (
            <QueryState loading={stories.loading} error={stories.error} onRetry={stories.reload} feature="Stories" empty={stories.items.length === 0} emptyState={{ icon: 'story', title: 'No active stories' }}>
              <List label="Stories">
                {stories.items.map((st) => (
                  <ListRow key={st.id} href={`/st/${st.id}`} icon="story" title={`Story · ${st.pages.length} pages`} subtitle={`${st.seen ? 'Seen' : 'New'} · posted ${timeAgo(st.created_at)}`} />
                ))}
              </List>
              <LoadMore hasMore={stories.hasMore} loading={stories.loadingMore} onClick={stories.loadMore} />
            </QueryState>
          )}
          {tab === 'collections' && (
            <QueryState loading={collections.loading} error={collections.error} onRetry={collections.reload} feature="Collections" empty={collections.items.length === 0} emptyState={{ icon: 'collection', title: 'No collections to show' }}>
              <List label="Collections">
                {collections.items.map((c) => (
                  <ListRow key={c.id} href={`/collections/${c.id}`} icon="collection" title={c.title} subtitle={`${compact(c.item_count)} items · ${c.visibility}`} />
                ))}
              </List>
              <LoadMore hasMore={collections.hasMore} loading={collections.loadingMore} onClick={collections.loadMore} />
            </QueryState>
          )}
          {tab === 'more' && (
            <Section>
              <List label="More">
                {SECONDARY_NAV.map((n) => (
                  <ListRow key={n.href} href={n.href} icon={n.icon} title={n.label} />
                ))}
              </List>
            </Section>
          )}
        </Tabs>
      )}
      {p && <ReportSheet open={report} onClose={() => setReport(false)} target={{ target_type: 'user', target_id: p.id }} subject={`@${p.handle}`} />}
    </Screen>
  );
}
