'use client';
/**
 * Marketplace (A09): browse/search templates, components and designs; listing detail with acquire (free or paid
 * through the payment adapter), install into one of your projects or start a new site from it, reviews; the seller's
 * listings and listing creation from a project version (re-compiled in the server sandbox).
 */
import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isApiError, type Schema } from '@webster/sdk';
import { Avatar, Badge, Button, ButtonLink, Card, Input, List, ListRow, SegmentedControl, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { longDate, money, timeAgo } from '../common/format';
import { ReportSheet } from '../moderation/ReportSheet';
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
  const versions = useCursorList('listListingVersions', { path: { listingId } });
  const { viewer } = useSession();
  const router = useRouter();
  const toast = useToast();
  const [reporting, setReporting] = useState(false);
  const remove = useMutation(async () => {
    await browserApi().call('deleteListing', { path: { listingId } });
    return true;
  });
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
                  {l.viewer?.is_seller ? (
                    <Button
                      variant="danger"
                      loading={remove.pending}
                      onClick={async () => {
                        if (!window.confirm('Withdraw this listing? People who already got it keep access.')) return;
                        if (await remove.run()) {
                          toast({ message: 'Listing withdrawn', tone: 'success' });
                          router.push('/marketplace/sell');
                        }
                      }}
                    >
                      Withdraw listing
                    </Button>
                  ) : viewer ? (
                    <Button variant="ghost" icon="flag" onClick={() => setReporting(true)}>
                      Report listing
                    </Button>
                  ) : null}
                </div>
                {remove.error ? <p role="alert" className={s.error}>{errorMessage(remove.error)}</p> : null}
              </div>
            </Card>
            <section aria-label="Versions" className={s.stack}>
              <h2 className={s.h2}>Versions</h2>
              <QueryState loading={versions.loading} error={versions.error} empty={versions.items.length === 0} emptyState={{ icon: 'marketplace', title: 'No versions yet' }}>
                <List label="Versions">
                  {versions.items.map((v) => (
                    <ListRow key={v.id} icon="marketplace" title={`v${v.version}${l.current_version?.id === v.id ? ' (current)' : ''}`} subtitle={[v.changelog, longDate(v.created_at)].filter(Boolean).join(' · ')} />
                  ))}
                </List>
                <LoadMore hasMore={versions.hasMore} loading={versions.loadingMore} onClick={versions.loadMore} />
              </QueryState>
            </section>
            <section aria-label="Reviews" className={s.stack}>
              <h2 className={s.h2}>Reviews</h2>
              {acqId && !l.viewer?.is_seller && !reviewed && !reviews.items.some((r) => r.author.id === viewer?.id) ? <ReviewForm listingId={listingId} onDone={() => { setReviewed(true); reviews.reload(); listing.reload(); }} /> : null}
              <QueryState loading={reviews.loading} error={reviews.error} empty={reviews.items.length === 0} emptyState={{ icon: 'comment', title: 'No reviews yet' }}>
                <List label="Reviews">
                  {reviews.items.map((r) => (
                    <ReviewRow
                      key={r.id}
                      review={r}
                      isSeller={Boolean(l.viewer?.is_seller)}
                      onChange={(x) => reviews.setItems((xs) => xs.map((y) => (y.id === x.id ? x : y)))}
                      onRemoved={() => {
                        reviews.setItems((xs) => xs.filter((y) => y.id !== r.id));
                        setReviewed(false);
                        listing.reload();
                      }}
                    />
                  ))}
                </List>
              </QueryState>
            </section>
            {installOpen && acqId && <InstallSheet acquisitionId={acqId} onClose={() => setInstallOpen(false)} />}
            {reporting && <ReportSheet open onClose={() => setReporting(false)} target={{ target_type: 'listing', target_id: l.id }} subject={`“${l.title}”`} />}
          </>
        )}
      </QueryState>
    </Screen>
  );
}

function ReviewRow({ review, isSeller, onChange, onRemoved }: { review: Schema<'Review'>; isSeller: boolean; onChange: (r: Schema<'Review'>) => void; onRemoved: () => void }) {
  const { viewer } = useSession();
  const toast = useToast();
  const mine = Boolean(viewer && review.author.id === viewer.id);
  const [reply, setReply] = useState('');
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState(review.rating);
  const [body, setBody] = useState(review.body);
  const [reporting, setReporting] = useState(false);
  const send = useMutation(() => browserApi().call('replyListingReview', { path: { reviewId: review.id }, body: { body: reply.trim() } }));
  const update = useMutation(() => browserApi().call('updateListingReview', { path: { reviewId: review.id }, body: { rating, body: body.trim() } }));
  const remove = useMutation(async () => {
    await browserApi().call('deleteListingReview', { path: { reviewId: review.id } });
    return true;
  });
  return (
    <ListRow
      leading={<Avatar name={review.author.display_name} src={review.author.avatar?.url} size={40} />}
      title={<><span className={s.stars} aria-label={`${review.rating} of 5`}>{stars(review.rating)}</span> {review.author.display_name}</>}
      subtitle={
        <>
          {editing ? (
            <span className={s.form} style={{ display: 'grid', marginTop: 8 }}>
              <span className={s.slots} role="radiogroup" aria-label="Edit rating">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} type="button" role="radio" aria-checked={rating === n} className={s.slot} aria-pressed={rating === n} onClick={() => setRating(n)}>
                    {n}★
                  </button>
                ))}
              </span>
              <TextArea label="Edit review" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={2} />
              {update.error ? <span role="alert" className={s.error}>{errorMessage(update.error)}</span> : null}
              <span className={s.row}>
                <Button size="sm" variant="primary" loading={update.pending} onClick={async () => { const r = await update.run(); if (r) { onChange(r); setEditing(false); } }}>Save review</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
              </span>
            </span>
          ) : (
            <>
              {review.body} <span className={s.muted}>· {timeAgo(review.created_at)}{review.updated_at !== review.created_at ? ' · edited' : ''}</span>
            </>
          )}
          {review.seller_reply ? <><br />Seller: {review.seller_reply}</> : null}
          {isSeller && !review.seller_reply ? (
            <span className={s.row} style={{ marginTop: 8 }}>
              <Input label="Reply" hideLabel placeholder="Reply as the seller" value={reply} onChange={(e) => setReply(e.target.value)} maxLength={2000} />
              <Button size="sm" disabled={!reply.trim()} loading={send.pending} onClick={async () => { const r = await send.run(); if (r) onChange(r); }}>Reply</Button>
            </span>
          ) : null}
          {remove.error ? <span role="alert" className={s.error}>{errorMessage(remove.error)}</span> : null}
          {reporting && <ReportSheet open onClose={() => setReporting(false)} target={{ target_type: 'review', target_id: review.id }} subject={`${review.author.display_name}’s review`} />}
        </>
      }
      actions={
        mine && !editing ? (
          <>
            <Button size="sm" onClick={() => { setRating(review.rating); setBody(review.body); setEditing(true); }}>Edit review</Button>
            <Button
              size="sm"
              variant="ghost"
              loading={remove.pending}
              onClick={async () => {
                if (!window.confirm('Delete your review?')) return;
                if (await remove.run()) {
                  toast({ message: 'Review deleted', tone: 'success' });
                  onRemoved();
                }
              }}
            >
              Delete review
            </Button>
          </>
        ) : viewer && !mine ? (
          <Button size="sm" variant="ghost" icon="flag" aria-label={`Report review by ${review.author.display_name}`} onClick={() => setReporting(true)}>
            Report
          </Button>
        ) : undefined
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
  const [versionFor, setVersionFor] = useState<{ id: string; title: string } | null>(null);
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Sell on the marketplace" subtitle="List a template, component or design from one of your projects" backHref="/marketplace" actions={<Button variant="primary" icon="plus" onClick={() => setOpen(true)}>New listing</Button>} />
      <QueryState loading={mine.loading} error={mine.error} onRetry={mine.reload} empty={mine.items.length === 0} emptyState={{ icon: 'marketplace', title: 'No listings yet', description: 'Save a version of a project that uses your template, component or design, then list it.' }}>
        <List label="Your listings">
          {mine.items.map((l) => (
            <ListRow
              key={l.id}
              href={`/marketplace/${l.id}`}
              icon="marketplace"
              title={l.title}
              subtitle={`${l.kind} · ${money(l.price)} · ${l.acquisition_count} uses · ${l.rating.count} reviews`}
              actions={
                <>
                  <Button size="sm" aria-label={`New version of ${l.title}`} onClick={() => setVersionFor(l)}>
                    New version
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Withdraw ${l.title}`}
                    onClick={async () => {
                      if (!window.confirm(`Withdraw “${l.title}”? People who already got it keep access.`)) return;
                      try {
                        await browserApi().call('deleteListing', { path: { listingId: l.id } });
                        mine.setItems((xs) => xs.filter((x) => x.id !== l.id));
                        toast({ message: 'Listing withdrawn', tone: 'success' });
                      } catch (e) {
                        toast({ message: errorMessage(e), tone: 'danger' });
                      }
                    }}
                  >
                    Withdraw
                  </Button>
                </>
              }
            />
          ))}
        </List>
        <LoadMore hasMore={mine.hasMore} loading={mine.loadingMore} onClick={mine.loadMore} />
      </QueryState>
      {open && <NewListingSheet onClose={() => setOpen(false)} onCreated={() => { setOpen(false); mine.reload(); }} />}
      {versionFor && (
        <NewVersionSheet
          key={versionFor.id}
          listingId={versionFor.id}
          title={versionFor.title}
          onClose={() => setVersionFor(null)}
          onCreated={(v) => {
            setVersionFor(null);
            toast({ message: `Published v${v.version}`, tone: 'success' });
            mine.reload();
          }}
        />
      )}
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

/** Publish a new version of a listing (createListingVersion) from a saved project version; re-compiled in the sandbox. */
function NewVersionSheet({ listingId, title, onClose, onCreated }: { listingId: string; title: string; onClose: () => void; onCreated: (v: Schema<'ListingVersion'>) => void }) {
  const sites = useCursorList('listStudioSites');
  const [siteId, setSiteId] = useState('');
  const projectVersions = useCursorList('listVersions', { path: { siteId } }, { enabled: Boolean(siteId) });
  const published = useCursorList('listListingVersions', { path: { listingId } });
  const listing = useApiQuery('getListing', { path: { listingId } });
  const [versionId, setVersionId] = useState('');
  const [entry, setEntry] = useState('');
  const [version, setVersion] = useState('');
  // Defaults from the current version: same entry, next minor version number.
  const cur = listing.data?.current_version;
  useEffect(() => {
    if (!cur) return;
    setEntry((e) => e || cur.entry);
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(cur.version);
    setVersion((v) => v || (m ? `${m[1]}.${Number(m[2]) + 1}.0` : '1.0.0'));
  }, [cur?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [changelog, setChangelog] = useState('');
  const create = useMutation(() =>
    browserApi().call('createListingVersion', {
      path: { listingId },
      body: { source_version_id: versionId, version, entry: entry.trim(), ...(changelog.trim() ? { changelog: changelog.trim() } : {}) },
    }),
  );
  const valid = versionId && /^\d+\.\d+\.\d+$/.test(version) && /^[A-Z][A-Za-z0-9_]{0,63}$/.test(entry.trim());
  return (
    <Sheet
      open
      onClose={onClose}
      title={`New version of ${title}`}
      description="The project version is re-compiled in the WEBSTER sandbox; people who got the listing can update to it."
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="version-form" loading={create.pending} disabled={!valid}>
            Publish version
          </Button>
        </>
      }
    >
      <form
        id="version-form"
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          const v = await create.run();
          if (v) onCreated(v);
        }}
      >
        {create.error ? <p role="alert" className={s.error}>{isApiError(create.error) && create.error.status === 409 ? 'This version number already exists.' : gateError(create.error)}</p> : null}
        <label className={s.label}>
          Project
          <select className={s.select} value={siteId} onChange={(e) => { setSiteId(e.target.value); setVersionId(''); }}>
            <option value="">Choose a project…</option>
            {sites.items.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
          </select>
        </label>
        <label className={s.label}>
          Project version
          <select className={s.select} value={versionId} onChange={(e) => setVersionId(e.target.value)} disabled={!siteId}>
            <option value="">Choose a version…</option>
            {projectVersions.items.map((v) => <option key={v.id} value={v.id}>#{v.number} {v.message || ''} · {timeAgo(v.created_at)}</option>)}
          </select>
        </label>
        <div className={s.formRow}>
          <Input label="Version number" value={version} onChange={(e) => setVersion(e.target.value.trim())} maxLength={20} hint="major.minor.patch" />
          <Input label="Entry" value={entry} onChange={(e) => setEntry(e.target.value)} maxLength={64} />
        </div>
        <TextArea label="Changelog" value={changelog} onChange={(e) => setChangelog(e.target.value)} maxLength={2000} rows={2} />
        <div>
          <span className={s.label}>Published versions</span>
          <List label="Published versions">
            {published.items.map((v) => (
              <ListRow key={v.id} icon="marketplace" title={`v${v.version}`} subtitle={[v.changelog, longDate(v.created_at)].filter(Boolean).join(' · ')} />
            ))}
          </List>
        </div>
      </form>
    </Sheet>
  );
}
