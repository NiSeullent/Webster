import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Button, List, ListRow, LoadMore, notify, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { canonicalRoute } from '@/lib/deeplinks';

/** My short share links (listMyShareLinks): open the target, copy the link, see its click count. */
export default function ShareLinksScreen() {
  const list = useCursorList('listMyShareLinks');
  return (
    <Screen title="Share links" subtitle="Short links you created">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Share links" empty={list.items.length === 0} emptyTitle="No share links yet" emptyIcon="link">
        <List>
          {list.items.map((l) => (
            <ListRow
              key={l.code}
              icon="link"
              title={l.short_url}
              subtitle={`${l.target_type} · ${l.channel} · ${l.click_count} ${l.click_count === 1 ? 'click' : 'clicks'}`}
              onPress={() => router.push(canonicalRoute(l.canonical_url) as never)}
              trailing={
                <Button
                  title="Copy"
                  variant="ghost"
                  onPress={async () => {
                    await Clipboard.setStringAsync(l.short_url);
                    notify('복사했어요 / Copied');
                  }}
                />
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
