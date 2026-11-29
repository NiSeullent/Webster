'use client';
/** Business (A09 fills management) and Marketplace (A09) entry screens. */
import { useState } from 'react';
import { isApiError, type Schema } from '@webster/sdk';
import { Avatar, Badge, Card, EmptyState, List, ListRow, SegmentedControl, Section } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { money } from '../common/format';

/** My business profile (getMyBusiness; 404 → not set up yet) and its orders / bookings entry points. */
export function BusinessScreen() {
  const biz = useApiQuery('getMyBusiness');
  const notSetUp = isApiError(biz.error) && biz.error.status === 404;
  return (
    <Screen>
      <PageHeader title="Business" subtitle="Shop, services and bookings" />
      {notSetUp ? (
        <EmptyState icon="business" title="Set up your business" description="Sell products and take bookings right from your sites." />
      ) : (
        <QueryState loading={biz.loading} error={biz.error} onRetry={biz.reload} feature="Business tools">
          {biz.data && (
            <>
              <Card>
                <h2 style={{ margin: 0 }}>{biz.data.name}</h2>
                <p style={{ margin: '4px 0 0', color: 'var(--wui-color-text-secondary)' }}>
                  {biz.data.category} · <Badge tone={biz.data.status === 'active' ? 'success' : 'neutral'}>{biz.data.status}</Badge>
                </p>
              </Card>
              <Section title="Manage">
                <List>
                  <ListRow icon="business" title="Products" subtitle={biz.data.accepts_orders ? 'Accepting orders' : 'Orders off'} />
                  <ListRow icon="story" title="Services & bookings" subtitle={biz.data.accepts_bookings ? 'Accepting bookings' : 'Bookings off'} />
                </List>
              </Section>
            </>
          )}
        </QueryState>
      )}
    </Screen>
  );
}

type Kind = 'all' | Schema<'ListingKind'>;

/** Marketplace: templates, components and designs (browseListings). */
export function MarketplaceScreen() {
  const [kind, setKind] = useState<Kind>('all');
  const list = useCursorList('browseListings', kind === 'all' ? undefined : { query: { kind } });
  return (
    <Screen>
      <PageHeader title="Marketplace" subtitle="Templates, components and designs" />
      <SegmentedControl
        label="Listing kind"
        value={kind}
        onChange={setKind}
        options={[
          { value: 'all', label: 'All' },
          { value: 'template', label: 'Templates' },
          { value: 'component', label: 'Components' },
          { value: 'design', label: 'Designs' },
        ]}
      />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="The marketplace" empty={list.items.length === 0} emptyState={{ icon: 'marketplace', title: 'No listings yet' }}>
        <List label="Listings">
          {list.items.map((l) => (
            <ListRow key={l.id} leading={<Avatar name={l.title} src={l.cover?.url} size={48} />} title={l.title} subtitle={`${l.kind} · by @${l.seller.handle}`} trailing={money(l.price)} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
