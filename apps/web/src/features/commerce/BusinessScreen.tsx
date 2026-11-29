'use client';
/**
 * Business dashboard (A09): set up the business profile, manage products and services, publish the catalog into a
 * site made from an official template, and handle orders, bookings and inquiries.
 */
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { isApiError, type Schema } from '@webster/sdk';
import { TEMPLATES } from '@webster/templates';
import { Badge, Button, ButtonLink, Card, Input, List, ListRow, SegmentedControl, Sheet, Switch, Tabs, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { money, timeAgo } from '../common/format';
import { publishCatalog } from './catalog';
import s from './commerce.module.css';

type Business = Schema<'Business'>;
type Tab = 'overview' | 'products' | 'services' | 'orders' | 'bookings' | 'inquiries';

const CATEGORIES = ['shop', 'ceramics', 'cafe', 'restaurant', 'salon', 'studio', 'music', 'fashion', 'services', 'company'];
const ORDER_TONE: Record<string, 'success' | 'neutral' | 'warning' | 'danger' | 'info'> = {
  pending_payment: 'warning', paid: 'success', fulfilled: 'info', cancelled: 'neutral', refunded: 'neutral', failed: 'danger',
};
const BOOKING_TONE: Record<string, 'success' | 'neutral' | 'warning' | 'danger'> = {
  requested: 'warning', confirmed: 'success', declined: 'danger', cancelled: 'neutral', completed: 'neutral', no_show: 'danger',
};

export function BusinessScreen() {
  const biz = useApiQuery('getMyBusiness');
  const notSetUp = isApiError(biz.error) && biz.error.status === 404;
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <Screen>
      <PageHeader
        title="Business"
        subtitle={biz.data ? biz.data.name : 'Shop, services and bookings'}
        actions={biz.data ? <ButtonLink href={`/b/${biz.data.id}`} icon="external">Public page</ButtonLink> : undefined}
      />
      {notSetUp ? (
        <SetupForm onDone={() => biz.reload()} />
      ) : (
        <QueryState loading={biz.loading} error={biz.error} onRetry={biz.reload} feature="Business tools">
          {biz.data && (
            <Tabs
              label="Business sections"
              value={tab}
              onChange={setTab}
              items={[
                { key: 'overview', label: 'Overview' },
                { key: 'products', label: 'Products' },
                { key: 'services', label: 'Services' },
                { key: 'orders', label: 'Orders' },
                { key: 'bookings', label: 'Bookings' },
                { key: 'inquiries', label: 'Inquiries' },
              ]}
            >
              {tab === 'overview' && <Overview business={biz.data} onChange={(b) => biz.setData(b)} />}
              {tab === 'products' && <ProductsPanel business={biz.data} />}
              {tab === 'services' && <ServicesPanel business={biz.data} />}
              {tab === 'orders' && <OrdersPanel />}
              {tab === 'bookings' && <BookingsPanel />}
              {tab === 'inquiries' && <InquiriesPanel />}
            </Tabs>
          )}
        </QueryState>
      )}
    </Screen>
  );
}

function SetupForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('shop');
  const [description, setDescription] = useState('');
  const [orders, setOrders] = useState(true);
  const [bookings, setBookings] = useState(false);
  const save = useMutation((body: Schema<'BusinessUpsert'>) => browserApi().call('upsertMyBusiness', { body }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    const b = await save.run({ name: name.trim(), category, description, accepts_orders: orders, accepts_bookings: bookings });
    if (b) onDone();
  }
  return (
    <Card>
      <form className={s.form} onSubmit={submit} aria-label="Set up your business">
        <h2 className={s.h2}>Set up your business</h2>
        <p className={s.muted}>Sell products and take bookings right from your sites. Everything is checked out through WEBSTER.</p>
        {save.error ? <p role="alert" className={s.error}>{errorMessage(save.error)}</p> : null}
        <Input label="Business name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        <label className={s.label}>
          Category
          <select className={s.select} value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <TextArea label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={3} />
        <Switch label="Take orders" description="Buyers can add products to a cart and check out." checked={orders} onChange={setOrders} />
        <Switch label="Take bookings" description="Buyers can request a time for your services." checked={bookings} onChange={setBookings} />
        <div className={s.row}>
          <Button variant="primary" type="submit" loading={save.pending} disabled={!name.trim()}>Create business</Button>
        </div>
      </form>
    </Card>
  );
}

function Overview({ business, onChange }: { business: Business; onChange: (b: Business) => void }) {
  const toast = useToast();
  const save = useMutation((body: Schema<'BusinessUpsert'>) => browserApi().call('upsertMyBusiness', { body }));
  const site = useApiQuery('getStudioSite', { path: { siteId: business.site_id ?? '' } }, { enabled: Boolean(business.site_id) });
  const [publishing, setPublishing] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);
  const [pubError, setPubError] = useState<unknown>(undefined);
  const base = { name: business.name, category: business.category };

  async function toggle(field: 'accepts_orders' | 'accepts_bookings', value: boolean) {
    const b = await save.run({ ...base, [field]: value });
    if (b) onChange(b);
  }

  async function publish(siteId: string) {
    setPublishing(true);
    setPubError(undefined);
    try {
      const r = await publishCatalog(siteId, business.id);
      toast({ message: r.slots.length ? 'Catalog published to your site' : 'Site published', tone: 'success' });
      site.reload();
    } catch (e) {
      setPubError(e);
    } finally {
      setPublishing(false);
    }
  }

  async function createFromTemplate(templateId: string) {
    setCreating(templateId);
    setPubError(undefined);
    try {
      const created = await browserApi().call('createSite', {
        body: { kind: 'business', title: business.name, starter: templateId as Schema<'SiteCreate'>['starter'], visibility: 'public' },
      });
      const b = await browserApi().call('upsertMyBusiness', { body: { ...base, site_id: created.id } });
      onChange(b);
      await publishCatalog(created.id, business.id);
      site.reload();
      toast({ message: `“${created.title}” is live`, tone: 'success' });
    } catch (e) {
      setPubError(e);
    } finally {
      setCreating(null);
    }
  }

  const businessTemplates = TEMPLATES.filter((t) => t.kind === 'business' || t.catalog.length > 0);
  return (
    <div className={s.stackLg}>
      <Card>
        <div className={s.stack}>
          <div className={s.between}>
            <h2 className={s.h2}>{business.name}</h2>
            <Badge tone={business.status === 'active' ? 'success' : 'neutral'}>{business.status}</Badge>
          </div>
          <p className={s.muted}>{business.category}{business.description ? ` · ${business.description}` : ''}</p>
          <Switch label="Take orders" checked={business.accepts_orders} onChange={(v) => toggle('accepts_orders', v)} disabled={save.pending} />
          <Switch label="Take bookings" checked={business.accepts_bookings} onChange={(v) => toggle('accepts_bookings', v)} disabled={save.pending} />
        </div>
      </Card>
      <Card>
        <div className={s.stack}>
          <h2 className={s.h2}>Your site</h2>
          {pubError ? <p role="alert" className={s.error}>{publishErrorText(pubError)}</p> : null}
          {business.site_id ? (
            <>
              <p className={s.muted}>
                {site.data ? <>“{site.data.title}” · {site.data.state}</> : 'Linked site'} — publish to put your current products and services
                (with their ids) into the site’s catalog.
              </p>
              <div className={s.row}>
                <Button variant="primary" icon="send" loading={publishing} onClick={() => publish(business.site_id!)}>Publish catalog to site</Button>
                <ButtonLink href={`/s/${business.site_id}`} icon="external">View site</ButtonLink>
                <ButtonLink href={`/studio/${business.site_id}`} icon="studio">Edit in Studio</ButtonLink>
              </div>
            </>
          ) : (
            <>
              <p className={s.muted}>Start a site from an official template. Your products and services are written into it automatically.</p>
              <div className={s.grid}>
                {businessTemplates.map((t) => (
                  <Card key={t.id}>
                    <div className={s.tile}>
                      <h3 className={s.h3}>{t.title}</h3>
                      <p className={`${s.muted} ${s.small}`}>{t.description}</p>
                      <Button variant="secondary" loading={creating === t.id} disabled={creating !== null} onClick={() => createFromTemplate(t.id)}>
                        Use {t.title}
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            </>
          )}
        </div>
      </Card>
    </div>
  );
}

function publishErrorText(e: unknown): string {
  if (isApiError(e) && e.code === 'compile_failed') {
    const d = (e.details as { diagnostics?: Array<{ code: string; message: string }> } | undefined)?.diagnostics ?? [];
    return `The site does not compile: ${d.slice(0, 2).map((x) => `${x.code} ${x.message}`).join('; ')}`;
  }
  return errorMessage(e);
}

// ---------------------------------------------------------------------------------------------------------------

function ProductsPanel({ business }: { business: Business }) {
  const [status, setStatus] = useState<'active' | 'draft' | 'archived'>('active');
  const list = useCursorList('listProducts', { path: { businessId: business.id }, query: { status } });
  const [editing, setEditing] = useState<Schema<'Product'> | 'new' | null>(null);
  return (
    <div className={s.stack}>
      <div className={s.between}>
        <p className={s.muted}>Publish the catalog to your site after changes.</p>
        <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Add product</Button>
      </div>
      <SegmentedControl label="Product status" value={status} onChange={setStatus} options={[{ value: 'active', label: 'Active' }, { value: 'draft', label: 'Drafts' }, { value: 'archived', label: 'Archived' }]} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyState={{ icon: 'business', title: 'No products', description: 'Add your first product, then publish the catalog to your site.' }}>
        <List label="Products">
          {list.items.map((p) => (
            <ListRow
              key={p.id}
              onClick={() => setEditing(p)}
              icon="business"
              title={p.title}
              subtitle={`${money(p.price)} · ${p.stock === null ? 'unlimited stock' : `${p.stock} in stock`}`}
              trailing={!p.in_stock && p.status === 'active' ? <Badge tone="warning">Sold out</Badge> : undefined}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
      {editing && (
        <ProductSheet
          product={editing === 'new' ? null : editing}
          currency={business.currency}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      )}
    </div>
  );
}

function ProductSheet({ product, currency, onClose, onSaved }: { product: Schema<'Product'> | null; currency: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(product?.title ?? '');
  const [price, setPrice] = useState(product ? String(product.price.amount) : '');
  const [stock, setStock] = useState(product?.stock === null || product?.stock === undefined ? '' : String(product.stock));
  const [description, setDescription] = useState(product?.description ?? '');
  const [status, setStatus] = useState<'active' | 'draft' | 'archived'>(product?.status ?? 'active');
  const save = useMutation(async () => {
    const body = { title: title.trim(), price_amount: Number(price), stock: stock === '' ? null : Number(stock), description, status };
    if (product) return browserApi().call('updateProduct', { path: { productId: product.id }, body });
    return browserApi().call('createProduct', { body });
  });
  const remove = useMutation(async (id: string) => {
    await browserApi().call('deleteProduct', { path: { productId: id } });
    return true;
  });
  const valid = title.trim() !== '' && /^\d+$/.test(price) && (stock === '' || /^\d+$/.test(stock));
  return (
    <Sheet
      open
      onClose={onClose}
      title={product ? 'Edit product' : 'New product'}
      actions={
        <>
          {product && product.status !== 'archived' && (
            // deleteProduct is "Archive a product" (OpenAPI): others get 404, the owner keeps it under Archived.
            <Button
              variant="danger"
              loading={remove.pending}
              onClick={async () => {
                const msg = `Archive “${product.title}”? It leaves your shop and nobody else can open it. It stays under Archived, where you can make it active again; past orders keep their copy.`;
                if (!window.confirm(msg)) return;
                if (await remove.run(product.id)) onSaved();
              }}
            >
              Archive
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="product-form" loading={save.pending} disabled={!valid}>Save</Button>
        </>
      }
    >
      <form
        id="product-form"
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          if (await save.run()) onSaved();
        }}
      >
        {save.error ? <p role="alert" className={s.error}>{errorMessage(save.error)}</p> : null}
        {remove.error ? <p role="alert" className={s.error}>{errorMessage(remove.error)}</p> : null}
        <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
        <div className={s.formRow}>
          <Input label={`Price (${currency})`} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))} required />
          <Input label="Stock" hint="Empty = unlimited" inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value.replace(/[^\d]/g, ''))} />
        </div>
        <TextArea label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={5000} rows={3} />
        <SegmentedControl label="Status" value={status} onChange={setStatus} options={[{ value: 'active', label: 'Active' }, { value: 'draft', label: 'Draft' }, { value: 'archived', label: 'Archived' }]} />
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

type Service = Schema<'Service'>;

/** Weekly availability rules ({mon:[{start,end}],…}) → the editor's open days and one time window. */
function readAvailability(v: Service | null): { days: string[]; start: string; end: string } {
  const a = (v?.availability ?? {}) as Record<string, unknown>;
  const days = DAYS.filter((d) => Array.isArray(a[d]) && (a[d] as unknown[]).length > 0);
  const first = days.length ? (a[days[0]!] as Array<{ start: string; end: string }>)[0] : undefined;
  return { days: v ? days : ['mon', 'tue', 'wed', 'thu', 'fri'], start: first?.start ?? '10:00', end: first?.end ?? '18:00' };
}

function ServicesPanel({ business }: { business: Business }) {
  const list = useCursorList('listServices', { path: { businessId: business.id } });
  const [editing, setEditing] = useState<Service | 'new' | null>(null);
  const archive = useMutation((id: string) => browserApi().call('deleteService', { path: { serviceId: id } }));
  return (
    <div className={s.stack}>
      <div className={s.between}>
        <p className={s.muted}>Bookable services with weekly availability.</p>
        <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Add service</Button>
      </div>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyState={{ icon: 'story', title: 'No services', description: 'Add a service to take booking requests.' }}>
        <List label="Services">
          {list.items.map((v) => (
            <ListRow
              key={v.id}
              icon="story"
              title={v.title}
              subtitle={`${v.duration_minutes} min · ${v.price ? money(v.price) : 'price on request'} · ${v.capacity} per slot`}
              trailing={
                <span className={s.row}>
                  <Button size="sm" aria-label={`Edit ${v.title}`} onClick={() => setEditing(v)}>Edit</Button>
                  <Button size="sm" variant="ghost" onClick={async () => { await archive.run(v.id); list.reload(); }}>Archive</Button>
                </span>
              }
            />
          ))}
        </List>
      </QueryState>
      {editing && (
        <ServiceSheet
          service={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      )}
    </div>
  );
}

/** New service (createService) or edit (updateService): title, description, duration, price, capacity, availability. */
function ServiceSheet({ service, onClose, onSaved }: { service: Service | null; onClose: () => void; onSaved: () => void }) {
  const init = readAvailability(service);
  const [title, setTitle] = useState(service?.title ?? '');
  const [description, setDescription] = useState(service?.description ?? '');
  const [minutes, setMinutes] = useState(String(service?.duration_minutes ?? 60));
  const [price, setPrice] = useState(service?.price ? String(service.price.amount) : '');
  const [capacity, setCapacity] = useState(String(service?.capacity ?? 1));
  const [days, setDays] = useState<string[]>(init.days);
  const [start, setStart] = useState(init.start);
  const [end, setEnd] = useState(init.end);
  const save = useMutation(() => {
    const body = {
      title: title.trim(),
      description,
      duration_minutes: Number(minutes),
      price_amount: price === '' ? null : Number(price),
      capacity: Number(capacity),
      availability: Object.fromEntries(days.map((d) => [d, [{ start, end }]])),
    };
    return service ? browserApi().call('updateService', { path: { serviceId: service.id }, body }) : browserApi().call('createService', { body });
  });
  const valid = title.trim() !== '' && days.length > 0 && start < end && /^\d+$/.test(minutes) && Number(minutes) >= 5 && /^\d+$/.test(capacity) && Number(capacity) >= 1;
  return (
    <Sheet
      open
      onClose={onClose}
      title={service ? 'Edit service' : 'New service'}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="service-form" loading={save.pending} disabled={!valid}>Save</Button>
        </>
      }
    >
      <form
        id="service-form"
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          if (await save.run()) onSaved();
        }}
      >
        {save.error ? <p role="alert" className={s.error}>{errorMessage(save.error)}</p> : null}
        <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
        <TextArea label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={5000} rows={2} />
        <div className={s.formRow}>
          <Input label="Duration (min)" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/[^\d]/g, ''))} />
          <Input label="Price" hint="Empty = on request" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d]/g, ''))} />
          <Input label="Per slot" inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value.replace(/[^\d]/g, ''))} />
        </div>
        <fieldset className={s.stack} style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className={s.label}>Open days</legend>
          <div className={s.slots}>
            {DAYS.map((d) => (
              <button key={d} type="button" className={s.slot} aria-pressed={days.includes(d)} onClick={() => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]))}>
                {d}
              </button>
            ))}
          </div>
        </fieldset>
        <div className={s.formRow}>
          <Input label="From" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          <Input label="To" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------

function OrdersPanel() {
  const [status, setStatus] = useState<'all' | 'paid' | 'fulfilled' | 'pending_payment'>('all');
  const list = useCursorList('listBusinessOrders', status === 'all' ? undefined : { query: { status } });
  return (
    <div className={s.stack}>
      <SegmentedControl label="Order status" value={status} onChange={setStatus} options={[{ value: 'all', label: 'All' }, { value: 'paid', label: 'To ship' }, { value: 'fulfilled', label: 'Fulfilled' }, { value: 'pending_payment', label: 'Unpaid' }]} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyState={{ icon: 'business', title: 'No orders yet', description: 'Orders placed from your sites appear here.' }}>
        <List label="Orders">
          {list.items.map((o) => (
            <ListRow
              key={o.id}
              href={`/orders/${o.id}`}
              icon="business"
              title={o.buyer?.display_name ?? 'Buyer'}
              subtitle={`${money(o.total)} · ${o.items.map((i) => `${i.title} ×${i.quantity}`).join(', ')} · ${timeAgo(o.placed_at)}`}
              trailing={<Badge tone={ORDER_TONE[o.status] ?? 'neutral'}>{o.status.replace('_', ' ')}</Badge>}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </div>
  );
}

function BookingsPanel() {
  const list = useCursorList('listBusinessBookings');
  const toast = useToast();
  const update = useMutation((id: string, status: 'confirmed' | 'declined' | 'completed') => browserApi().call('updateBooking', { path: { bookingId: id }, body: { status } }));
  async function act(id: string, status: 'confirmed' | 'declined' | 'completed') {
    const b = await update.run(id, status);
    if (b) {
      list.setItems((items) => items.map((x) => (x.id === id ? b : x)));
      toast({ message: `Booking ${status}`, tone: 'success' });
    } else if (update.error) toast({ message: errorMessage(update.error), tone: 'danger' });
  }
  return (
    <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyState={{ icon: 'story', title: 'No booking requests', description: 'Requests from your sites appear here.' }}>
      <List label="Booking requests">
        {list.items.map((b) => (
          <ListRow
            key={b.id}
            icon="story"
            title={`${b.service.title} · ${b.user.display_name}`}
            subtitle={`${b.slot_start ? new Date(b.slot_start).toLocaleString() : 'Asks you to propose a time'}${b.note ? ` · “${b.note}”` : ''}`}
            trailing={
              b.status === 'requested' ? (
                <span className={s.row}>
                  <Button size="sm" variant="primary" onClick={() => act(b.id, 'confirmed')}>Accept</Button>
                  <Button size="sm" variant="ghost" onClick={() => act(b.id, 'declined')}>Decline</Button>
                </span>
              ) : (
                <Badge tone={BOOKING_TONE[b.status] ?? 'neutral'}>{b.status}</Badge>
              )
            }
          />
        ))}
      </List>
      <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
    </QueryState>
  );
}

function InquiriesPanel() {
  const list = useCursorList('listBusinessInquiries');
  const update = useMutation((id: string, status: 'answered' | 'closed') => browserApi().call('updateInquiry', { path: { inquiryId: id }, body: { status } }));
  return (
    <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyState={{ icon: 'message', title: 'No inquiries' }}>
      <div className={s.stack}>
        {list.items.map((q) => (
          <Card key={q.id}>
            <div className={s.stack}>
              <div className={s.between}>
                <h3 className={s.h3}>{q.subject}</h3>
                <Badge tone={q.status === 'open' ? 'warning' : 'neutral'}>{q.status}</Badge>
              </div>
              <p className={s.muted}>{q.user ? <Link href={`/u/${q.user.id}`}>{q.user.display_name}</Link> : 'Deleted user'} · {timeAgo(q.created_at)}</p>
              <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{q.body}</p>
              {q.contact?.email ? <p className={s.muted}>Reply to {q.contact.email}</p> : null}
              {q.status === 'open' && (
                <div className={s.row}>
                  <Button size="sm" onClick={async () => { const r = await update.run(q.id, 'answered'); if (r) list.setItems((xs) => xs.map((x) => (x.id === q.id ? r : x))); }}>Mark answered</Button>
                  <Button size="sm" variant="ghost" onClick={async () => { const r = await update.run(q.id, 'closed'); if (r) list.setItems((xs) => xs.map((x) => (x.id === q.id ? r : x))); }}>Close</Button>
                </div>
              )}
            </div>
          </Card>
        ))}
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </div>
    </QueryState>
  );
}

