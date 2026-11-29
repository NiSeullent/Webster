import { View } from 'react-native';
import { List, QueryState, Text, useTokens } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { SiteRow } from './SiteRow';

/** A user's profile (getUser + listUserSites). */
export function ProfileView({ userId }: { userId: string }) {
  const { c } = useTokens();
  const profile = useApiQuery('getUser', { path: { userId } });
  const sites = useCursorList('listUserSites', { path: { userId } });
  const p = profile.data;
  return (
    <>
      <QueryState loading={profile.loading} error={profile.error} onRetry={profile.reload} feature="Profiles">
        {p ? (
          <View style={{ alignItems: 'center', gap: 8 }}>
            <View style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
              <Text variant="title1" style={{ color: c.accent }}>
                {Array.from(p.display_name)[0] ?? '?'}
              </Text>
            </View>
            <Text variant="title1" accessibilityRole="header">
              {p.display_name}
            </Text>
            <Text secondary>@{p.handle}</Text>
            {p.bio ? <Text>{p.bio}</Text> : null}
            {p.counts ? (
              <Text variant="footnote" secondary>
                {p.counts.followers} followers · {p.counts.following} following · {p.counts.friends} friends
              </Text>
            ) : null}
          </View>
        ) : null}
      </QueryState>
      <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} feature="Sites" empty={sites.items.length === 0} emptyTitle="No sites yet" emptyIcon="feed">
        <List>
          {sites.items.map((s) => (
            <SiteRow key={s.id} site={s} />
          ))}
        </List>
      </QueryState>
    </>
  );
}
