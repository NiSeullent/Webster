import { Button, List, ListRow, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { longDate } from '@/features/settings/ui';

const TARGET: Record<string, string> = {
  user: 'Account',
  site: 'Site',
  page: 'Page',
  story: 'Story',
  comment: 'Comment',
  message: 'Message',
  conversation: 'Conversation',
  guestbook_entry: 'Guestbook entry',
  collection: 'Collection',
  business: 'Business',
  product: 'Product',
  service: 'Service',
  listing: 'Listing',
  review: 'Review',
  asset: 'Media',
};

/** Reports I sent and their status (listMyReports). */
export default function ReportsScreen() {
  const list = useCursorList('listMyReports');
  return (
    <Screen title="Your reports" subtitle="Reports are confidential; you are told when they are resolved.">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Reports" empty={list.items.length === 0} emptyTitle="No reports" emptyIcon="flag">
        <List>
          {list.items.map((r) => (
            <ListRow key={r.id} icon="flag" title={`${TARGET[r.target_type] ?? r.target_type} · ${r.reason}`} subtitle={`${r.status} · ${longDate(r.created_at)}`} />
          ))}
        </List>
        {list.hasMore ? <Button title="Load more" loading={list.loadingMore} onPress={list.loadMore} /> : null}
      </QueryState>
    </Screen>
  );
}
