import { useLocalSearchParams } from 'expo-router';
import { EmptyState, Screen } from '@/ui';
import { CommentsScreen } from '@/features/comments/CommentsScreen';

const TARGET = /^(sit|pag|sto)_[0-9A-HJKMNP-TV-Z]{26}$/;
const TYPES = { sit: 'site', pag: 'page', sto: 'story' } as const;

/**
 * `/comments?target_type=site|page|story&target_id=<id>[&site=<siteId>][&highlight=<cmt_>]` — opened by
 * `webster.comment.open` (host.openCommentSheet), Home cards and site rows.
 */
export default function CommentsRoute() {
  const q = useLocalSearchParams<{ target_type?: string; target_id?: string; site?: string; highlight?: string }>();
  const m = TARGET.exec(q.target_id ?? '');
  const type = m ? TYPES[m[1] as keyof typeof TYPES] : null;
  if (!m || !type || (q.target_type && q.target_type !== type)) {
    return (
      <Screen>
        <EmptyState icon="comment" title="Nothing selected" description="Open comments from a site or a story." />
      </Screen>
    );
  }
  const site = q.site && /^sit_[0-9A-HJKMNP-TV-Z]{26}$/.test(q.site) ? q.site : null;
  return <CommentsScreen key={q.target_id} target={{ target_type: type, target_id: q.target_id! }} siteId={site} highlight={q.highlight ?? null} />;
}
