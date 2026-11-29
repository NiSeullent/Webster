'use client';
/**
 * Marketplace (A09): browse/search templates, components and designs; listing detail with acquire (free or paid
 * through the payment adapter), install into one of your projects or start a new site from it, reviews; the seller's
 * listings and listing creation from a project version (re-compiled in the server sandbox).
 */
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isApiError, type Schema } from '@webster/sdk';
import { Avatar, Badge, Button, ButtonLink, Card, Input, List, ListRow, SegmentedControl, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { money, timeAgo } from '../common/format';
import s from './commerce.module.css';

type Kind = 'all' | Schema<'ListingKind'>;

function stars(avg: number | null | undefined): string {
  if (!avg) return '☆☆☆☆☆';
  const n = Math.round(avg);
  return '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
}

function gateError(e: unknown): string {
  if (isApiError(e) && e.code === 'compile_failed') {
    const d = (e.details as { diagnostics?: Array<{ code: string; message: string }> } | undefined)?.diagnostics ?? [];
    return `The version does not compile: ${d.slice(0, 2).map((x) => `${x.code} ${x.message}`).join('; ')}`;
  }
  if (isApiError(e) && e.code === 'payment_failed') return 'The payment was declined. Nothing was charged.';
  return errorMessage(e);
}

export function MarketplaceScreen() {
  const [kind, setKind] = useState<Kind>('all');
  const [sort, setSort] = useState<'popular' | 'recent' | 'rating'>('popular');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useCursorList('browseListings', { query: { ...(kind === 'all' ? {} : { kind }), sort, ...(query ? { q: query } : {}) } });
  return (
    <Screen>
      <PageHeader title="Marketplace" subtitle="Templates, components and designs" />
      <div className={s.row}>
        <ButtonLink href="/marketplace/acquisitions" icon="bookmark">My library</ButtonLink>
        <ButtonLink href="/marketplace/sell" icon="plus" variant="primary">Sell</ButtonLink>
      </div>
      <form
        role="search"
        className={s.row}
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q.trim());
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <Input label="Search the marketplace" hideLabel placeholder="Search templates, components, designs" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} />
        </div>
        <Button type="submit" icon="search">Search</Button>
      </form>
      <SegmentedControl
        label="Listing kind"
        value={kind}
        onChange={setKind}
        options={[{ value: 'all', label: 'All' }, { value: 'template', label: 'Template' }, { value: 'component', label: 'Component' }, { value: 'design', label: 'Design' }]}
      />
      <SegmentedControl label="Sort" value={sort} onChange={setSort} options={[{ value: 'popular', label: 'Popular' }, { value: 'recent', label: 'New' }, { value: 'rating', label: 'Top rated' }]} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="The marketplace" empty={list.items.length === 0} emptyState={{ icon: 'marketplace', title: 'No listings found' }}>
        <div className={s.grid}>
          {list.items.map((l) => (
            <Card key={l.id} className={s.linkCard}>
                <div className={s.tile}>
                  <div className={s.swatch}>{l.cover ? <img src={l.cover.url} alt="" /> : <span aria-hidden>{l.kind}</span>}</div>
                  <div className={s.between}>
                    <Badge tone="accent">{l.kind}</Badge>
                    <span className={s.price}>{money(l.price)}</span>
                  </div>
                  <h3 className={s.h3}>
                    <Link href={`/marketplace/${l.id}`} className={s.cardLink}>
                      {l.title}
                    </Link>
                  </h3>
                  <p className={`${s.muted} ${s.small}`}>{l.summary}</p>
                  <p className={`${s.muted} ${s.small}`}>
                    <span className={s.stars} aria-label={l.rating.average ? `${l.rating.average} of 5` : 'No ratings'}>{stars(l.rating.average)}</span> ({l.rating.count}) · by @{l.seller.handle} · {l.acquisition_count} uses
                  </p>
                </div>
              </Card>
          ))}
        </div>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

export function ListingScreen({ listingId }: { listingId: string }) {
  const listing = useApiQuery('getListing', { path: { listingId } });
  const reviews = useCursorList('listListingReviews', { path: { listingId } });
  const router = useRouter();
  const toast = useToast();
  const [installOpen, setInstallOpen] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const acquire = useMutation(() => browserApi().call('acquireListing', { path: { listingId }, body: {} }));
  const createSite = useMutation((acqId: string, title: string) =>
    browserApi().call('createSite', { body: { kind: 'page', title, from_acquisition_id: acqId } }),
  );
  const status = useMutation((st: 'published' | 'unlisted' | 'draft') => browserApi().call('updateListing', { path: { listingId }, body: { status: st } }));
  const l = listing.data;
  const acqId = l?.viewer?.acquisition_id ?? null;

  async function onAcquire() {
    const a = await acquire.run();
    if (a) {
      toast({ message: a.status === 'completed' ? 'Added to your library' : 'Complete the payment to finish', tone: 'success' });
      if (a.payment?.next_action?.type === 'redirect' && a.payment.next_action.url) window.location.assign(a.payment.next_action.url);
      listing.reload();
    } else if (isApiError(acquire.error) && acquire.error.status === 401) router.push(`/login?next=/marketplace/${listingId}`);
  }

  async function onNewSite() {
    if (!acqId || !l) return;
    const site = await createSite.run(acqId, l.title);
    if (site) {
      toast({ message: `Created “${site.title}”`, tone: 'success' });
      router.push(`/studio/${site.id}`);
    }
  }

  return (
    <Screen>
      <QueryState loading={listing.loading} error={listing.error} onRetry={listing.reload} feature="The marketplace">
        {l && (
          <>
            <PageHeader title={l.title} subtitle={`${l.kind} · ${l.license} license`} backHref="/marketplace" />
            <Card>
              <div className={s.stack}>
                <div className={s.between}>
                  <span className={s.row}>
                    <Avatar name={l.seller.display_name} src={l.seller.avatar?.url} size={40} />
                    <Link href={`/u/${l.seller.id}`} className={s.personLink}>{l.seller.display_name}</Link>
                  </span>
                  <span className={s.price} style={{ fontSize: 20 }}>{money(l.price)}</span>
                </div>
                <p style={{ margin: 0 }}>{l.summary}</p>
                {l.description && l.description !== l.summary ? <p className={s.muted} style={{ whiteSpace: 'pre-wrap' }}>{l.description}</p> : null}
                <p className={`${s.muted} ${s.small}`}>
                  <span className={s.stars}>{stars(l.rating.average)}</span> {l.rating.average ?? '–'} ({l.rating.count} reviews) · {l.acquisition_count} uses
                  {l.status !== 'published' ? <> · <Badge tone="warning">{l.status}</Badge></> : null}
                </p>
                {l.current_version ? (
                  <p className={`${s.muted} ${s.small}`}>
                    v{l.current_version.version} · entry <span className={s.code}>{l.current_version.entry}</span> · {l.current_version.files.map((f) => f.path).join(', ')}
                  </p>
                ) : null}
                {acquire.error && !(isApiError(acquire.error) && acquire.error.status === 401) ? <p role="alert" className={s.error}>{gateError(acquire.error)}</p> : null}
                {createSite.error ? <p role="alert" className={s.error}>{errorMessage(createSite.error)}</p> : null}
                <div className={s.row}>
                  {l.viewer?.is_seller ? (
                    <>
                      {l.status !== 'published' && <Button variant="primary" loading={status.pending} onClick={async () => { const r = await status.run('published'); if (r) listing.setData(r); }}>Publish listing</Button>}
                      {l.status === 'published' && <Button loading={status.pending} onClick={async () => { const r = await status.run('unlisted'); if (r) listing.setData(r); }}>Unlist</Button>}
                    </>
                  ) : acqId ? (
                    <>
                      <Button variant="primary" icon="plus" onClick={() => setInstallOpen(true)}>Install into a project</Button>
                      <Button icon="studio" loading={createSite.pending} onClick={onNewSite}>New site from this</Button>
                    </>
                  ) : (
                    <Button variant="primary" loading={acquire.pending} onClick={onAcquire}>{l.price.amount === 0 ? 'Get for free' : `Buy · ${money(l.price)}`}</Button>
                  )}
                  {l.demo_site_id ? <ButtonLink href={`/s/${l.demo_site_id}`} icon="external">Live demo</ButtonLink> : null}
                </div>
              </div>
            </Card>
            <section aria-label="Reviews" className={s.stack}>
              <h2 className={s.h2}>Reviews</h2>
              {acqId && !l.viewer?.is_seller && !reviewed ? <ReviewForm listingId={listingId} onDone={() => { setReviewed(true); reviews.reload(); listing.reload(); }} /> : null}
              <QueryState loading={reviews.loading} error={reviews.error} empty={reviews.items.length === 0} emptyState={{ icon: 'comment', title: 'No reviews yet' }}>
                <List label="Reviews">
                  {reviews.items.map((r) => (
                    <ReviewRow key={r.id} review={r} isSeller={Boolean(l.viewer?.is_seller)} onChange={(x) => reviews.setItems((xs) => xs.map((y) => (y.id === x.id ? x : y)))} />
                  ))}
                </List>
              </QueryState>
            </section>
            {installOpen && acqId && <InstallSheet acquisitionId={acqId} onClose={() => setInstallOpen(false)} />}
          </>
        )}
      </QueryState>
    </Screen>
  );
}

function ReviewRow({ review, isSeller, onChange }: { review: Schema<'Review'>; isSeller: boolean; onChange: (r: Schema<'Review'>) => void }) {
  const [reply, setReply] = useState('');
  const send = useMutation(() => browserApi().call('replyListingReview', { path: { reviewId: review.id }, body: { body: reply.trim() } }));
  return (
    <ListRow
      leading={<Avatar name={review.author.display_name} src={review.author.avatar?.url} size={40} />}
      title={<><span className={s.stars} aria-label={`${review.rating} of 5`}>{stars(review.rating)}</span> {review.author.display_name}</>}
      subtitle={
        <>
          {review.body} <span className={s.muted}>· {timeAgo(review.created_at)}</span>
          {review.seller_reply ? <><br />Seller: {review.seller_reply}</> : null}
          {isSeller && !review.seller_reply ? (
            <span className={s.row} style={{ marginTop: 8 }}>
              <Input label="Reply" hideLabel placeholder="Reply as the seller" value={reply} onChange={(e) => setReply(e.target.value)} maxLength={2000} />
              <Button size="sm" disabled={!reply.trim()} loading={send.pending} onClick={async () => { const r = await send.run(); if (r) onChange(r); }}>Reply</Button>
            </span>
          ) : null}
        </>
      }
    />
  );
}

function ReviewForm({ listingId, onDone }: { listingId: string; onDone: () => void }) {
  const [rating, setRating] = useState(5);
  const [body, setBody] = useState('');
  const [posted, setPosted] = useState(false);
  const toast = useToast();
  const send = useMutation(() => browserApi().call('createListingReview', { path: { listingId }, body: { rating, body: body.trim() } }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await send.run()) {
      toast({ message: 'Thanks for the review', tone: 'success' });
      setBody('');
      setPosted(true);
      onDone();
    }
  }
  if (posted) return null;
  return (
    <Card>
      <form className={s.form} onSubmit={submit} aria-label="Write a review">
        {send.error ? <p role="alert" className={s.error}>{isApiError(send.error) && send.error.code === 'conflict' ? 'You already reviewed this listing.' : errorMessage(send.error)}</p> : null}
        <div className={s.slots} role="radiogroup" aria-label="Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={rating === n} className={s.slot} aria-pressed={rating === n} onClick={() => setRating(n)}>
              {n}★
            </button>
          ))}
        </div>
        <TextArea label="Review" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={2} />
        <div className={s.row}>
          <Button type="submit" variant="primary" loading={send.pending}>Post review</Button>
        </div>
      </form>
    </Card>
  );
}

function InstallSheet({ acquisitionId, onClose }: { acquisitionId: string; onClose: () => void }) {
  const sites = useCursorList('listStudioSites');
  const [siteId, setSiteId] = useState('');
  const [result, setResult] = useState<Schema<'InstallResult'> | null>(null);
  const toast = useToast();
  const install = useMutation((overwrite: boolean) => browserApi().call('installAcquisition', { path: { acquisitionId }, body: { site_id: siteId, overwrite } }));
  async function go(overwrite: boolean) {
    const r = await install.run(overwrite);
    if (r) {
      setResult(r);
      toast({ message: `Installed into ${r.install_path}`, tone: 'success' });
    }
  }
  const conflict = isApiError(install.error) && install.error.status === 409;
  return (
    <Sheet
      open
      onClose={onClose}
      title="Install into a project"
      description="The files are copied into your project. Nothing is published until you publish."
      actions={
        result ? (
          <ButtonLink href={`/studio/${result.site_id}`} variant="primary">Open in Studio</ButtonLink>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            {conflict ? <Button variant="danger" loading={install.pending} onClick={() => go(true)}>Overwrite</Button> : null}
            <Button variant="primary" disabled={!siteId} loading={install.pending} onClick={() => go(false)}>Install</Button>
          </>
        )
      }
    >
      <div className={s.form}>
        {install.error ? <p role="alert" className={s.error}>{conflict ? 'These files already exist in the project.' : errorMessage(install.error)}</p> : null}
        {result ? (
          <>
            <p style={{ margin: 0 }}>Copied to <span className={s.code}>{result.install_path}</span>:</p>
            <ul>{result.files.map((f) => <li key={f.path} className={s.code}>{f.path}</li>)}</ul>
            <p className={s.muted}>Import it from your main.wview, then publish.</p>
          </>
        ) : (
          <QueryState loading={sites.loading} error={sites.error} empty={sites.items.length === 0} emptyState={{ icon: 'studio', title: 'No projects', description: 'Create a site in Studio first.' }}>
            <label className={s.label}>
              Project
              <select className={s.select} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                <option value="">Choose a project…</option>
                {sites.items.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
              </select>
            </label>
          </QueryState>
        )}
      </div>
    </Sheet>
  );
}

export function AcquisitionsScreen() {
  const list = useCursorList('listMyAcquisitions');
  return (
    <Screen>
      <PageHeader title="My library" subtitle="Templates, components and designs you got" backHref="/marketplace" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyState={{ icon: 'marketplace', title: 'Nothing here yet', action: <ButtonLink href="/marketplace" variant="primary">Browse</ButtonLink> }}>
        <List label="Acquisitions">
          {list.items.map((a) => (
            <ListRow
              key={a.id}
              href={a.listing ? `/marketplace/${a.listing.id}` : undefined}
              icon="marketplace"
              title={a.listing?.title ?? 'Removed listing'}
              subtitle={`${money(a.price)} · ${timeAgo(a.created_at)} · ${a.installs.length} installs`}
              trailing={<Badge tone={a.status === 'completed' ? 'success' : 'warning'}>{a.status.replace('_', ' ')}</Badge>}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Seller
// ---------------------------------------------------------------------------------------------------------------

export function SellScreen() {
  const mine = useCursorList('listMyListings');
  const [open, setOpen] = useState(false);
  return (
    <Screen>
      <PageHeader title="Sell on the marketplace" subtitle="List a template, component or design from one of your projects" backHref="/marketplace" actions={<Button variant="primary" icon="plus" onClick={() => setOpen(true)}>New listing</Button>} />
      <QueryState loading={mine.loading} error={mine.error} onRetry={mine.reload} empty={mine.items.length === 0} emptyState={{ icon: 'marketplace', title: 'No listings yet', description: 'Save a version of a project that uses your template, component or design, then list it.' }}>
        <List label="Your listings">
          {mine.items.map((l) => (
            <ListRow key={l.id} href={`/marketplace/${l.id}`} icon="marketplace" title={l.title} subtitle={`${l.kind} · ${money(l.price)} · ${l.acquisition_count} uses · ${l.rating.count} reviews`} />
          ))}
        </List>
        <LoadMore hasMore={mine.hasMore} loading={mine.loadingMore} onClick={mine.loadMore} />
      </QueryState>
      {open && <NewListingSheet onClose={() => setOpen(false)} onCreated={() => { setOpen(false); mine.reload(); }} />}
    </Screen>
  );
}

function NewListingSheet({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const router = useRouter();
  const sites = useCursorList('listStudioSites');
  const [siteId, setSiteId] = useState('');
  const versions = useCursorList('listVersions', { path: { siteId } }, { enabled: Boolean(siteId) });
  const [versionId, setVersionId] = useState('');
  const [kind, setKind] = useState<Schema<'ListingKind'>>('template');
  const [entry, setEntry] = useState('');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [price, setPrice] = useState('0');
  const [publish, setPublish] = useState(true);
  const create = useMutation(async () => {
    const l = await browserApi().call('createListing', {
      body: {
        kind,
        title: title.trim(),
        summary: summary.trim(),
        source_site_id: siteId,
        price_amount: Number(price || '0'),
        license: 'personal',
        first_version: { source_version_id: versionId, version: '1.0.0', entry: entry.trim() },
      },
    });
    return publish ? browserApi().call('updateListing', { path: { listingId: l.id }, body: { status: 'published' } }) : l;
  });
  const valid = siteId && versionId && /^[A-Z][A-Za-z0-9_]{0,63}$/.test(entry.trim()) && title.trim() && /^\d+$/.test(price);
  return (
    <Sheet
      open
      onClose={onClose}
      title="New listing"
      description="The version is re-compiled in the WEBSTER sandbox before it is listed. Its main.wview must import and use the entry."
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form="listing-form"
            loading={create.pending}
            disabled={!valid}
          >
            Create listing
          </Button>
        </>
      }
    >
      <form
        id="listing-form"
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          const l = await create.run();
          if (l) {
            onCreated();
            router.push(`/marketplace/${l.id}`);
          }
        }}
      >
        {create.error ? <p role="alert" className={s.error}>{gateError(create.error)}</p> : null}
        <label className={s.label}>
          Project
          <select className={s.select} value={siteId} onChange={(e) => { setSiteId(e.target.value); setVersionId(''); }}>
            <option value="">Choose a project…</option>
            {sites.items.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
          </select>
        </label>
        <label className={s.label}>
          Version
          <select className={s.select} value={versionId} onChange={(e) => setVersionId(e.target.value)} disabled={!siteId}>
            <option value="">{siteId && versions.items.length === 0 && !versions.loading ? 'Save a version in Studio first' : 'Choose a version…'}</option>
            {versions.items.map((v) => <option key={v.id} value={v.id}>#{v.number} {v.message || ''} · {timeAgo(v.created_at)}</option>)}
          </select>
        </label>
        <SegmentedControl label="Kind" value={kind} onChange={setKind} options={[{ value: 'template', label: 'Template' }, { value: 'component', label: 'Component' }, { value: 'design', label: 'Design' }]} />
        <Input label="Entry" hint={`Name of the exported ${kind} (e.g. ${kind === 'template' ? 'NameCard' : kind === 'design' ? 'Sunset' : 'ProductTile'})`} value={entry} onChange={(e) => setEntry(e.target.value)} maxLength={64} required />
        <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} required />
        <Input label="Summary" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={200} />
        <Input label="Price (KRW, 0 = free)" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))} />
        <label className={s.row}>
          <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} /> Publish right away
        </label>
      </form>
    </Sheet>
  );
}
