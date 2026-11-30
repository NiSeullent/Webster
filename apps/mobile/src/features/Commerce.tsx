/**
 * Commerce and marketplace screens for the app (A09): marketplace browse + listing detail (acquire, install into a
 * project, reviews and writing one), shop page (add to cart, book a service on an open slot, send an inquiry), cart +
 * checkout, orders + bookings, and business basics (profile setup, products, orders, bookings).
 * Same endpoints as the web and as the site platform actions (runtime.md §7.6).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Alert, Modal, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { isApiError, type Schema } from '@webster/sdk';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { Button, List, ListRow, QueryState, Screen, Text, TextField, useTokens } from '@/ui';
import type { ShopFocus } from './shop-focus';

export function money(m: { amount: number; currency: string } | null | undefined): string {
  if (!m) return '';
  if (m.amount === 0) return 'Free';
  const digits = ['KRW', 'JPY'].includes(m.currency) ? 0 : 2;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: m.currency }).format(m.amount / 10 ** digits);
  } catch {
    return `${m.currency} ${(m.amount / 10 ** digits).toFixed(digits)}`;
  }
}

function message(e: unknown): string {
  if (isApiError(e)) {
    if (e.code === 'out_of_stock') return 'Not enough stock for this item.';
    if (e.code === 'payment_failed') return 'The payment was declined. Nothing was charged.';
    return e.message || `Request failed (${e.status})`;
  }
  return 'Something went wrong.';
}

function Chips<K extends string>({ value, options, onChange, label }: { value: K; options: ReadonlyArray<{ value: K; label: string }>; onChange: (k: K) => void; label: string }) {
  const { c, space, radius } = useTokens();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => onChange(o.value)}
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.full ?? 999, backgroundColor: on ? c.accent : c.surface }}
          >
            <Text variant="footnote" style={{ color: on ? c.onAccent ?? '#fff' : c.text, fontWeight: '600' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  const { c, space, radius } = useTokens();
  return <View style={{ gap: space.sm, padding: space.lg, borderRadius: radius.lg, backgroundColor: c.bgElevated, borderWidth: 1, borderColor: c.border }}>{children}</View>;
}

/** Bottom sheet for the booking, inquiry and install flows. */
function Sheet({ title, onClose, children, testID }: { title: string; onClose: () => void; children: ReactNode; testID?: string }) {
  const { c, space, radius } = useTokens();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' }} onPress={onClose} />
      <View testID={testID} accessibilityViewIsModal style={{ maxHeight: '85%', backgroundColor: c.bg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }} keyboardShouldPersistTaps="handled">
          <Text variant="title3" accessibilityRole="header">
            {title}
          </Text>
          {children}
        </ScrollView>
      </View>
    </Modal>
  );
}

function ErrorText({ children }: { children: string | null }) {
  const { c } = useTokens();
  return children ? (
    <Text variant="footnote" accessibilityRole="alert" style={{ color: c.danger }}>
      {children}
    </Text>
  ) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------------------------------------------

type Kind = 'all' | Schema<'ListingKind'>;

export function MarketplaceBrowse() {
  const [kind, setKind] = useState<Kind>('all');
  const list = useCursorList('browseListings', kind === 'all' ? undefined : { query: { kind } });
  return (
    <Screen title="Marketplace" subtitle="Templates, components and designs">
      <Chips label="Listing kind" value={kind} onChange={setKind} options={[{ value: 'all', label: 'All' }, { value: 'template', label: 'Templates' }, { value: 'component', label: 'Components' }, { value: 'design', label: 'Designs' }]} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="The marketplace" empty={list.items.length === 0} emptyTitle="No listings yet" emptyIcon="marketplace">
        <List>
          {list.items.map((l) => (
            <ListRow key={l.id} icon="marketplace" title={l.title} subtitle={`${l.kind} · ${money(l.price)} · ★ ${l.rating.average ?? '–'} · @${l.seller.handle}`} onPress={() => router.push(`/marketplace/${l.id}`)} />
          ))}
        </List>
        {list.hasMore ? <Button title="Load more" loading={list.loadingMore} onPress={list.loadMore} /> : null}
      </QueryState>
    </Screen>
  );
}

export function ListingDetail({ listingId }: { listingId: string }) {
  const listing = useApiQuery('getListing', { path: { listingId } });
  const reviews = useCursorList('listListingReviews', { path: { listingId } });
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const l = listing.data;
  async function acquire() {
    setBusy(true);
    try {
      const a = await api.call('acquireListing', { path: { listingId }, body: {} });
      Alert.alert(a.status === 'completed' ? 'Added to your library' : 'Complete the payment to finish');
      listing.reload();
    } catch (e) {
      Alert.alert('Could not get this listing', message(e));
    } finally {
      setBusy(false);
    }
  }
  async function newSite() {
    if (!l?.viewer?.acquisition_id) return;
    setBusy(true);
    try {
      const s = await api.call('createSite', { body: { kind: 'page', title: l.title, from_acquisition_id: l.viewer.acquisition_id } });
      Alert.alert('Site created', `“${s.title}” is in Studio.`);
    } catch (e) {
      Alert.alert('Could not create the site', message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen title={l?.title} subtitle={l ? `${l.kind} · ${l.license} license` : undefined}>
      <QueryState loading={listing.loading} error={listing.error} onRetry={listing.reload} feature="The marketplace">
        {l ? (
          <Card>
            <Text variant="title3">{money(l.price)}</Text>
            <Text>{l.summary}</Text>
            <Text secondary>★ {l.rating.average ?? '–'} ({l.rating.count}) · {l.acquisition_count} uses · by {l.seller.display_name}</Text>
            {l.current_version ? <Text secondary>v{l.current_version.version} · {l.current_version.files.map((f) => f.path).join(', ')}</Text> : null}
            {l.viewer?.is_seller ? (
              <Text secondary>This is your listing.</Text>
            ) : l.viewer?.acquired ? (
              <>
                <Button title="New site from this" variant="primary" icon="studio" loading={busy} onPress={newSite} />
                {l.viewer.acquisition_id ? <Button title="Install into…" icon="plus" onPress={() => setInstalling(true)} /> : null}
              </>
            ) : (
              <Button title={l.price.amount === 0 ? 'Get for free' : `Buy · ${money(l.price)}`} variant="primary" loading={busy} onPress={acquire} />
            )}
          </Card>
        ) : null}
        <Text variant="title3" accessibilityRole="header">Reviews</Text>
        {l?.viewer?.acquired && !l.viewer.is_seller ? <ReviewForm listingId={listingId} onPosted={reviews.reload} /> : null}
        <QueryState loading={reviews.loading} error={reviews.error} empty={reviews.items.length === 0} emptyTitle="No reviews yet" emptyIcon="comment">
          <List>
            {reviews.items.map((r) => (
              <ListRow key={r.id} icon="comment" title={`${'★'.repeat(r.rating)} ${r.author.display_name}`} subtitle={r.body || (r.seller_reply ? `Seller: ${r.seller_reply}` : '')} />
            ))}
          </List>
        </QueryState>
        {installing && l?.viewer?.acquisition_id ? <InstallSheet acquisitionId={l.viewer.acquisition_id} onClose={() => setInstalling(false)} /> : null}
      </QueryState>
    </Screen>
  );
}

/** Review an acquired listing (createListingReview: one per acquirer, 409 on a second one). */
function ReviewForm({ listingId, onPosted }: { listingId: string; onPosted: () => void }) {
  const [rating, setRating] = useState<'1' | '2' | '3' | '4' | '5'>('5');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState(false);
  if (posted) return <Text secondary>Thanks for the review.</Text>;
  async function send() {
    setBusy(true);
    setError(null);
    try {
      await api.call('createListingReview', { path: { listingId }, body: { rating: Number(rating), ...(body.trim() ? { body: body.trim() } : {}) } });
      setPosted(true);
      onPosted();
    } catch (e) {
      setError(isApiError(e) && e.status === 409 ? 'You already reviewed this listing.' : message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <Text variant="bodyStrong">Write a review</Text>
      <Chips label="Rating" value={rating} onChange={setRating} options={(['1', '2', '3', '4', '5'] as const).map((n) => ({ value: n, label: `${n}★` }))} />
      <TextField label="Review" value={body} onChangeText={setBody} maxLength={2000} multiline />
      <ErrorText>{error}</ErrorText>
      <Button title="Post review" variant="primary" loading={busy} onPress={send} />
    </Card>
  );
}

/** installAcquisition into one of my projects (listStudioSites); 409 when the files exist → offer Overwrite. */
function InstallSheet({ acquisitionId, onClose }: { acquisitionId: string; onClose: () => void }) {
  const sites = useCursorList('listStudioSites');
  const [siteId, setSiteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Schema<'InstallResult'> | null>(null);
  async function install(overwrite: boolean) {
    if (!siteId) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api.call('installAcquisition', { path: { acquisitionId }, body: { site_id: siteId, overwrite } }));
      setConflict(false);
    } catch (e) {
      if (isApiError(e) && e.status === 409) {
        setConflict(true);
        setError('These files already exist in the project.');
      } else setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title="Install into a project" onClose={onClose} testID="install-sheet">
      {result ? (
        <>
          <Text>
            Copied to {result.install_path}: {result.files.map((f) => f.path).join(', ')}
          </Text>
          <Text secondary>Nothing is published until you publish. Import it from main.wview in Studio.</Text>
          <Button
            title="Open in Studio"
            variant="primary"
            icon="studio"
            onPress={() => {
              onClose();
              router.push(`/studio/${result.site_id}` as never);
            }}
          />
        </>
      ) : (
        <>
          <Text secondary>The listing files are copied into the project you pick.</Text>
          <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} empty={sites.items.length === 0} emptyTitle="No projects yet — create a site in Studio first" emptyIcon="studio">
            <View accessibilityRole="radiogroup" accessibilityLabel="Project">
              <List>
                {sites.items.map((st) => (
                  <ListRow key={st.id} icon={siteId === st.id ? 'check' : 'studio'} title={st.title} subtitle={st.id === siteId ? 'Selected' : st.kind} onPress={() => setSiteId(st.id)} />
                ))}
              </List>
            </View>
            {sites.hasMore ? <Button title="More projects" variant="ghost" loading={sites.loadingMore} onPress={sites.loadMore} /> : null}
          </QueryState>
          <ErrorText>{error}</ErrorText>
          {conflict ? <Button title="Overwrite" variant="danger" loading={busy} onPress={() => install(true)} /> : null}
          <Button title="Install" variant="primary" disabled={!siteId} loading={busy && !conflict} onPress={() => install(false)} />
        </>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Shop page, cart, orders
// ---------------------------------------------------------------------------------------------------------------

/**
 * Shop page. `focus` (Explore product / service hit, src/features/shop-focus.ts) shows that product or service first,
 * highlighted ("From your search"), loaded with getProduct / getService; the lists below mark it too.
 */
export function ShopPage({ businessId, focus = null }: { businessId: string; focus?: ShopFocus | null }) {
  const { c } = useTokens();
  const biz = useApiQuery('getBusiness', { path: { businessId } });
  const products = useCursorList('listProducts', { path: { businessId } });
  const services = useCursorList('listServices', { path: { businessId } });
  const focusedProduct = useApiQuery('getProduct', { path: { productId: focus?.kind === 'product' ? focus.id : '' } }, { enabled: focus?.kind === 'product' });
  const focusedService = useApiQuery('getService', { path: { serviceId: focus?.kind === 'service' ? focus.id : '' } }, { enabled: focus?.kind === 'service' });
  const fp = focusedProduct.data && focusedProduct.data.business_id === businessId ? focusedProduct.data : null;
  const fs = focusedService.data && focusedService.data.business_id === businessId ? focusedService.data : null;
  const [adding, setAdding] = useState<string | null>(null);
  const [booking, setBooking] = useState<Schema<'Service'> | null>(null);
  const [asking, setAsking] = useState(false);
  async function add(p: Schema<'Product'>) {
    setAdding(p.id);
    try {
      const r = await api.call('addCartItem', { body: { product_id: p.id, quantity: 1, ...(biz.data?.site_id ? { via_site_id: biz.data.site_id } : {}) } });
      Alert.alert('Added to cart', `${p.title} · ${r.item_count} in cart`);
    } catch (e) {
      Alert.alert('Could not add', message(e));
    } finally {
      setAdding(null);
    }
  }
  return (
    <Screen title={biz.data?.name} subtitle={biz.data?.category}>
      <QueryState loading={biz.loading} error={biz.error} onRetry={biz.reload} feature="Shops">
        {fp || fs ? (
          <View accessibilityLabel={`From your search: ${(fp ?? fs)!.title}`} style={{ gap: 6, borderWidth: 2, borderColor: c.accent, borderRadius: 16 }}>
            <Text variant="footnote" style={{ color: c.accent, fontWeight: '700', paddingHorizontal: 12, paddingTop: 8 }}>
              From your search
            </Text>
            {fp ? <ProductCard p={fp} canOrder={Boolean(biz.data?.accepts_orders)} adding={adding === fp.id} onAdd={() => add(fp)} /> : <ServiceCard s={fs!} canBook={Boolean(biz.data?.accepts_bookings)} onBook={() => setBooking(fs!)} />}
          </View>
        ) : null}
        {biz.data?.description ? <Text>{biz.data.description}</Text> : null}
        {biz.data ? <Button title="Ask a question" icon="message" onPress={() => setAsking(true)} /> : null}
        <QueryState loading={products.loading} error={products.error} empty={products.items.length === 0 && services.items.length === 0} emptyTitle="No products yet" emptyIcon="business">
          {products.items.map((p) => (
            <ProductCard key={p.id} p={p} focused={p.id === fp?.id} canOrder={Boolean(biz.data?.accepts_orders)} adding={adding === p.id} onAdd={() => add(p)} />
          ))}
          {services.items.length ? (
            <Text variant="title3" accessibilityRole="header">
              Services
            </Text>
          ) : null}
          {services.items.map((s) => (
            <ServiceCard key={s.id} s={s} focused={s.id === fs?.id} canBook={Boolean(biz.data?.accepts_bookings)} onBook={() => setBooking(s)} />
          ))}
          {products.hasMore || services.hasMore ? (
            <Button
              title="Load more"
              loading={products.loadingMore || services.loadingMore}
              onPress={() => {
                if (products.hasMore) products.loadMore();
                if (services.hasMore) services.loadMore();
              }}
            />
          ) : null}
        </QueryState>
        <Button title="Open cart" icon="business" onPress={() => router.push('/cart')} />
        {booking ? <BookingSheet service={booking} viaSite={biz.data?.site_id ?? null} onClose={() => setBooking(null)} /> : null}
        {asking && biz.data ? <InquirySheet business={biz.data} onClose={() => setAsking(false)} /> : null}
      </QueryState>
    </Screen>
  );
}

function ProductCard({ p, focused, canOrder, adding, onAdd }: { p: Schema<'Product'>; focused?: boolean; canOrder: boolean; adding: boolean; onAdd: () => void }) {
  return (
    <Card>
      <Text variant="bodyStrong">
        {p.title}
        {focused ? ' · from your search' : ''}
      </Text>
      {p.description ? <Text secondary numberOfLines={2}>{p.description}</Text> : null}
      <Text variant="title3">{money(p.price)}</Text>
      <Button title={p.in_stock ? 'Add to cart' : 'Sold out'} variant="primary" disabled={!p.in_stock || !canOrder} loading={adding} onPress={onAdd} />
    </Card>
  );
}

function ServiceCard({ s, focused, canBook, onBook }: { s: Schema<'Service'>; focused?: boolean; canBook: boolean; onBook: () => void }) {
  return (
    <Card>
      <Text variant="bodyStrong">
        {s.title}
        {focused ? ' · from your search' : ''}
      </Text>
      {s.description ? <Text secondary numberOfLines={3}>{s.description}</Text> : null}
      <Text secondary>
        {s.duration_minutes} min · {s.price ? money(s.price) : 'price on request'}
      </Text>
      <Button title="Book" variant="primary" disabled={!canBook} onPress={onBook} />
    </Card>
  );
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Slot picker over getServiceAvailability (next 14 days) → requestBooking; no slot = "please propose a time". */
function BookingSheet({ service, viaSite, onClose }: { service: Schema<'Service'>; viaSite: string | null; onClose: () => void }) {
  const range = useMemo(() => {
    const from = new Date(Date.now() + 60 * 60 * 1000);
    return { from: iso(from), to: iso(new Date(from.getTime() + 14 * 86_400_000)) };
  }, []);
  const av = useApiQuery('getServiceAvailability', { path: { serviceId: service.id }, query: range });
  const [slot, setSlot] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = (av.data?.items ?? []).filter((x) => x.remaining > 0).slice(0, 30);
  const { c, space, radius } = useTokens();
  async function book() {
    setBusy(true);
    setError(null);
    try {
      await api.call('requestBooking', {
        path: { serviceId: service.id },
        body: { ...(slot ? { slot } : {}), ...(note.trim() ? { note: note.trim() } : {}), ...(viaSite ? { via_site_id: viaSite } : {}) },
      });
      onClose();
      Alert.alert('Booking requested', 'You will be notified when the business confirms it.');
    } catch (e) {
      setError(isApiError(e) && e.code === 'slot_unavailable' ? 'That time is no longer available. Pick another one.' : message(e));
      if (isApiError(e) && e.code === 'slot_unavailable') av.reload();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title={`Book · ${service.title}`} onClose={onClose} testID="booking-sheet">
      <Text secondary>Pick a time, or send the request and the business proposes one.</Text>
      <QueryState loading={av.loading} error={av.error} onRetry={av.reload} empty={open.length === 0} emptyTitle="No open times in the next two weeks" emptyIcon="story">
        <View accessibilityRole="radiogroup" accessibilityLabel="Available times" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
          {open.map((x) => {
            const on = slot === x.start;
            return (
              <Pressable
                key={x.start}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                onPress={() => setSlot(on ? null : x.start)}
                style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accent : c.surface }}
              >
                <Text variant="footnote" style={{ color: on ? (c.onAccent ?? '#fff') : c.text, fontWeight: '600' }}>
                  {new Date(x.start).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </QueryState>
      <TextField label="Note" value={note} onChangeText={setNote} maxLength={500} multiline />
      <ErrorText>{error}</ErrorText>
      <Button title={slot ? 'Request this time' : 'Request booking'} variant="primary" loading={busy} onPress={book} />
    </Sheet>
  );
}

/** createInquiry: subject + message to the business (its owner sees it in the business inbox). */
function InquirySheet({ business, onClose }: { business: Schema<'Business'>; onClose: () => void }) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send() {
    setBusy(true);
    setError(null);
    try {
      await api.call('createInquiry', { path: { businessId: business.id }, body: { subject: subject.trim(), body: body.trim(), ...(business.site_id ? { via_site_id: business.site_id } : {}) } });
      onClose();
      Alert.alert('Sent', `${business.name} will reply to you in WEBSTER.`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title={`Ask ${business.name}`} onClose={onClose} testID="inquiry-sheet">
      <TextField label="Subject" value={subject} onChangeText={setSubject} maxLength={120} />
      <TextField label="Message" value={body} onChangeText={setBody} maxLength={5000} multiline />
      <ErrorText>{error}</ErrorText>
      <Button title="Send" variant="primary" loading={busy} disabled={!subject.trim() || !body.trim()} onPress={send} />
    </Sheet>
  );
}

export function CartScreen() {
  const carts = useCursorList('listMyCarts');
  const [busy, setBusy] = useState<string | null>(null);
  async function qty(cart: Schema<'Cart'>, itemId: string, quantity: number) {
    setBusy(itemId);
    try {
      if (quantity <= 0) await api.call('removeCartItem', { path: { cartId: cart.id, itemId } });
      else await api.call('updateCartItem', { path: { cartId: cart.id, itemId }, body: { quantity } });
      carts.reload();
    } catch (e) {
      Alert.alert('Could not update', message(e));
    } finally {
      setBusy(null);
    }
  }
  function checkout(cart: Schema<'Cart'>) {
    Alert.alert('Check out', `Pay ${money(cart.subtotal)} to ${cart.business.name}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Place order',
        onPress: async () => {
          setBusy(cart.id);
          try {
            const r = await api.call('checkout', { idempotencyKey: `chk-${cart.id}-${cart.updated_at.replace(/\D/g, '')}`, body: { cart_id: cart.id, ...(cart.business.site_id ? { via_site_id: cart.business.site_id } : {}) } });
            router.push(`/orders/${r.order.id}`);
            carts.reload();
          } catch (e) {
            Alert.alert('Checkout failed', message(e));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  }
  return (
    <Screen title="Cart" subtitle="One cart per shop">
      <QueryState loading={carts.loading} error={carts.error} onRetry={carts.reload} feature="Carts" empty={carts.items.length === 0} emptyTitle="Your cart is empty" emptyIcon="business">
        {carts.items.map((cart) => (
          <Card key={cart.id}>
            <Text variant="title3">{cart.business.name}</Text>
            {cart.items.map((it) => (
              <View key={it.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyStrong" numberOfLines={1}>{it.product.title}</Text>
                  <Text secondary>{money(it.unit_price)} × {it.quantity}</Text>
                </View>
                <Button title="−" variant="ghost" disabled={busy !== null} onPress={() => qty(cart, it.id, it.quantity - 1)} />
                <Button title="+" variant="ghost" disabled={busy !== null || it.quantity >= 99} onPress={() => qty(cart, it.id, it.quantity + 1)} />
              </View>
            ))}
            <Text variant="bodyStrong">Total · {money(cart.subtotal)}</Text>
            <Button title="Check out" variant="primary" loading={busy === cart.id} disabled={cart.items.some((i) => !i.available)} onPress={() => checkout(cart)} />
          </Card>
        ))}
      </QueryState>
    </Screen>
  );
}

export function OrdersScreen() {
  const [tab, setTab] = useState<'orders' | 'bookings'>('orders');
  const orders = useCursorList('listMyOrders', undefined, { enabled: tab === 'orders' });
  const bookings = useCursorList('listMyBookings', undefined, { enabled: tab === 'bookings' });
  return (
    <Screen title="Orders">
      <Chips label="Show" value={tab} onChange={setTab} options={[{ value: 'orders', label: 'Orders' }, { value: 'bookings', label: 'Bookings' }]} />
      {tab === 'orders' ? (
        <QueryState loading={orders.loading} error={orders.error} onRetry={orders.reload} empty={orders.items.length === 0} emptyTitle="No orders yet" emptyIcon="business">
          <List>
            {orders.items.map((o) => (
              <ListRow key={o.id} icon="business" title={`${o.business?.name ?? 'Shop'} · ${money(o.total)}`} subtitle={`${o.status.replace('_', ' ')} · ${new Date(o.placed_at).toLocaleDateString()}`} onPress={() => router.push(`/orders/${o.id}`)} />
            ))}
          </List>
        </QueryState>
      ) : (
        <QueryState loading={bookings.loading} error={bookings.error} onRetry={bookings.reload} empty={bookings.items.length === 0} emptyTitle="No bookings" emptyIcon="story">
          <List>
            {bookings.items.map((b) => (
              <ListRow key={b.id} icon="story" title={b.service.title} subtitle={`${b.status} · ${b.slot_start ? new Date(b.slot_start).toLocaleString() : 'time to be proposed'}`} />
            ))}
          </List>
        </QueryState>
      )}
    </Screen>
  );
}

export function OrderDetail({ orderId }: { orderId: string }) {
  const order = useApiQuery('getOrder', { path: { orderId } });
  const o = order.data;
  return (
    <Screen title="Order" subtitle={o ? `${o.business?.name ?? 'Shop'} · ${o.status.replace('_', ' ')}` : undefined}>
      <QueryState loading={order.loading} error={order.error} onRetry={order.reload}>
        {o ? (
          <Card>
            {o.items.map((i, n) => (
              <View key={n} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ flex: 1 }}>{i.title} × {i.quantity}</Text>
                <Text variant="bodyStrong">{money(i.line_total)}</Text>
              </View>
            ))}
            <Text variant="title3">Total {money(o.total)}</Text>
            {o.buyer_note ? <Text secondary>Note: “{o.buyer_note}”</Text> : null}
          </Card>
        ) : null}
      </QueryState>
    </Screen>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Business basics
// ---------------------------------------------------------------------------------------------------------------

export function BusinessHome() {
  const biz = useApiQuery('getMyBusiness');
  const notSetUp = isApiError(biz.error) && biz.error.status === 404;
  const [tab, setTab] = useState<'products' | 'orders' | 'bookings'>('products');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  async function setup() {
    setSaving(true);
    try {
      await api.call('upsertMyBusiness', { body: { name: name.trim(), category: 'shop', accepts_orders: true } });
      biz.reload();
    } catch (e) {
      Alert.alert('Could not save', message(e));
    } finally {
      setSaving(false);
    }
  }
  if (notSetUp) {
    return (
      <Screen title="Business" subtitle="Sell products and take bookings from your sites">
        <Card>
          <TextField label="Business name" value={name} onChangeText={setName} maxLength={80} />
          <Button title="Create business" variant="primary" loading={saving} disabled={!name.trim()} onPress={setup} />
        </Card>
      </Screen>
    );
  }
  return (
    <Screen title="Business" subtitle={biz.data?.name}>
      <QueryState loading={biz.loading} error={biz.error} onRetry={biz.reload} feature="Business tools">
        {biz.data ? (
          <>
            <Chips label="Section" value={tab} onChange={setTab} options={[{ value: 'products', label: 'Products' }, { value: 'orders', label: 'Orders' }, { value: 'bookings', label: 'Bookings' }]} />
            {tab === 'products' && <ProductsTab businessId={biz.data.id} />}
            {tab === 'orders' && <SellerOrdersTab />}
            {tab === 'bookings' && <SellerBookingsTab />}
          </>
        ) : null}
      </QueryState>
    </Screen>
  );
}

function ProductsTab({ businessId }: { businessId: string }) {
  const list = useCursorList('listProducts', { path: { businessId } });
  const [title, setTitle] = useState('');
  const [price, setPrice] = useState('');
  const [saving, setSaving] = useState(false);
  async function add() {
    setSaving(true);
    try {
      await api.call('createProduct', { body: { title: title.trim(), price_amount: Number(price) } });
      setTitle('');
      setPrice('');
      list.reload();
    } catch (e) {
      Alert.alert('Could not add', message(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Card>
        <TextField label="Product title" value={title} onChangeText={setTitle} maxLength={120} />
        <TextField label="Price (KRW)" value={price} onChangeText={(v) => setPrice(v.replace(/[^\d]/g, ''))} keyboardType="number-pad" />
        <Button title="Add product" variant="primary" loading={saving} disabled={!title.trim() || !price} onPress={add} />
      </Card>
      <QueryState loading={list.loading} error={list.error} empty={list.items.length === 0} emptyTitle="No products" emptyIcon="business">
        <List>
          {list.items.map((p) => (
            <ListRow key={p.id} icon="business" title={p.title} subtitle={`${money(p.price)} · ${p.stock === null ? 'unlimited' : `${p.stock} in stock`}`} />
          ))}
        </List>
      </QueryState>
    </>
  );
}

function SellerOrdersTab() {
  const list = useCursorList('listBusinessOrders');
  return (
    <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyTitle="No orders yet" emptyIcon="business">
      <List>
        {list.items.map((o) => (
          <ListRow key={o.id} icon="business" title={`${o.buyer?.display_name ?? 'Buyer'} · ${money(o.total)}`} subtitle={o.status.replace('_', ' ')} onPress={() => router.push(`/orders/${o.id}`)} />
        ))}
      </List>
    </QueryState>
  );
}

function SellerBookingsTab() {
  const list = useCursorList('listBusinessBookings');
  async function act(id: string, status: 'confirmed' | 'declined') {
    try {
      await api.call('updateBooking', { path: { bookingId: id }, body: { status } });
      list.reload();
    } catch (e) {
      Alert.alert('Could not update', message(e));
    }
  }
  return (
    <QueryState loading={list.loading} error={list.error} onRetry={list.reload} empty={list.items.length === 0} emptyTitle="No booking requests" emptyIcon="story">
      {list.items.map((b) => (
        <Card key={b.id}>
          <Text variant="bodyStrong">{b.service.title} · {b.user.display_name}</Text>
          <Text secondary>{b.slot_start ? new Date(b.slot_start).toLocaleString() : 'Asks you to propose a time'} · {b.status}</Text>
          {b.status === 'requested' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button title="Accept" variant="primary" onPress={() => act(b.id, 'confirmed')} />
              <Button title="Decline" variant="ghost" onPress={() => act(b.id, 'declined')} />
            </View>
          ) : null}
        </Card>
      ))}
    </QueryState>
  );
}
