import { router } from 'expo-router';
import type { Schema } from '@webster/sdk';
import { ListRow } from '@/ui';

export function SiteRow({ site }: { site: Schema<'SiteCard'> }) {
  return <ListRow icon="feed" title={site.title} subtitle={`${site.owner.display_name} · ${site.kind}`} onPress={() => router.push(`/s/${site.id}`)} />;
}
