'use client';
/** My short share links (listMyShareLinks): copy a link, see its click count. */
import Link from 'next/link';
import { Button, List, ListRow, useToast } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { compact, localPath } from '../common/format';

export function ShareLinksScreen() {
  const list = useCursorList('listMyShareLinks');
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Share links" subtitle="Short links you created" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Share links" empty={list.items.length === 0} emptyState={{ icon: 'link', title: 'No share links yet', description: 'Share a site to create one.' }}>
        <List label="Share links">
          {list.items.map((l) => (
            <ListRow
              key={l.code}
              icon="link"
              title={l.short_url}
              subtitle={<Link href={localPath(l.canonical_url)}>{l.canonical_url}</Link>}
              trailing={
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(l.short_url);
                      toast({ message: '복사했어요 / Copied', tone: 'success' });
                    } catch {
                      toast({ message: 'Copy failed', tone: 'danger' });
                    }
                  }}
                >
                  Copy · {compact(l.click_count)}
                </Button>
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
