'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Button, ButtonLink, List, ListRow, Menu, Section, Tabs, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { Screen } from '@/shell/PageHeader';
import { SECONDARY_NAV } from '@/shell/nav';
import { SiteCardItem, SiteGrid } from '../common/items';
import { compact } from '../common/format';
import { ReportSheet } from '../moderation/ReportSheet';
import s from './profile.module.css';

function FollowButton({ profile, onChange }: { profile: Schema<'UserProfile'>; onChange: (following: boolean, followers: number) => void }) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const following = profile.relationship?.following ?? false;
  return (
    <Button
      variant={following ? 'secondary' : 'primary'}
      loading={pending}
      aria-pressed={following}
      onClick={async () => {
        setPending(true);
        try {
          const r = following
            ? await browserApi().call('unfollowUser', { path: { userId: profile.id } })
            : await browserApi().call('followUser', { path: { userId: profile.id }, body: {} });
          onChange(r.following, r.follower_count);
        } catch (e) {
          toast({ message: errorMessage(e), tone: 'danger' });
        } finally {
          setPending(false);
        }
      }}
    >
      {following ? 'Following' : 'Follow'}
    </Button>
  );
}

/** Profile of any user (getUser + listUserSites). `userId` omitted = the signed-in viewer. */
export function ProfileScreen({ userId }: { userId?: string }) {
  const { viewer } = useSession();
  const id = userId ?? viewer?.id ?? '';
  const isMe = Boolean(viewer && viewer.id === id);
  const profile = useApiQuery('getUser', { path: { userId: id } }, { enabled: Boolean(id) });
  const sites = useCursorList('listUserSites', { path: { userId: id } }, { enabled: Boolean(id) });
  const [tab, setTab] = useState<'sites' | 'more'>('sites');
  const [report, setReport] = useState(false);
  const toast = useToast();
  const p = profile.data;

  const router = useRouter();
  async function act(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast({ message: ok, tone: 'success' });
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    }
  }

  if (!id) return <QueryState loading={false} error={null} />;

  return (
    <Screen>
      <QueryState loading={profile.loading} error={profile.error} onRetry={profile.reload} feature="Profiles" skeletonRows={2}>
        {p && (
          <header className={s.header}>
            <Avatar name={p.display_name} src={p.avatar?.url} size={96} ring={p.has_active_story} />
            <div className={s.identity}>
              <h1 className={s.name}>{p.display_name}</h1>
              <p className={s.handle}>@{p.handle}</p>
            </div>
            {p.bio && <p className={s.bio}>{p.bio}</p>}
            {p.counts && (
              <dl className={s.counts}>
                <Link href={`/u/${p.id}/followers`}>
                  <dt>Followers</dt>
                  <dd>{compact(p.counts.followers)}</dd>
                </Link>
                <Link href={`/u/${p.id}/following`}>
                  <dt>Following</dt>
                  <dd>{compact(p.counts.following)}</dd>
                </Link>
                <div>
                  <dt>Friends</dt>
                  <dd>{compact(p.counts.friends)}</dd>
                </div>
                <div>
                  <dt>Sites</dt>
                  <dd>{compact(p.counts.sites)}</dd>
                </div>
              </dl>
            )}
            <div className={s.actions}>
              {isMe ? (
                <>
                  <ButtonLink href="/settings/profile" icon="studio">Edit profile</ButtonLink>
                  <ButtonLink href="/settings" icon="settings">Settings</ButtonLink>
                </>
              ) : (
                <>
                  <FollowButton
                    profile={p}
                    onChange={(following, followers) =>
                      profile.setData((prev) => ({
                        ...prev!,
                        relationship: prev!.relationship ? { ...prev!.relationship, following } : prev!.relationship,
                        counts: prev!.counts ? { ...prev!.counts, followers } : prev!.counts,
                      }))
                    }
                  />
                  {p.relationship?.can_dm !== false && <ButtonLink href={`/messages/new?user=${p.id}`} icon="message">Message</ButtonLink>}
                  <Menu
                    label="More actions"
                    items={[
                      { key: 'guestbook', label: 'Guestbook', icon: 'guestbook', onSelect: () => router.push(`/guestbook/${p.guestbook_id}`) },
                      {
                        key: 'mute',
                        label: 'Mute',
                        icon: 'mute',
                        onSelect: () => void act(() => browserApi().call('muteUser', { path: { userId: p.id }, body: { mute_sites: true, mute_stories: true } }), `Muted @${p.handle}`),
                      },
                      {
                        key: 'block',
                        label: 'Block',
                        icon: 'block',
                        danger: true,
                        onSelect: () => void act(() => browserApi().call('blockUser', { path: { userId: p.id } }), `Blocked @${p.handle}`),
                      },
                      { key: 'report', label: 'Report', icon: 'flag', danger: true, onSelect: () => setReport(true) },
                    ]}
                  />
                </>
              )}
            </div>
          </header>
        )}
      </QueryState>

      <Tabs
        label="Profile sections"
        value={tab}
        onChange={setTab}
        items={isMe ? [{ key: 'sites', label: 'Sites' }, { key: 'more', label: 'More' }] : [{ key: 'sites', label: 'Sites' }]}
      >
        {tab === 'sites' ? (
          <QueryState
            loading={sites.loading}
            error={sites.error}
            onRetry={sites.reload}
            feature="Sites"
            empty={sites.items.length === 0}
            emptyState={{ icon: 'feed', title: 'No sites yet', description: isMe ? 'Publish a site from Studio.' : undefined, action: isMe ? <ButtonLink href="/studio" variant="primary">Open Studio</ButtonLink> : undefined }}
          >
            <SiteGrid>
              {sites.items.map((site) => (
                <SiteCardItem key={site.id} site={site} />
              ))}
            </SiteGrid>
            <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onClick={sites.loadMore} />
          </QueryState>
        ) : (
          <Section>
            <List label="More">
              {SECONDARY_NAV.map((n) => (
                <ListRow key={n.href} href={n.href} icon={n.icon} title={n.label} />
              ))}
            </List>
          </Section>
        )}
      </Tabs>
      {p && <ReportSheet open={report} onClose={() => setReport(false)} target={{ target_type: 'user', target_id: p.id }} subject={`@${p.handle}`} />}
    </Screen>
  );
}
