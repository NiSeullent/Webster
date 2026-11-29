# ADR 0750 — Business module: commerce implementation choices

- Status: Accepted
- Date: 2026-11-29
- Owner: A09
- Spec: server-modules.md §2.18, §6; runtime.md §7.6, R-7.7; data-model.md §4.11, §8; openapi.yaml (business tag)

## Decisions

1. **upsertMyBusiness** creates or updates the caller's single business. On update, members absent from the body keep
   their value (on create they get the defaults: `Asia/Seoul`, `KRW`, `active`, orders/bookings off); explicit `null`
   clears nullable members. A full replace would make every client re-send hours/address to toggle `accepts_orders`.
   `site_id` must be one of the caller's own live sites (400 otherwise).
2. **Visibility.** A business (and its active products/services) is visible when `policy.CanViewProfile(owner)` is not
   `ProfileNone` (blocked or inactive owner → 404) and the business is not `closed`. Drafts/archived items are owner-only
   (403 for `listProducts?status=draft` by others, 404 for a single item). Every commerce write also passes
   `policy.CanTransact(seller)`.
3. **R-7.7 for platform actions.** `addCartItem`, `checkout`, `requestBooking` and `createInquiry` accept `via_site_id`;
   when present, the site's owner must own the product's/service's business, otherwise **403 forbidden** (an unknown
   site is 400). Without `via_site_id` (service UI) the business is derived from the product/service.
4. **Checkout is one transaction**: lock the open cart, re-price every line from the catalog (variant price/stock when a
   variant is chosen), reserve stock with `UPDATE … WHERE stock >= qty`, insert order + items, mark the cart
   `checked_out`, then `Payments.Charge` (payments row + adapter call). A provider **decline rolls everything back** and
   answers 422 `payment_failed` (the cart stays open, no stock is held, nothing is recorded); `succeeded` marks the order
   `paid`; `requires_action` keeps it `pending_payment` with `payment.next_action` and is completed by the webhook.
   Idempotency is two-layered: the platform replay store (`RequireIdempotencyKey`) and `orders.idempotency_key` (a
   retry after the replay window returns the original order).
5. **Order lifecycle.** Seller: `paid → fulfilled`; `pending_payment → cancelled` (stock released, payment cancelled);
   `paid|fulfilled → refunded` and `paid → cancelled` both refund through the adapter (status `refunded`; stock is
   released when the order was not fulfilled). Buyer: `pending_payment → cancelled`. Anything else is 409 `conflict`.
   Job `business.cancel_stale_orders` (every 5 min) cancels unpaid orders older than 30 minutes.
6. **Webhooks** (`paymentWebhook`): the path provider must be the configured adapter (404 otherwise); a bad signature
   is 403 and audited (`payment.webhook_rejected`); `payment_webhook_events` de-duplicates by provider event id; the
   payment, then its order (`paid`, `failed` + stock release, `refunded`) follow; `webster.business.payment_updated` is
   emitted for every change (the marketplace completes acquisitions from it).
7. **Availability.** `services.availability` = `{"mon":[{"start":"10:00","end":"17:00"}],…,"exceptions":[{"date",
   "closed":true}]}` in the business time zone; slots start at each interval start every `duration_minutes` and must end
   inside it. `remaining = capacity − confirmed bookings at that start`. A requested slot must be one of these slots with
   `remaining > 0` (422 `slot_unavailable`); confirming re-checks the capacity. Requests without a slot ("please
   propose a time") are allowed.
8. **getPayment** is visible to the order's buyer and seller, or — for marketplace payments — to the acquisition's buyer
   and seller through `business.AcquisitionParties` (provided by the marketplace; consumer-declared interface).
9. `BusinessSummary.logo` is the owner's avatar (there is no business logo column).
10. **Catalog sync.** Sites reference products and services by id (`BuyButton(productId:)`, `BookingButton(serviceId:)`).
    The owner's catalog is written into the site source as marked data-slot fills (`// webster:catalog products` …
    `// webster:end products`), by the web dashboard (`@webster/templates` `syncCatalog`) and by the seeder
    (`catalogsync.go`); both are pinned to `packages/templates/test/fixtures/catalog-block.wview`. The server never edits
    sources on its own: the owner publishes (sandbox compile).
11. **Seeding** (`kernel.Seeder`) publishes `/samples` through the **real HTTP API in-process** (the module keeps its
    `*httpx.Router`, mounts it on a chi mux with `RequestMeta` + `Authenticate`, and issues sessions for the seeded users
    with `auth.Accounts.IssueSession`), so sites go through createSite → files → saveVersion → publish → sandboxed compile
    exactly like a user's. No module SQL touches foreign tables. Idempotent by slug, business, product count and listing
    title.

## Consequences

The business module needs no new migration (0011 suffices). Real providers implement `adapters/payment.Provider`; the
fake one drives tests and demos (declines amounts ending in 99).
