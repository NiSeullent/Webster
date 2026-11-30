'use client';
/**
 * Buyer-side detail screens (A09, Art. 11): one product (getProduct) → cart, one service (getService) → booking,
 * and the status of one payment (getPayment) after a checkout that the provider has not settled yet. Linked from
 * cart lines, order lines and bookings (ShopScreens.tsx) and reachable by URL (/products/<id>, /services/<id>,
 * /payments/<id>).
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isApiError, type Schema } from '@webster/sdk';
import { Badge, Button, ButtonLink, Card, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery } from '@/lib/api/hooks';
import { QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { money, timeAgo } from '../common/format';
import { BookingSheet } from './ShopScreens';
import s from './commerce.module.css';

function Gallery({ images, title }: { images: Schema<'AssetRef'>[]; title: string }) {
  if (images.length === 0) return null;
  return (
    <div className={s.grid} aria-label={`Photos of ${title}`}>
      {images.map((img) => (
        <div key={img.id} className={s.swatch}>
          <img src={img.url} alt={img.alt ?? title} width={img.width ?? undefined} height={img.height ?? undefined} />
        </div>
      ))}
    </div>
  );
}

export function ProductScreen({ productId }: { productId: string }) {
  const product = useApiQuery('getProduct', { path: { productId } });
  const p = product.data;
  const biz = useApiQuery('getBusiness', { path: { businessId: p?.business_id ?? '' } }, { enabled: Boolean(p) });
  const toast = useToast();
  const router = useRouter();
  const variants = (p?.variants ?? []).filter((v) => v.active !== false);
  const [variantId, setVariantId] = useState('');
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (variants.length && !variants.some((v) => v.id === variantId)) setVariantId(variants[0]!.id);
  }, [variants, variantId]);
  const variant = variants.find((v) => v.id === variantId);
  const price = variant?.price ?? p?.price;
  const inStock = variant ? variant.stock === null || variant.stock === undefined || variant.stock > 0 : Boolean(p?.in_stock);
  const viaSite = biz.data?.site_id ?? undefined;

  async function addToCart() {
    if (!p) return;
    setAdding(true);
    try {
      const r = await browserApi().call('addCartItem', {
        body: { product_id: p.id, quantity: 1, ...(variant ? { variant_id: variant.id } : {}), ...(viaSite ? { via_site_id: viaSite } : {}) },
      });
      toast({ message: `Added “${p.title}” · ${r.item_count} in cart`, tone: 'success' });
    } catch (e) {
      if (isApiError(e) && e.status === 401) router.push(`/login?next=/products/${productId}`);
      else toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setAdding(false);
    }
  }

  return (
    <Screen>
      <QueryState loading={product.loading} error={product.error} onRetry={product.reload} feature="Products">
        {p && (
          <>
            <PageHeader
              title={p.title}
              subtitle={biz.data?.name}
              backHref={`/b/${p.business_id}`}
              actions={<ButtonLink href="/cart" icon="business">Cart</ButtonLink>}
            />
            <Card>
              <div className={s.stack}>
                <Gallery images={p.images} title={p.title} />
                <div className={s.between}>
                  <span className={s.price}>{money(price)}</span>
                  {!inStock ? <Badge tone="warning">Sold out</Badge> : null}
                </div>
                {p.description ? <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{p.description}</p> : null}
                {variants.length > 0 && (
                  <label className={s.label}>
                    Option
                    <select className={s.select} value={variantId} onChange={(e) => setVariantId(e.target.value)}>
                      {variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                          {v.price ? ` · ${money(v.price)}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <Button variant="primary" block disabled={!inStock || biz.data?.accepts_orders === false} loading={adding} onClick={addToCart} aria-label={`Add ${p.title} to cart`}>
                  Add to cart
                </Button>
                <Link href={`/b/${p.business_id}`} className={s.small}>
                  All products of {biz.data?.name ?? 'this shop'}
                </Link>
              </div>
            </Card>
          </>
        )}
      </QueryState>
    </Screen>
  );
}

export function ServiceScreen({ serviceId }: { serviceId: string }) {
  const service = useApiQuery('getService', { path: { serviceId } });
  const v = service.data;
  const biz = useApiQuery('getBusiness', { path: { businessId: v?.business_id ?? '' } }, { enabled: Boolean(v) });
  const [booking, setBooking] = useState(false);
  return (
    <Screen>
      <QueryState loading={service.loading} error={service.error} onRetry={service.reload} feature="Services">
        {v && (
          <>
            <PageHeader title={v.title} subtitle={biz.data?.name} backHref={`/b/${v.business_id}`} />
            <Card>
              <div className={s.stack}>
                <Gallery images={v.images} title={v.title} />
                <div className={s.between}>
                  <span>{v.duration_minutes} min{v.capacity && v.capacity > 1 ? ` · up to ${v.capacity} people` : ''}</span>
                  <span className={s.price}>{v.price ? money(v.price) : 'Price on request'}</span>
                </div>
                {v.description ? <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{v.description}</p> : null}
                <Button variant="primary" block disabled={biz.data?.accepts_bookings === false} onClick={() => setBooking(true)}>
                  Book
                </Button>
                <Link href={`/b/${v.business_id}`} className={s.small}>
                  All services of {biz.data?.name ?? 'this shop'}
                </Link>
              </div>
            </Card>
            {booking && <BookingSheet service={v} viaSite={biz.data?.site_id ?? undefined} onClose={() => setBooking(false)} />}
          </>
        )}
      </QueryState>
    </Screen>
  );
}

const PAYMENT_TONE: Record<string, 'success' | 'neutral' | 'warning' | 'danger' | 'info'> = {
  pending: 'warning', requires_action: 'warning', succeeded: 'success', failed: 'danger', cancelled: 'neutral', refunded: 'neutral',
};
const UNSETTLED = new Set(['pending', 'requires_action']);

/** The status of one payment; re-read every 2 s (up to a minute) while the provider has not settled it. */
export function PaymentScreen({ paymentId }: { paymentId: string }) {
  const payment = useApiQuery('getPayment', { path: { paymentId } });
  const pay = payment.data;
  const [polls, setPolls] = useState(0);
  const unsettled = pay ? UNSETTLED.has(pay.status) : false;
  const { reload } = payment;
  useEffect(() => {
    if (!unsettled || polls >= 30) return;
    const t = setTimeout(() => {
      setPolls((n) => n + 1);
      reload();
    }, 2000);
    return () => clearTimeout(t);
  }, [unsettled, polls, reload, pay?.updated_at]);
  return (
    <Screen>
      <PageHeader title="Payment" subtitle={pay ? `${pay.provider} · ${timeAgo(pay.created_at)}` : undefined} backHref="/orders" />
      <QueryState loading={payment.loading && !pay} error={payment.error} onRetry={payment.reload} feature="Payments">
        {pay && (
          <Card>
            <div className={s.stack}>
              <div className={s.between}>
                <span className={s.code}>{pay.id}</span>
                <Badge tone={PAYMENT_TONE[pay.status] ?? 'neutral'}>{pay.status.replace('_', ' ')}</Badge>
              </div>
              <div className={s.total} aria-live="polite">
                <span>{unsettled ? 'Waiting for the payment provider…' : 'Amount'}</span>
                <span>{money(pay.amount)}</span>
              </div>
              {pay.failure_code ? <p role="alert" className={s.error}>The payment did not go through ({pay.failure_code}). Nothing was charged.</p> : null}
              <div className={s.row}>
                {pay.status === 'requires_action' && pay.next_action?.type === 'redirect' && pay.next_action.url ? (
                  <Button variant="primary" onClick={() => window.location.assign(pay.next_action!.url!)}>Complete the payment</Button>
                ) : null}
                {unsettled && polls >= 30 ? <Button onClick={() => { setPolls(0); reload(); }}>Check again</Button> : null}
                {pay.order_id ? <ButtonLink href={`/orders/${pay.order_id}`} variant={unsettled ? 'secondary' : 'primary'}>View order</ButtonLink> : null}
                {pay.acquisition_id ? <ButtonLink href="/marketplace/acquisitions">View acquisition</ButtonLink> : null}
              </div>
            </div>
          </Card>
        )}
      </QueryState>
    </Screen>
  );
}
