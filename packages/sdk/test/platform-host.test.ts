import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PLATFORM_ACTIONS, type InvokeContext, type PlatformActionArgs, type PlatformActionName, type SiteContext, type Viewer } from '@webster/wir';
import { createClient } from '../src/index.js';
import {
  checkUrl,
  createApiPlatformHost,
  mapApiErrorCode,
  navigationPath,
  registrableDomain,
  routeWebsterPath,
  type ApiPlatformHostOptions,
  type PlatformHostUi,
  type PublicSite,
} from '../src/platform-host.js';
import { createSampler, errorBody, fakeId, fixtures, startStubServer, type Sampler, type StubServer } from '../src/testing/index.js';

let stub: StubServer;
let sample: Sampler;

const OWNER = fakeId('usr_', 7);
const SITE = fakeId('sit_', 7);
const BUILD = fakeId('bld_', 7);
const OTHER = fakeId('usr_', 8);
const PRODUCT = fakeId('prd_', 1);
const SERVICE = fakeId('svc_', 1);
const BIZ = fakeId('biz_', 1);
const COL = fakeId('col_', 1);
const GBK = fakeId('gbk_', 7);

beforeAll(async () => {
  [stub, sample] = await Promise.all([startStubServer(), createSampler()]);
});
afterAll(() => stub.close());
afterEach(() => {
  const v = [...stub.violations];
  stub.reset();
  expect(v, 'contract violations').toEqual([]);
});

function siteCtx(over: Partial<SiteContext> = {}): SiteContext {
  return {
    siteId: SITE,
    pageId: 'home',
    buildId: BUILD,
    ownerId: OWNER,
    kind: 'portfolio',
    mode: 'feed',
    visibility: 'public',
    pageIndex: 0,
    pageCount: 2,
    storyId: null,
    shareUrl: `https://webster.test/s/${SITE}`,
    ...over,
  };
}

function viewer(authenticated = true): Viewer {
  return {
    authenticated,
    userId: authenticated ? fakeId('usr_', 1) : null,
    handle: authenticated ? 'jane' : null,
    displayName: authenticated ? 'Jane' : null,
    isOwner: false,
    relation: null,
    locale: 'en',
    timeZone: 'UTC',
    appearance: { colorScheme: 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1 },
    dataSaver: false,
    singleKeyShortcuts: false,
  };
}

function publicSiteFixture(over: Partial<PublicSite> = {}): PublicSite {
  return fixtures.publicSite({ id: SITE, owner: fixtures.userSummary({ id: OWNER }), guestbook_id: GBK, business_id: BIZ, ...over });
}

function makeUi(over: Partial<PlatformHostUi> = {}) {
  const calls: Array<[string, unknown]> = [];
  const rec =
    <T>(name: string, ret: T) =>
    (arg: unknown) => {
      calls.push([name, arg]);
      return ret;
    };
  const ui: PlatformHostUi = {
    requestSignIn: rec('requestSignIn', Promise.resolve(false)) as PlatformHostUi['requestSignIn'],
    share: rec('share', Promise.resolve(true)) as PlatformHostUi['share'],
    copyText: rec('copyText', Promise.resolve()) as PlatformHostUi['copyText'],
    showToast: rec('showToast', undefined) as PlatformHostUi['showToast'],
    confirmExternalUrl: rec('confirmExternalUrl', Promise.resolve(true)) as PlatformHostUi['confirmExternalUrl'],
    openExternal: rec('openExternal', undefined) as PlatformHostUi['openExternal'],
    navigate: rec('navigate', undefined) as PlatformHostUi['navigate'],
    openHandoff: rec('openHandoff', undefined) as PlatformHostUi['openHandoff'],
    openCommentSheet: rec('openCommentSheet', undefined) as PlatformHostUi['openCommentSheet'],
    openGuestbookSheet: rec('openGuestbookSheet', undefined) as PlatformHostUi['openGuestbookSheet'],
    openDmComposer: rec('openDmComposer', undefined) as PlatformHostUi['openDmComposer'],
    pickCollection: rec('pickCollection', Promise.resolve(COL)) as PlatformHostUi['pickCollection'],
    confirmBooking: rec('confirmBooking', Promise.resolve({})) as PlatformHostUi['confirmBooking'],
    confirmCheckout: rec('confirmCheckout', Promise.resolve({})) as PlatformHostUi['confirmCheckout'],
    handlePaymentRedirect: rec('handlePaymentRedirect', undefined) as PlatformHostUi['handlePaymentRedirect'],
    onSimulated: rec('onSimulated', undefined) as PlatformHostUi['onSimulated'],
    ...over,
  };
  return { ui, calls };
}

function makeHost(opts: { site?: Partial<SiteContext>; authed?: boolean; ui?: Partial<PlatformHostUi>; publicSite?: PublicSite | null; extra?: Partial<ApiPlatformHostOptions> } = {}) {
  const { ui, calls } = makeUi(opts.ui);
  let authed = opts.authed ?? true;
  const api = createClient({ baseUrl: stub.url, auth: { mode: 'bearer', getToken: () => (authed ? 'wst_viewer' : null) } });
  const ctx = siteCtx(opts.site);
  const ps = opts.publicSite === undefined ? publicSiteFixture() : opts.publicSite;
  const host = createApiPlatformHost({
    api,
    ui,
    getSiteContext: () => ctx,
    getViewer: () => viewer(authed),
    getPublicSite: () => ps,
    isAuthenticated: () => authed,
    primaryOrigin: 'https://webster.test',
    mediaOrigin: 'https://media.webster.test',
    ...opts.extra,
  });
  return { host, ui, calls, setAuthed: (v: boolean) => (authed = v), ctx };
}

const gesture = (site = siteCtx()): InvokeContext => ({ userGesture: true, event: 'tap', site });

function invoke<A extends PlatformActionName>(h: ReturnType<typeof makeHost>, action: A, args: PlatformActionArgs[A]) {
  return h.host.invoke(action, args, gesture(h.ctx));
}

describe('platform action → API mapping (runtime.md §7.6)', () => {
  it('webster.follow: PUT /v1/users/{owner}/follow with via_site_id/via_build_id and an Idempotency-Key', async () => {
    stub.setHandler('followUser', (r) => ({ status: 200, body: { user_id: r.pathParams.userId!, following: true, follower_count: 10 } }));
    const h = makeHost();
    expect(await invoke(h, 'webster.follow', {})).toEqual({ ok: true, data: { following: true } });
    const r = stub.requests[0]!;
    expect(r.operationId).toBe('followUser');
    expect(r.pathParams.userId).toBe(OWNER);
    expect(r.body).toEqual({ via_site_id: SITE, via_build_id: BUILD });
    expect(r.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    await invoke(h, 'webster.follow', { userId: OTHER });
    expect(stub.requests[1]!.pathParams.userId).toBe(OTHER);
    expect(stub.requests[1]!.headers['idempotency-key']).not.toBe(r.headers['idempotency-key']);
  });

  it('webster.unfollow: DELETE /v1/users/{userId}/follow', async () => {
    stub.setHandler('unfollowUser', (r) => ({ status: 200, body: { user_id: r.pathParams.userId!, following: false, follower_count: 9 } }));
    const h = makeHost();
    expect(await invoke(h, 'webster.unfollow', {})).toEqual({ ok: true, data: { following: false } });
    expect(stub.requests[0]!.method).toBe('DELETE');
    expect(stub.requests[0]!.pathParams.userId).toBe(OWNER);
  });

  it('webster.friend.request: POST /v1/friend-requests', async () => {
    stub.setHandler('sendFriendRequest', () => ({ status: 201, body: { status: 'friends', request: null } }));
    const h = makeHost();
    expect(await invoke(h, 'webster.friend.request', { message: 'hi!' })).toEqual({ ok: true, data: { status: 'friends' } });
    expect(stub.requests[0]!.body).toEqual({ user_id: OWNER, message: 'hi!', via_site_id: SITE });
  });

  it('webster.react: POST /v1/reactions with op toggle; page targets resolve the pag_ id; story sites target the story', async () => {
    stub.setHandler('react', (r) => ({ status: 200, body: sample('ReactionResult', { kind: (r.body as { kind: 'love' }).kind, active: true }) }));
    const h = makeHost({ site: { pageId: 'page1' } });
    expect(await invoke(h, 'webster.react', { kind: 'love' })).toEqual({ ok: true, data: { kind: 'love', active: true } });
    expect(stub.requests[0]!.body).toEqual({ target_type: 'site', target_id: SITE, kind: 'love', op: 'toggle', build_id: BUILD });
    await invoke(h, 'webster.react', { kind: 'fire', target: 'page' });
    expect(stub.requests[1]!.body).toMatchObject({ target_type: 'page', target_id: fakeId('pag_', 2) });
    const story = fakeId('sto_', 3);
    const hs = makeHost({ site: { kind: 'story', storyId: story } });
    await invoke(hs, 'webster.react', { kind: 'like' });
    expect(stub.requests[2]!.body).toMatchObject({ target_type: 'story', target_id: story });
  });

  it('webster.bookmark: PUT / DELETE /v1/bookmarks/{type}/{id}; omitted value toggles from PublicSite.viewer.bookmarked', async () => {
    const state = (r: { pathParams: Record<string, string> }, b: boolean) => ({
      status: 200,
      body: { target_type: r.pathParams.targetType as 'site', target_id: r.pathParams.targetId!, bookmarked: b },
    });
    stub.setHandler('addBookmark', (r) => state(r, true));
    stub.setHandler('removeBookmark', (r) => state(r, false));
    const ps = publicSiteFixture({ viewer: sample('SiteViewerState', { bookmarked: true }) });
    const h = makeHost({ publicSite: ps });
    expect(await invoke(h, 'webster.bookmark', {})).toEqual({ ok: true, data: { bookmarked: false } });
    expect(stub.requests[0]!.operationId).toBe('removeBookmark');
    expect(await invoke(h, 'webster.bookmark', {})).toEqual({ ok: true, data: { bookmarked: true } });
    expect(stub.requests[1]!.operationId).toBe('addBookmark');
    await invoke(h, 'webster.bookmark', { value: true });
    expect(stub.requests[2]!.operationId).toBe('addBookmark');
    expect(stub.requests[2]!.pathParams).toEqual({ targetType: 'site', targetId: SITE });
  });

  it('webster.collection.add: picker when collectionId is omitted, then POST /v1/collections/{id}/items', async () => {
    stub.setHandler('addCollectionItem', () => ({ status: 201, body: sample('CollectionItem') }));
    const h = makeHost();
    expect(await invoke(h, 'webster.collection.add', {})).toEqual({ ok: true, data: { collectionId: COL } });
    expect(h.calls.find((c) => c[0] === 'pickCollection')?.[1]).toEqual({ target_type: 'site', target_id: SITE });
    expect(stub.requests[0]!.pathParams.collectionId).toBe(COL);
    expect(stub.requests[0]!.body).toEqual({ target_type: 'site', target_id: SITE });
    const cancelled = makeHost({ ui: { pickCollection: async () => null } });
    expect(await invoke(cancelled, 'webster.collection.add', {})).toMatchObject({ ok: false, code: 'cancelled' });
  });

  it('webster.comment.open: listComments, getComment for a highlight not on the first page, then the sheet', async () => {
    const cid = fakeId('cmt_', 9);
    stub.setHandler('listComments', (r) => {
      expect(r.query).toEqual({ target_type: 'site', target_id: SITE });
      return { status: 200, body: { items: [], next_cursor: null } };
    });
    stub.setHandler('getComment', (r) => ({ status: 200, body: sample('Comment', { id: r.pathParams.commentId }) }));
    const h = makeHost();
    expect(await invoke(h, 'webster.comment.open', { commentId: cid })).toEqual({ ok: true });
    expect(stub.requests.map((r) => r.operationId)).toEqual(['listComments', 'getComment']);
    const sheet = h.calls.find((c) => c[0] === 'openCommentSheet')![1] as { highlight: { id: string }; target_id: string };
    expect(sheet.highlight.id).toBe(cid);
    expect(sheet.target_id).toBe(SITE);
  });

  it('webster.guestbook.open: getSiteGuestbook (getUserGuestbook for profile sites) + listGuestbookEntries', async () => {
    stub.setHandler('getSiteGuestbook', () => ({ status: 200, body: sample('Guestbook', { id: GBK }) }));
    stub.setHandler('getUserGuestbook', () => ({ status: 200, body: sample('Guestbook', { id: GBK }) }));
    stub.setHandler('listGuestbookEntries', () => ({ status: 200, body: { items: [], next_cursor: null } }));
    const h = makeHost();
    expect(await invoke(h, 'webster.guestbook.open', {})).toEqual({ ok: true });
    expect(stub.requests.map((r) => r.operationId)).toEqual(['getSiteGuestbook', 'listGuestbookEntries']);
    expect(stub.requests[1]!.pathParams.guestbookId).toBe(GBK);
    const hp = makeHost({ site: { kind: 'profile' } });
    await invoke(hp, 'webster.guestbook.open', {});
    expect(stub.requests[2]!.operationId).toBe('getUserGuestbook');
    expect(stub.requests[2]!.pathParams.userId).toBe(OWNER);
    expect(h.calls.some((c) => c[0] === 'openGuestbookSheet')).toBe(true);
  });

  it('webster.guestbook.sign: POST /v1/guestbooks/{PublicSite.guestbook_id}/entries', async () => {
    const eid = fakeId('gbe_', 4);
    stub.setHandler('signGuestbook', () => ({ status: 201, body: sample('GuestbookEntry', { id: eid }) }));
    const h = makeHost();
    expect(await invoke(h, 'webster.guestbook.sign', { message: '  Hello!  ', private: true })).toEqual({ ok: true, data: { entryId: eid } });
    expect(stub.requests[0]!.pathParams.guestbookId).toBe(GBK);
    expect(stub.requests[0]!.body).toEqual({ body: 'Hello!', visibility: 'private', via_site_id: SITE, via_build_id: BUILD });
  });

  it('webster.dm.open: opens the composer, never sends; send() calls createConversation { kind: direct }', async () => {
    stub.setHandler('createConversation', () => ({ status: 201, body: sample('Conversation') }));
    const h = makeHost();
    expect(await invoke(h, 'webster.dm.open', { draft: 'Hey' })).toEqual({ ok: true });
    expect(stub.requests).toHaveLength(0);
    const req = h.calls.find((c) => c[0] === 'openDmComposer')![1] as { userId: string; draft: string; send(b: string): Promise<unknown> };
    expect(req).toMatchObject({ userId: OWNER, draft: 'Hey' });
    await req.send('Hey there');
    expect(stub.requests[0]!.body).toMatchObject({ kind: 'direct', user_ids: [OWNER], message: { kind: 'text', body: 'Hey there' } });
  });

  it('webster.form.submit: POST /v1/sites/{siteId}/forms/{formId}/submissions with build_id', async () => {
    stub.setHandler('submitForm', () => ({ status: 201, body: { accepted: true, submission_id: fakeId('frm_', 1) } }));
    const h = makeHost();
    expect(await invoke(h, 'webster.form.submit', { formId: 'contact', fields: { name: 'J', age: 3, ok: true } })).toEqual({ ok: true, data: { accepted: true } });
    expect(stub.requests[0]!.pathParams).toEqual({ siteId: SITE, formId: 'contact' });
    expect(stub.requests[0]!.body).toEqual({ build_id: BUILD, fields: { name: 'J', age: 3, ok: true } });
  });

  it('webster.cart.add: POST /v1/cart/items, item_count → itemCount', async () => {
    stub.setHandler('addCartItem', () => ({ status: 200, body: sample('CartAddResult', { quantity: 2, item_count: 5 }) }));
    const h = makeHost();
    expect(await invoke(h, 'webster.cart.add', { productId: PRODUCT, quantity: 2 })).toEqual({ ok: true, data: { quantity: 2, itemCount: 5 } });
    expect(stub.requests[0]!.body).toEqual({ product_id: PRODUCT, quantity: 2, via_site_id: SITE });
  });

  it('webster.checkout: host sheet, POST /v1/checkout { business_id, via_site_id, return_url } with Idempotency-Key, redirect handled', async () => {
    const result = sample('CheckoutResult', { status: 'pending' });
    result.payment.next_action = { type: 'redirect', url: 'https://pay.example.com/x' };
    stub.setHandler('checkout', () => ({ status: 201, body: result }));
    const h = makeHost();
    expect(await invoke(h, 'webster.checkout', {})).toEqual({ ok: true, data: { status: 'pending' } });
    expect(stub.requests[0]!.body).toEqual({ business_id: BIZ, via_site_id: SITE, return_url: `https://webster.test/s/${SITE}` });
    expect(stub.requests[0]!.headers['idempotency-key']).toBeTruthy();
    expect(h.calls.find((c) => c[0] === 'handlePaymentRedirect')?.[1]).toBe('https://pay.example.com/x');
    const cancelled = makeHost({ ui: { confirmCheckout: async () => null } });
    expect(await invoke(cancelled, 'webster.checkout', {})).toMatchObject({ ok: false, code: 'cancelled' });
  });

  it('webster.booking.request: confirmation sheet first, then POST /v1/services/{serviceId}/bookings', async () => {
    stub.setHandler('requestBooking', () => ({ status: 201, body: sample('BookingResult') }));
    const slot = '2026-12-01T10:00:00Z';
    const h = makeHost({ ui: { confirmBooking: async (r) => ({ slot: r.slot ?? slot, note: 'see you' }) } });
    expect(await invoke(h, 'webster.booking.request', { serviceId: SERVICE })).toEqual({ ok: true, data: { status: 'requested' } });
    expect(stub.requests[0]!.pathParams.serviceId).toBe(SERVICE);
    expect(stub.requests[0]!.body).toEqual({ via_site_id: SITE, slot, note: 'see you' });
    const cancelled = makeHost({ ui: { confirmBooking: async () => null } });
    expect(await invoke(cancelled, 'webster.booking.request', { serviceId: SERVICE })).toMatchObject({ ok: false, code: 'cancelled' });
    expect(stub.requests).toHaveLength(1);
  });

  it('webster.site.open: getPublicSite, page slug or pag_ id resolved through pages, then navigation', async () => {
    const other = fakeId('sit_', 9);
    stub.setHandler('getPublicSite', (r) => ({ status: 200, body: fixtures.publicSite({ id: r.pathParams.siteId! }) }));
    const h = makeHost({ authed: false });
    expect(await invoke(h, 'webster.site.open', { siteId: other, pageId: 'page-1' })).toEqual({ ok: true });
    expect(await invoke(h, 'webster.site.open', { siteId: other, pageId: fakeId('pag_', 2) })).toEqual({ ok: true });
    const navs = h.calls.filter((c) => c[0] === 'navigate').map((c) => c[1] as { kind: string; siteId: string; pageSlug: string });
    expect(navs.map((n) => [n.kind, n.siteId, n.pageSlug])).toEqual([
      ['site', other, 'page-1'],
      ['site', other, 'page-1'],
    ]);
    expect(await invoke(h, 'webster.site.open', { siteId: other, pageId: 'missing' })).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('webster.profile.open: getUser (owner by default) or getUserByHandle', async () => {
    stub.setHandler('getUser', (r) => ({ status: 200, body: fixtures.userProfile({ id: r.pathParams.userId! }) }));
    stub.setHandler('getUserByHandle', (r) => ({ status: 200, body: fixtures.userProfile({ id: OTHER, handle: r.pathParams.handle! }) }));
    const h = makeHost({ authed: false });
    await invoke(h, 'webster.profile.open', {});
    await invoke(h, 'webster.profile.open', { handle: '@minji' });
    expect(stub.requests.map((r) => [r.operationId, r.pathParams])).toEqual([
      ['getUser', { userId: OWNER }],
      ['getUserByHandle', { handle: 'minji' }],
    ]);
    const navs = h.calls.filter((c) => c[0] === 'navigate').map((c) => (c[1] as { userId: string }).userId);
    expect(navs).toEqual([OWNER, OTHER]);
  });

  it('webster.story.open: getStory, or the newest active story of listUserStories', async () => {
    const s1 = fakeId('sto_', 1);
    const s2 = fakeId('sto_', 2);
    const s3 = fakeId('sto_', 3);
    stub.setHandler('getStory', (r) => ({ status: 200, body: sample('Story', { id: r.pathParams.storyId }) }));
    stub.setHandler('listUserStories', () => ({
      status: 200,
      body: {
        items: [
          sample('Story', { id: s1, created_at: '2026-11-29T01:00:00Z' }),
          sample('Story', { id: s2, created_at: '2026-11-29T03:00:00Z' }),
          sample('Story', { id: s3, created_at: '2026-11-29T05:00:00Z', expired: true }),
        ],
        next_cursor: null,
      },
    }));
    const h = makeHost({ authed: false });
    await invoke(h, 'webster.story.open', { storyId: s1 });
    await invoke(h, 'webster.story.open', {});
    expect(stub.requests.map((r) => r.operationId)).toEqual(['getStory', 'listUserStories']);
    expect(stub.requests[1]!.pathParams.userId).toBe(OWNER);
    const navs = h.calls.filter((c) => c[0] === 'navigate').map((c) => (c[1] as { storyId: string }).storyId);
    expect(navs).toEqual([s1, s2]);
  });

  it('covers every action in PLATFORM_ACTIONS', () => {
    // Each `it` above exercises one action; keep this list in sync with host.ts.
    expect(PLATFORM_ACTIONS).toHaveLength(17);
  });
});

describe('PlatformHost obligations (runtime.md §7.1)', () => {
  it('rejects calls without a user gesture', async () => {
    const h = makeHost();
    expect(await h.host.invoke('webster.follow', {}, { userGesture: false, site: siteCtx() })).toMatchObject({ ok: false, code: 'gesture_required' });
    expect(stub.requests).toHaveLength(0);
  });

  it('re-validates arguments (limits, ids, extra keys)', async () => {
    const h = makeHost();
    const bad: Array<[PlatformActionName, unknown]> = [
      ['webster.follow', { userId: 'usr_nope' }],
      ['webster.friend.request', { message: 'x'.repeat(201) }],
      ['webster.react', { kind: 'angry' }],
      ['webster.guestbook.sign', { message: '   ' }],
      ['webster.guestbook.sign', { message: 'x'.repeat(501) }],
      ['webster.dm.open', { draft: 'x'.repeat(1001) }],
      ['webster.form.submit', { formId: '1bad', fields: {} }],
      ['webster.form.submit', { formId: 'ok', fields: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${i}`, 1])) }],
      ['webster.form.submit', { formId: 'ok', fields: { a: 'x'.repeat(5001) } }],
      ['webster.form.submit', { formId: 'ok', fields: { a: Number.NaN } }],
      ['webster.cart.add', { productId: PRODUCT, quantity: 100 }],
      ['webster.cart.add', { productId: PRODUCT, quantity: 1.5 }],
      ['webster.booking.request', { serviceId: SERVICE, slot: 'tomorrow' }],
      ['webster.booking.request', { serviceId: SERVICE, note: 'x'.repeat(501) }],
      ['webster.profile.open', { userId: OTHER, handle: 'minji' }],
      ['webster.follow', { userId: OTHER, extra: 1 }],
    ];
    for (const [a, args] of bad) {
      const r = await h.host.invoke(a, args as never, gesture());
      expect(r, `${a} ${JSON.stringify(args).slice(0, 60)}`).toMatchObject({ ok: false, code: 'invalid_args' });
    }
    expect(stub.requests).toHaveLength(0);
  });

  it('anonymous viewer: sign-in sheet for auth-required actions, resume once on success, unauthenticated otherwise', async () => {
    stub.setHandler('followUser', (r) => ({ status: 200, body: { user_id: r.pathParams.userId!, following: true, follower_count: 1 } }));
    const declined = makeHost({ authed: false });
    expect(await invoke(declined, 'webster.follow', {})).toMatchObject({ ok: false, code: 'unauthenticated' });
    expect(declined.calls.filter((c) => c[0] === 'requestSignIn')).toHaveLength(1);
    expect(stub.requests).toHaveLength(0);

    let h!: ReturnType<typeof makeHost>;
    h = makeHost({ authed: false, ui: { requestSignIn: async () => (h.setAuthed(true), true) } });
    expect(await invoke(h, 'webster.follow', {})).toEqual({ ok: true, data: { following: true } });
    expect(stub.requests[0]!.token).toBe('wst_viewer');
  });

  it('a 401 on an auth-required action triggers sign-in and one retry with the same Idempotency-Key', async () => {
    let n = 0;
    stub.setHandler('followUser', (r) =>
      n++ === 0 ? { status: 401, body: errorBody('session_expired', 'expired') } : { status: 200, body: { user_id: r.pathParams.userId!, following: true, follower_count: 1 } },
    );
    const signIn = vi.fn(async () => true);
    const h = makeHost({ ui: { requestSignIn: signIn } });
    expect(await invoke(h, 'webster.follow', {})).toEqual({ ok: true, data: { following: true } });
    expect(signIn).toHaveBeenCalledOnce();
    expect(stub.requests[0]!.headers['idempotency-key']).toBe(stub.requests[1]!.headers['idempotency-key']);
  });

  it('maps backend errors with API_ERROR_TO_PLATFORM_ERROR and passes unknown codes through', async () => {
    const h = makeHost();
    stub.setHandler('addCartItem', () => ({ status: 422, body: errorBody('out_of_stock', 'Sold out') }));
    expect(await invoke(h, 'webster.cart.add', { productId: PRODUCT })).toEqual({ ok: false, code: 'out_of_stock', message: 'Sold out' });
    stub.setHandler('followUser', () => ({ status: 403, body: errorBody('privacy_restricted', 'nope') }));
    expect(await invoke(h, 'webster.follow', {})).toMatchObject({ ok: false, code: 'forbidden' });
    stub.setHandler('followUser', () => ({ status: 409, body: errorBody('conflict', 'You cannot follow yourself') }));
    expect(await invoke(h, 'webster.follow', {})).toEqual({ ok: false, code: 'conflict', message: 'You cannot follow yourself' });
    stub.setHandler('followUser', () => ({ status: 429, body: errorBody('rate_limited', 'slow'), headers: { 'retry-after': '3' } }));
    expect(await invoke(h, 'webster.follow', {})).toMatchObject({ ok: false, code: 'rate_limited', retryAfterMs: 3000 });
    stub.setHandler('followUser', undefined); // 501 not_implemented
    expect(await invoke(h, 'webster.follow', {})).toMatchObject({ ok: false, code: 'unavailable' });
    expect(mapApiErrorCode('validation_failed')).toBe('invalid_args');
    expect(mapApiErrorCode('gone')).toBe('not_found');
    expect(mapApiErrorCode('slot_unavailable')).toBe('slot_unavailable');
  });

  it('maps transport failures to network', async () => {
    const { ui } = makeUi();
    const host = createApiPlatformHost({
      api: createClient({ baseUrl: 'http://127.0.0.1:9', auth: { mode: 'bearer', getToken: () => 'wst_x' } }),
      ui,
      getSiteContext: () => siteCtx(),
      getViewer: () => viewer(),
      getPublicSite: () => null,
      primaryOrigin: 'https://webster.test',
    });
    expect(await host.invoke('webster.follow', {}, gesture())).toMatchObject({ ok: false, code: 'network' });
  });

  it('applies the client throttle (10 invokes / 10 s)', async () => {
    let t = 1_000_000;
    stub.setHandler('getUser', (r) => ({ status: 200, body: fixtures.userProfile({ id: r.pathParams.userId! }) }));
    const h = makeHost({ extra: { now: () => t } });
    for (let i = 0; i < 10; i++) expect((await invoke(h, 'webster.profile.open', {})).ok).toBe(true);
    const r = await invoke(h, 'webster.profile.open', {});
    expect(r).toMatchObject({ ok: false, code: 'rate_limited' });
    t += 10_001;
    expect((await invoke(h, 'webster.profile.open', {})).ok).toBe(true);
  });

  it('preview mode simulates without network', async () => {
    const h = makeHost({ site: { mode: 'preview', buildId: 'preview' } });
    expect(await invoke(h, 'webster.follow', {})).toEqual({ ok: true, simulated: true, data: { following: true } });
    expect(await invoke(h, 'webster.react', { kind: 'like' })).toMatchObject({ simulated: true, data: { kind: 'like', active: true } });
    expect(await invoke(h, 'webster.react', { kind: 'like' })).toMatchObject({ data: { active: false } });
    expect(await invoke(h, 'webster.cart.add', { productId: PRODUCT, quantity: 2 })).toMatchObject({ data: { quantity: 2, itemCount: 2 } });
    expect(stub.requests).toHaveLength(0);
    expect(h.calls.filter((c) => c[0] === 'onSimulated')).toHaveLength(4);
  });

  it('embed mode hands auth-requiring and sheet actions off to a new tab', async () => {
    const h = makeHost({ site: { mode: 'embed' } });
    for (const a of ['webster.follow', 'webster.comment.open', 'webster.guestbook.open', 'webster.checkout'] as const) {
      expect(await h.host.invoke(a, {} as never, gesture())).toMatchObject({ ok: false, code: 'handoff' });
    }
    expect(h.calls.filter((c) => c[0] === 'openHandoff').map((c) => c[1])).toContain(`https://webster.test/s/${SITE}?intent=webster.follow`);
    expect(stub.requests).toHaveLength(0);
  });
});

describe('openUrl / share / copy / toast / assetUrl', () => {
  it('URL policy: allow-list, userinfo, length, webster: URLs', () => {
    expect(checkUrl('javascript:alert(1)', 'https://webster.test')).toMatchObject({ ok: false, reason: 'scheme' });
    expect(checkUrl('data:text/html,x', 'https://webster.test')).toMatchObject({ ok: false });
    expect(checkUrl('https://user:pw@evil.com/', 'https://webster.test')).toMatchObject({ ok: false, reason: 'userinfo' });
    expect(checkUrl(`https://a.com/${'x'.repeat(2048)}`, 'https://webster.test')).toMatchObject({ ok: false, reason: 'length' });
    const w = checkUrl(`webster:/s/${SITE}`, 'https://webster.test');
    expect(w.ok && w.webster && w.url.href).toBe(`https://webster.test/s/${SITE}`);
    expect(routeWebsterPath(`/s/${SITE}/about`)).toEqual({ kind: 'site', siteId: SITE, pageSlug: 'about' });
    expect(routeWebsterPath('/explore')).toEqual({ kind: 'path', path: '/explore' });
    expect(registrableDomain('www.shop.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('a.b.example.com')).toBe('example.com');
  });

  it('URL policy (A10 S2): a webster: URL never resolves off the WEBSTER origin', () => {
    // `/\host` and `//host` become protocol-relative when resolved against the primary origin.
    for (const u of ['webster:/\\evil.example/x', 'webster:////evil.example/x', 'webster://evil.example/x', 'webster:\\\\evil.example', 'webster:/%5Cevil.example']) {
      const c = checkUrl(u, 'https://webster.test');
      if (c.ok) {
        expect(c.url.origin, u).toBe('https://webster.test');
        expect(c.webster, u).toBe(true);
      }
    }
    // `webster` is only set for the WEBSTER origins
    for (const u of ['https://webster.test.evil.example/', 'http://webster.test:8080/', 'https://evil.example/https://webster.test/']) {
      const c = checkUrl(u, 'https://webster.test');
      expect(c.ok && c.webster, u).toBe(false);
    }
    // whitespace / control-character obfuscations of dangerous schemes are refused
    for (const u of [' javascript:alert(1)', 'java\tscript:alert(1)', 'javascript\n:alert(1)', '\u0000javascript:alert(1)', 'vbscript:x', 'data:,x', 'file:///etc/passwd']) {
      expect(checkUrl(u, 'https://webster.test').ok, JSON.stringify(u)).toBe(false);
    }
  });

  it('URL policy (A10 S2 review): a WEBSTER URL whose path normalises to //host never yields a protocol-relative path', async () => {
    // Dot segments and backslashes are normalised only when the path is resolved, after the raw `//` check:
    // `webster:/.\/evil.example/x` → https://webster.test//evil.example/x, whose pathname used as a relative URL
    // (`<Link href>`, `router.push`) is protocol-relative to evil.example.
    const tricks = [
      'webster:/.\\/evil.example/x',
      'webster:/a/..\\/evil.example/x',
      'webster:/./%2F/evil.example',
      'webster:/.//evil.example/x',
      'webster:/a/..//evil.example/x',
      'https://webster.test//evil.example/x',
      'https://webster.test/.\\/evil.example/x',
      'https://webster.test/\\\\evil.example/x',
      'http://webster.test:8080//evil.example',
    ];
    for (const u of tricks) {
      const c = checkUrl(u, 'https://webster.test', ['http://webster.test:8080']);
      if (c.ok && c.webster) {
        expect(c.url.origin, u).toMatch(/^https?:\/\/webster\.test/);
        expect(c.url.pathname, u).not.toMatch(/^\/[/\\]/);
        expect(new URL(c.url.pathname + c.url.search, 'https://webster.test').origin, u).toBe('https://webster.test');
      }
      const h = makeHost();
      await h.host.openUrl(u, { external: false });
      for (const [kind, arg] of h.calls) {
        if (kind !== 'navigate') continue;
        const t = arg as { kind: string; path?: string };
        if (t.kind === 'path') expect(new URL(t.path!, 'https://webster.test').origin, `${u} → ${t.path}`).toBe('https://webster.test');
      }
    }
    // the path router and the app-side path builder never emit a protocol-relative path either
    for (const p of ['//evil.example/x', '/\\evil.example', '///evil.example', '\\\\evil.example']) {
      const t = routeWebsterPath(p);
      expect(t.kind).toBe('path');
      expect(new URL((t as { path: string }).path, 'https://webster.test').origin, p).toBe('https://webster.test');
      expect(new URL(navigationPath({ kind: 'path', path: p }), 'https://webster.test').origin, p).toBe('https://webster.test');
    }
    expect(navigationPath({ kind: 'path', path: '/explore?q=1' })).toBe('/explore?q=1');
    expect(navigationPath({ kind: 'path', path: 'explore' })).toBe('/');
    expect(navigationPath({ kind: 'site', siteId: SITE, pageSlug: 'about' })).toBe(`/s/${SITE}/about`);
  });

  it('openUrl: blocked schemes, in-app routing for WEBSTER URLs, interstitial for the rest', async () => {
    const h = makeHost();
    expect(await h.host.openUrl('javascript:void 0', { external: true })).toMatchObject({ ok: false, code: 'blocked' });
    expect(await h.host.openUrl(`https://webster.test/st/${fakeId('sto_', 1)}`, { external: false })).toEqual({ ok: true, data: { opened: true } });
    expect(h.calls.find((c) => c[0] === 'navigate')?.[1]).toEqual({ kind: 'story', storyId: fakeId('sto_', 1) });
    expect(await h.host.openUrl('http://shop.example.com/a', { external: true })).toEqual({ ok: true, data: { opened: true } });
    expect(h.calls.find((c) => c[0] === 'confirmExternalUrl')?.[1]).toMatchObject({ host: 'shop.example.com', registrableDomain: 'example.com', insecure: true });
    expect(h.calls.find((c) => c[0] === 'openExternal')?.[1]).toBe('http://shop.example.com/a');
    const no = makeHost({ ui: { confirmExternalUrl: async () => false } });
    expect(await no.host.openUrl('https://example.com/', { external: true })).toEqual({ ok: true, data: { opened: false } });
    expect(no.calls.some((c) => c[0] === 'openExternal')).toBe(false);
  });

  it('openUrl never drives the host app out of the content surfaces (A10, ADR-0835)', async () => {
    // A site may link to other sites, stories, profiles and public browse pages, but not navigate the viewer's app
    // into account, settings, Studio, messaging, auth or other service pages.
    const h = makeHost();
    for (const u of [
      'webster:/settings/account',
      'webster:/settings/privacy',
      'webster:/studio',
      `webster:/studio/${SITE}`,
      'webster:/messages/new?to=usr_x&body=hi',
      'webster:/login?next=/settings',
      'webster:/register',
      'webster:/logout',
      'webster:/l?u=https://evil.example/',
      'webster:/orders',
      'webster:/cart',
      'webster:/marketplace/sell',
      'webster:/stories/new',
      'webster:/api/v1/users/me',
      'webster:/embed/s/x',
      'https://webster.test/settings/account',
      'https://webster.test/studio',
      'webster:/s/../settings',
      'webster:/s/%2e%2e/settings',
      'webster://evil.example/settings',
    ]) {
      expect(await h.host.openUrl(u, { external: false }), u).toMatchObject({ ok: false, code: 'blocked' });
    }
    expect(h.calls.filter((c) => c[0] === 'navigate' || c[0] === 'openExternal')).toEqual([]);
    for (const [u, target] of [
      [`webster:/s/${SITE}`, { kind: 'site', siteId: SITE }],
      ['webster:/explore', { kind: 'path', path: '/explore' }],
      ['webster:/explore/tags/design', { kind: 'path', path: '/explore/tags/design' }],
      ['webster:/feed', { kind: 'path', path: '/feed' }],
      ['webster:/h/jane.doe', { kind: 'path', path: '/h/jane.doe' }],
      [`webster:/u/${fakeId('usr_', 2)}/followers`, { kind: 'path', path: `/u/${fakeId('usr_', 2)}/followers` }],
    ] as const) {
      const n = makeHost();
      expect(await n.host.openUrl(u, { external: false }), u).toEqual({ ok: true, data: { opened: true } });
      expect(n.calls.find((c) => c[0] === 'navigate')?.[1], u).toEqual(target);
    }
  });

  it('share resolves canonical URLs and truncates title/text', async () => {
    const h = makeHost({ site: { pageId: 'page1' } });
    await h.host.share({ kind: 'site' }, { title: 't'.repeat(200), text: 'x'.repeat(300) });
    await h.host.share({ kind: 'page' });
    await h.host.share({ kind: 'story', storyId: fakeId('sto_', 5) });
    expect(await h.host.share({ kind: 'url', url: 'http://insecure.example.com' })).toMatchObject({ ok: false, code: 'blocked' });
    const shares = h.calls.filter((c) => c[0] === 'share').map((c) => c[1] as { url: string; title?: string; text?: string });
    expect(shares[0]!.url).toBe(`https://webster.test/s/${SITE}`);
    expect(shares[0]!.title).toHaveLength(120);
    expect(shares[0]!.text).toHaveLength(280);
    expect(shares[1]!.url).toBe(`https://webster.test/s/${SITE}/page-1`);
    expect(shares[2]!.url).toBe(`https://webster.test/st/${fakeId('sto_', 5)}`);
  });

  it('copy writes the clipboard and confirms with a toast; toasts are rate limited (1/s, ≤3 queued)', async () => {
    vi.useFakeTimers();
    try {
      let t = 0;
      const h = makeHost({ extra: { now: () => t } });
      expect(await h.host.copy('hello')).toEqual({ ok: true });
      expect(await h.host.copy('x'.repeat(10_001))).toMatchObject({ ok: false, code: 'invalid_args' });
      for (let i = 0; i < 5; i++) h.host.toast(`m${i}`, { durationMs: 99_999 });
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 5; i++) {
        t += 1000;
        await vi.advanceTimersByTimeAsync(1000);
      }
      const toasts = h.calls.filter((c) => c[0] === 'showToast').map((c) => c[1] as { message: string; durationMs: number });
      expect(toasts.map((x) => x.message)).toEqual(['복사했어요 / Copied', 'm0', 'm1']);
      expect(toasts[1]!.durationMs).toBe(8000);
      expect(h.calls.find((c) => c[0] === 'copyText')?.[1]).toBe('hello');
      h.host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('assetUrl uses the media origin and bucketed widths', () => {
    const h = makeHost();
    const a = { $t: 'asset' as const, ref: fakeId('ast_', 1), kind: 'image' as const, width: 4000, height: 3000 };
    expect(h.host.assetUrl(a, { width: 300, dpr: 2, fit: 'cover' })).toBe(`https://media.webster.test/v1/media/${a.ref}/content?w=640&fit=cover`);
    expect(h.host.assetUrl({ ...a, width: 500 }, { width: 400, dpr: 3 })).toBe(`https://media.webster.test/v1/media/${a.ref}/content?w=500`);
    expect(h.host.assetUrl({ ...a, ref: 'https://evil.com/x.png' })).toBe('');
    expect(h.host.assetUrl({ ...a, ref: 'preview:a.png' })).toBe('');
  });
});
