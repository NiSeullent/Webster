'use client';
/**
 * Buyer-side commerce screens (A09): a business's public page (products → cart, services → booking, inquiry), the
 * cart and checkout (the host-owned checkout of webster.checkout), orders and bookings. Every action calls the same
 * endpoints as the site platform actions (runtime.md §7.6), with via_site_id = the business's site.
 */
import { useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isApiError, type Schema } from '@webster/sdk';
import { Avatar, Badge, Button, ButtonLink, Card, Input, List, ListRow, SegmentedControl, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { money, timeAgo } from '../common/format';
import { ReportSheet } from '../moderation/ReportSheet';
import s from './commerce.module.css';

function commerceError(e: unknown): string {
  if (isApiError(e)) {
    if (e.code === 'out_of_stock') return 'Not enough stock for this item.';
    if (e.code === 'payment_failed') return 'The payment was declined. Nothing was charged.';
    if (e.code === 'slot_unavailable') return 'That time is no longer available.';
  }
  return errorMessage(e);
}

// ---------------------------------------------------------------------------------------------------------------
// Public business page
// ---------------------------------------------------------------------------------------------------------------

export function BusinessPublicScreen({ businessId }: { businessId: string }) {
  const biz = useApiQuery('getBusiness', { path: { businessId } });
  const products = useCursorList('listProducts', { path: { businessId } });
  const services = useCursorList('listServices', { path: { businessId } });
  const toast = useToast();
  const router = useRouter();
  const [booking, setBooking] = useState<Schema<'Service'> | null>(null);
  const [asking, setAsking] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [report, setReport] = useState<{ target_type: 'business' | 'product' | 'service'; target_id: string; subject: string } | null>(null);
  const { viewer } = useSession();
  const canReport = Boolean(viewer && biz.data && biz.data.owner.id !== viewer.id);
  const viaSite = biz.data?.site_id ?? undefined;

  async function addToCart(p: Schema<'Product'>) {
    setAdding(p.id);
    try {
      const r = await browserApi().call('addCartItem', { body: { product_id: p.id, quantity: 1, ...(viaSite ? { via_site_id: viaSite } : {}) } });
      toast({ message: `Added “${p.title}” · ${r.item_count} in cart`, tone: 'success' });
    } catch (e) {
      if (isApiError(e) && e.status === 401) router.push(`/login?next=/b/${businessId}`);
      else toast({ message: commerceError(e), tone: 'danger' });
    } finally {
      setAdding(null);
    }
  }

  return (
    <Screen>
      <QueryState loading={biz.loading} error={biz.error} onRetry={biz.reload} feature="Businesses">
        {biz.data && (
          <>
            <PageHeader
              title={biz.data.name}
              subtitle={biz.data.category}
              actions={<ButtonLink href="/cart" icon="business">Cart</ButtonLink>}
            />
            <Card>
              <div className={s.stack}>
                <div className={s.row}>
                  <Avatar name={biz.data.owner.display_name} src={biz.data.owner.avatar?.url} size={40} />
                  <span>
                    <Link href={`/u/${biz.data.owner.id}`}>{biz.data.owner.display_name}</Link>
                    <span className={s.muted}> @{biz.data.owner.handle}</span>
                  </span>
                </div>
                {biz.data.description ? <p style={{ margin: 0 }}>{biz.data.description}</p> : null}
                <div className={s.row}>
                  {biz.data.site_id ? <ButtonLink href={`/s/${biz.data.site_id}`} icon="external" variant="primary">Visit site</ButtonLink> : null}
                  <Button icon="message" onClick={() => setAsking(true)}>Ask a question</Button>
                  {canReport && (
                    <Button icon="flag" variant="ghost" onClick={() => setReport({ target_type: 'business', target_id: biz.data!.id, subject: biz.data!.name })}>
                      Report shop
                    </Button>
                  )}
                </div>
              </div>
            </Card>
            {biz.data.accepts_orders || products.items.length > 0 ? (
              <section aria-label="Products" className={s.stack}>
                <h2 className={s.h2}>Products</h2>
                <QueryState loading={products.loading} error={products.error} empty={products.items.length === 0} emptyState={{ icon: 'business', title: 'No products yet' }}>
                  <div className={s.grid}>
                    {products.items.map((p) => (
                      <Card key={p.id}>
                        <div className={s.tile}>
                          <div className={s.swatch}>{p.images[0] ? <img src={p.images[0].url} alt={p.images[0].alt ?? p.title} /> : <span aria-hidden>{p.title.slice(0, 1)}</span>}</div>
                          <h3 className={s.h3}>{p.title}</h3>
                          {p.description ? <p className={`${s.muted} ${s.small}`}>{p.description}</p> : null}
                          <div className={s.between}>
                            <span className={s.price}>{money(p.price)}</span>
                            {!p.in_stock ? <Badge tone="warning">Sold out</Badge> : null}
                          </div>
                          <Button variant="primary" block disabled={!p.in_stock || !biz.data!.accepts_orders} loading={adding === p.id} onClick={() => addToCart(p)} aria-label={`Add ${p.title} to cart`}>
                            Add to cart
                          </Button>
                          {canReport && (
                            <Button size="sm" variant="ghost" icon="flag" aria-label={`Report ${p.title}`} onClick={() => setReport({ target_type: 'product', target_id: p.id, subject: `“${p.title}”` })}>
                              Report
                            </Button>
                          )}
                        </div>
                      </Card>
                    ))}
                  </div>
                  <LoadMore hasMore={products.hasMore} loading={products.loadingMore} onClick={products.loadMore} />
                </QueryState>
              </section>
            ) : null}
            {services.items.length > 0 ? (
              <section aria-label="Services" className={s.stack}>
                <h2 className={s.h2}>Services</h2>
                <List label="Services">
                  {services.items.map((v) => (
                    <ListRow
                      key={v.id}
                      icon="story"
                      title={v.title}
                      subtitle={`${v.duration_minutes} min · ${v.price ? money(v.price) : 'price on request'}`}
                      trailing={<Button size="sm" variant="primary" disabled={!biz.data!.accepts_bookings} onClick={() => setBooking(v)}>Book</Button>}
                      actions={
                        canReport ? (
                          <Button size="sm" variant="ghost" icon="flag" aria-label={`Report ${v.title}`} onClick={() => setReport({ target_type: 'service', target_id: v.id, subject: `“${v.title}”` })}>
                            Report
                          </Button>
                        ) : undefined
                      }
                    />
                  ))}
                </List>
              </section>
            ) : null}
            {booking && <BookingSheet service={booking} viaSite={viaSite} onClose={() => setBooking(null)} />}
            {asking && <InquirySheet business={biz.data} onClose={() => setAsking(false)} />}
            {report && <ReportSheet open onClose={() => setReport(null)} target={{ target_type: report.target_type, target_id: report.target_id }} subject={report.subject} />}
          </>
        )}
      </QueryState>
    </Screen>
  );
}

export function BookingSheet({ service, viaSite, onClose }: { service: Schema<'Service'>; viaSite?: string; onClose: () => void }) {
  const toast = useToast();
  const range = useMemo(() => {
    const from = new Date(Date.now() + 60 * 60 * 1000);
    return { from: from.toISOString().replace(/\.\d{3}Z$/, 'Z'), to: new Date(from.getTime() + 14 * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z') };
  }, []);
  const av = useApiQuery('getServiceAvailability', { path: { serviceId: service.id }, query: range });
  const [slot, setSlot] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const book = useMutation(() =>
    browserApi().call('requestBooking', { path: { serviceId: service.id }, body: { ...(slot ? { slot } : {}), ...(note ? { note } : {}), ...(viaSite ? { via_site_id: viaSite } : {}) } }),
  );
  const open = (av.data?.items ?? []).filter((x) => x.remaining > 0).slice(0, 24);
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Book · ${service.title}`}
      description="Pick a time, or send the request and the business proposes one."
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={book.pending}
            onClick={async () => {
              const r = await book.run();
              if (r) {
                toast({ message: 'Booking requested. You will be notified when it is confirmed.', tone: 'success' });
                onClose();
              }
            }}
          >
            Request booking
          </Button>
        </>
      }
    >
      <div className={s.form}>
        {book.error ? <p role="alert" className={s.error}>{commerceError(book.error)}</p> : null}
        <QueryState loading={av.loading} error={av.error} empty={open.length === 0} emptyState={{ icon: 'story', title: 'No open times in the next two weeks', description: 'Send the request without a time.' }}>
          <div className={s.slots} role="group" aria-label="Available times">
            {open.map((x) => (
              <button key={x.start} type="button" className={s.slot} aria-pressed={slot === x.start} onClick={() => setSlot(slot === x.start ? null : x.start)}>
                {new Date(x.start).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </button>
            ))}
          </div>
        </QueryState>
        <TextArea label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
      </div>
    </Sheet>
  );
}

function InquirySheet({ business, onClose }: { business: Schema<'Business'>; onClose: () => void }) {
  const toast = useToast();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const send = useMutation(() =>
    browserApi().call('createInquiry', { path: { businessId: business.id }, body: { subject: subject.trim(), body: body.trim(), ...(business.site_id ? { via_site_id: business.site_id } : {}) } }),
  );
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await send.run()) {
      toast({ message: 'Sent to the business', tone: 'success' });
      onClose();
    }
  }
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Ask ${business.name}`}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="inquiry-form" loading={send.pending} disabled={!subject.trim() || !body.trim()}>Send</Button>
        </>
      }
    >
      <form id="inquiry-form" className={s.form} onSubmit={submit}>
        {send.error ? <p role="alert" className={s.error}>{errorMessage(send.error)}</p> : null}
        <Input label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={120} required />
        <TextArea label="Message" value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} rows={4} required />
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Cart and checkout
// ---------------------------------------------------------------------------------------------------------------

export function CartScreen() {
  const carts = useCursorList('listMyCarts');
  return (
    <Screen>
      <PageHeader title="Cart" subtitle="One cart per shop · checkout is handled by WEBSTER" actions={<ButtonLink href="/orders" icon="business">Orders</ButtonLink>} />
      <QueryState
        loading={carts.loading}
        error={carts.error}
        onRetry={carts.reload}
        feature="Carts"
        empty={carts.items.length === 0}
        emptyState={{ icon: 'business', title: 'Your cart is empty', description: 'Add products from a shop’s site or business page.' }}
      >
        <div className={s.stackLg}>
          {carts.items.map((c) => (
            <CartCard key={c.id} cart={c} onChange={(next) => carts.setItems((xs) => (next ? xs.map((x) => (x.id === c.id ? next : x)) : xs.filter((x) => x.id !== c.id)))} />
          ))}
        </div>
      </QueryState>
    </Screen>
  );
}

function CartCard({ cart, onChange }: { cart: Schema<'Cart'>; onChange: (c: Schema<'Cart'> | null) => void }) {
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [key] = useState(() => `chk-${crypto.randomUUID()}`);
  const checkout = useMutation(() =>
    browserApi().call('checkout', {
      idempotencyKey: key,
      body: { cart_id: cart.id, ...(cart.business.site_id ? { via_site_id: cart.business.site_id } : {}), ...(name.trim() ? { shipping: { name: name.trim() } } : {}), ...(note.trim() ? { buyer_note: note.trim() } : {}) },
    }),
  );

  async function setQty(itemId: string, quantity: number) {
    setBusy(itemId);
    try {
      const next = quantity <= 0
        ? await browserApi().call('removeCartItem', { path: { cartId: cart.id, itemId } })
        : await browserApi().call('updateCartItem', { path: { cartId: cart.id, itemId }, body: { quantity } });
      onChange(next.items.length ? next : null);
    } catch (e) {
      toast({ message: commerceError(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function placeOrder() {
    const r = await checkout.run();
    if (r) {
      setConfirm(false);
      toast({ message: r.status === 'completed' ? 'Order placed and paid' : 'Order placed · complete the payment', tone: 'success' });
      if (r.payment.next_action?.type === 'redirect' && r.payment.next_action.url) window.location.assign(r.payment.next_action.url);
      else if (r.status === 'pending') router.push(`/payments/${r.payment.id}`); // the provider settles it later
      else router.push(`/orders/${r.order.id}`);
    } else {
      // Stock or prices may have changed since the list was loaded: show the cart as the server has it now.
      try {
        const fresh = await browserApi().call('getCart', { path: { cartId: cart.id } });
        onChange(fresh.items.length ? fresh : null);
      } catch {
        // the error of the checkout is already shown in the sheet
      }
    }
  }

  return (
    <Card>
      <div className={s.stack}>
        <div className={s.between}>
          <h2 className={s.h2}>{cart.business.name}</h2>
          <Link href={`/b/${cart.business.id}`} className={s.small}>Shop page</Link>
        </div>
        <ul className={s.stack} style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={`Items from ${cart.business.name}`}>
          {cart.items.map((it) => (
            <li key={it.id} className={s.between}>
              <span style={{ minWidth: 0 }}>
                <Link href={`/products/${it.product.id}`} className={s.h3}>{it.product.title}</Link>
                {it.variant_name ? <span className={s.muted}> · {it.variant_name}</span> : null}
                <br />
                <span className={`${s.muted} ${s.small}`}>{money(it.unit_price)} each{!it.available ? ' · not available' : ''}</span>
              </span>
              <span className={s.row}>
                <span className={s.qty}>
                  <Button size="sm" variant="ghost" aria-label={`Fewer ${it.product.title}`} disabled={busy !== null} onClick={() => setQty(it.id, it.quantity - 1)}>−</Button>
                  <output aria-label={`Quantity of ${it.product.title}`}>{it.quantity}</output>
                  <Button size="sm" variant="ghost" aria-label={`More ${it.product.title}`} disabled={busy !== null || it.quantity >= 99} onClick={() => setQty(it.id, it.quantity + 1)}>+</Button>
                </span>
                <span className={s.price}>{money(it.line_total)}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className={s.total}>
          <span>Total · {cart.item_count} items</span>
          <span>{money(cart.subtotal)}</span>
        </div>
        <Button variant="primary" block onClick={() => setConfirm(true)} disabled={cart.items.some((i) => !i.available)}>Check out</Button>
      </div>
      <Sheet
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Check out"
        description={`Pay ${money(cart.subtotal)} to ${cart.business.name}. Payment details are never collected by sites.`}
        actions={
          <>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="primary" loading={checkout.pending} onClick={placeOrder}>Place order · {money(cart.subtotal)}</Button>
          </>
        }
      >
        <div className={s.form}>
          {checkout.error ? <p role="alert" className={s.error}>{commerceError(checkout.error)}</p> : null}
          <Input label="Recipient name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          <TextArea label="Note to the seller (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
        </div>
      </Sheet>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Orders and bookings
// ---------------------------------------------------------------------------------------------------------------

const ORDER_TONE: Record<string, 'success' | 'neutral' | 'warning' | 'danger' | 'info'> = {
  pending_payment: 'warning', paid: 'success', fulfilled: 'info', cancelled: 'neutral', refunded: 'neutral', failed: 'danger',
};

export function OrdersScreen() {
  const [tab, setTab] = useState<'orders' | 'bookings'>('orders');
  const orders = useCursorList('listMyOrders', undefined, { enabled: tab === 'orders' });
  const bookings = useCursorList('listMyBookings', undefined, { enabled: tab === 'bookings' });
  const cancel = useMutation((id: string) => browserApi().call('cancelBooking', { path: { bookingId: id } }));
  return (
    <Screen>
      <PageHeader title="Orders" subtitle="Your purchases and booking requests" actions={<ButtonLink href="/cart" icon="business">Cart</ButtonLink>} />
      <SegmentedControl label="Show" value={tab} onChange={setTab} options={[{ value: 'orders', label: 'Orders' }, { value: 'bookings', label: 'Bookings' }]} />
      {tab === 'orders' ? (
        <QueryState loading={orders.loading} error={orders.error} onRetry={orders.reload} empty={orders.items.length === 0} emptyState={{ icon: 'business', title: 'No orders yet' }}>
          <List label="Your orders">
            {orders.items.map((o) => (
              <ListRow
                key={o.id}
                href={`/orders/${o.id}`}
                icon="business"
                title={`${o.business?.name ?? 'Shop'} · ${money(o.total)}`}
                subtitle={`${o.items.map((i) => `${i.title} ×${i.quantity}`).join(', ')} · ${timeAgo(o.placed_at)}`}
                trailing={<Badge tone={ORDER_TONE[o.status] ?? 'neutral'}>{o.status.replace('_', ' ')}</Badge>}
              />
            ))}
          </List>
          <LoadMore hasMore={orders.hasMore} loading={orders.loadingMore} onClick={orders.loadMore} />
        </QueryState>
      ) : (
        <QueryState loading={bookings.loading} error={bookings.error} onRetry={bookings.reload} empty={bookings.items.length === 0} emptyState={{ icon: 'story', title: 'No booking requests' }}>
          <List label="Your bookings">
            {bookings.items.map((b) => (
              <ListRow
                key={b.id}
                href={`/services/${b.service.id}`}
                icon="story"
                title={b.service.title}
                subtitle={`${b.slot_start ? new Date(b.slot_start).toLocaleString() : 'Time to be proposed'}${b.owner_note ? ` · “${b.owner_note}”` : ''}`}
                trailing={<Badge tone={b.status === 'confirmed' ? 'success' : b.status === 'requested' ? 'warning' : 'neutral'}>{b.status}</Badge>}
                actions={
                  b.status === 'requested' || b.status === 'confirmed' ? (
                    <Button size="sm" variant="ghost" aria-label={`Cancel booking of ${b.service.title}`} onClick={async () => { const r = await cancel.run(b.id); if (r) bookings.setItems((xs) => xs.map((x) => (x.id === b.id ? r : x))); }}>Cancel</Button>
                  ) : undefined
                }
              />
            ))}
          </List>
        </QueryState>
      )}
    </Screen>
  );
}

export function OrderScreen({ orderId }: { orderId: string }) {
  const order = useApiQuery('getOrder', { path: { orderId } });
  const me = useApiQuery('getMe');
  const toast = useToast();
  const update = useMutation((status: 'fulfilled' | 'cancelled' | 'refunded') => browserApi().call('updateOrderStatus', { path: { orderId }, body: { status } }));
  const cancel = useMutation(() => browserApi().call('cancelOrder', { path: { orderId } }));
  const o = order.data;
  const isBuyer = Boolean(o && me.data && o.buyer?.id === me.data.id);
  const isSeller = Boolean(o && me.data && o.business?.owner.id === me.data.id);
  async function act(fn: () => Promise<Schema<'Order'> | undefined>, label: string) {
    const r = await fn();
    if (r) {
      order.setData(r);
      toast({ message: label, tone: 'success' });
    }
  }
  return (
    <Screen>
      <PageHeader title="Order" subtitle={o ? `${o.business?.name ?? 'Shop'} · ${new Date(o.placed_at).toLocaleString()}` : undefined} backHref={isSeller ? '/business' : '/orders'} />
      <QueryState loading={order.loading} error={order.error} onRetry={order.reload}>
        {o && (
          <Card>
            <div className={s.stack}>
              <div className={s.between}>
                <span className={s.code}>{o.id}</span>
                <Badge tone={ORDER_TONE[o.status] ?? 'neutral'}>{o.status.replace('_', ' ')}</Badge>
              </div>
              <ul className={s.stack} style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Items">
                {o.items.map((i, n) => (
                  <li key={n} className={s.between}>
                    <span>{i.product_id ? <Link href={`/products/${i.product_id}`}>{i.title}</Link> : i.title} × {i.quantity}</span>
                    <span className={s.price}>{money(i.line_total)}</span>
                  </li>
                ))}
              </ul>
              <div className={s.total}>
                <span>Total</span>
                <span>{money(o.total)}</span>
              </div>
              {o.buyer && isSeller ? <p className={s.muted}>Buyer: <Link href={`/u/${o.buyer.id}`}>{o.buyer.display_name}</Link>{o.shipping_info?.name ? ` · ship to ${o.shipping_info.name}` : ''}</p> : null}
              {o.buyer_note ? <p className={s.muted}>Note: “{o.buyer_note}”</p> : null}
              {(update.error || cancel.error) ? <p role="alert" className={s.error}>{errorMessage(update.error ?? cancel.error)}</p> : null}
              <div className={s.row}>
                {isSeller && o.status === 'paid' && <Button variant="primary" loading={update.pending} onClick={() => act(() => update.run('fulfilled'), 'Marked as fulfilled')}>Mark fulfilled</Button>}
                {isSeller && (o.status === 'paid' || o.status === 'fulfilled') && <Button variant="danger" loading={update.pending} onClick={() => act(() => update.run('refunded'), 'Refunded')}>Refund</Button>}
                {isSeller && o.status === 'pending_payment' && <Button loading={update.pending} onClick={() => act(() => update.run('cancelled'), 'Cancelled')}>Cancel order</Button>}
                {isBuyer && o.status === 'pending_payment' && <Button loading={cancel.pending} onClick={() => act(() => cancel.run(), 'Cancelled')}>Cancel order</Button>}
              </div>
            </div>
          </Card>
        )}
      </QueryState>
    </Screen>
  );
}
