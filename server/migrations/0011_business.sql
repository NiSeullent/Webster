-- 0011_business.sql — businesses, catalog, inquiries, bookings, carts, orders, payments
-- Owner: A09 (business). Spec: docs/spec/data-model.md §4.11
--
-- Money is integer minor units (KRW has 0 decimals, USD 2) + ISO 4217 currency.
-- Orders and payments are commercial records retained after account deletion (legal
-- retention, 5 years): buyer/seller references become NULL and the snapshot columns keep
-- the minimum needed for accounting. Payment providers are adapters (noop/log by default).

CREATE TABLE businesses (
  id               text PRIMARY KEY CHECK (wid_valid(id, 'biz_')),
  owner_id         text NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  site_id          text REFERENCES sites (id) ON DELETE SET NULL,
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  category         text NOT NULL CHECK (category ~ '^[a-z][a-z0-9_]{1,31}$'),
  description      text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  phone            text CHECK (phone ~ '^\+?[0-9 ()-]{6,20}$'),
  email            citext CHECK (email LIKE '%_@_%'),
  -- {"line1","line2","city","region","postalCode","country"}
  address          jsonb CHECK (jsonb_typeof(address) = 'object'),
  -- Weekly opening hours: {"mon":[{"open":"09:00","close":"18:00"}], …}
  hours            jsonb CHECK (jsonb_typeof(hours) = 'object'),
  timezone         text NOT NULL DEFAULT 'Asia/Seoul',
  currency         text NOT NULL DEFAULT 'KRW' CHECK (currency ~ '^[A-Z]{3}$'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  accepts_orders   boolean NOT NULL DEFAULT false,
  accepts_bookings boolean NOT NULL DEFAULT false,
  payment_provider text NOT NULL DEFAULT 'noop' CHECK (payment_provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  -- Opaque merchant/account reference at the provider (never a secret).
  payment_account_ref text CHECK (length(payment_account_ref) <= 128),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX businesses_name_trgm ON businesses USING gin (name gin_trgm_ops);
CREATE INDEX businesses_category ON businesses (category) WHERE status = 'active';
CREATE TRIGGER businesses_touch BEFORE UPDATE ON businesses FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE products (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'prd_')),
  business_id  text NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  price_amount bigint NOT NULL CHECK (price_amount >= 0),
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- NULL = unlimited stock.
  stock        integer CHECK (stock >= 0),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  -- Ordered asset ids (scope 'public', purpose 'product'), max 10.
  image_ids    text[] NOT NULL DEFAULT '{}' CHECK (cardinality(image_ids) <= 10),
  position     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_business ON products (business_id, position, id) WHERE status <> 'archived';
CREATE INDEX products_title_trgm ON products USING gin (title gin_trgm_ops) WHERE status = 'active';
CREATE TRIGGER products_touch BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE product_variants (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'prv_')),
  product_id   text NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  sku          text CHECK (length(sku) <= 64),
  -- NULL = product price.
  price_amount bigint CHECK (price_amount >= 0),
  stock        integer CHECK (stock >= 0),
  position     integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true
);
CREATE INDEX product_variants_product ON product_variants (product_id, position);

CREATE TABLE services (
  id               text PRIMARY KEY CHECK (wid_valid(id, 'svc_')),
  business_id      text NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  title            text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description      text NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  price_amount     bigint CHECK (price_amount >= 0),
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Concurrent bookings allowed per slot.
  capacity         integer NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 1000),
  -- Weekly availability rules {"mon":[{"start":"10:00","end":"17:00"}],…,"exceptions":[…]}
  availability     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(availability) = 'object'),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  image_ids        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(image_ids) <= 10),
  position         integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX services_business ON services (business_id, position, id) WHERE status <> 'archived';
CREATE INDEX services_title_trgm ON services USING gin (title gin_trgm_ops) WHERE status = 'active';
CREATE TRIGGER services_touch BEFORE UPDATE ON services FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE inquiries (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'inq_')),
  business_id  text NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  user_id      text REFERENCES users (id) ON DELETE SET NULL,
  product_id   text REFERENCES products (id) ON DELETE SET NULL,
  service_id   text REFERENCES services (id) ON DELETE SET NULL,
  via_site_id  text CHECK (via_site_id IS NULL OR wid_valid(via_site_id, 'sit_')),
  subject      text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 120),
  body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  -- Optional contact the inquirer chose to share: {"email"?, "phone"?}
  contact      jsonb CHECK (jsonb_typeof(contact) = 'object'),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  -- The DM conversation opened to answer it, if any.
  conversation_id text REFERENCES conversations (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inquiries_business ON inquiries (business_id, status, created_at DESC);
CREATE INDEX inquiries_user ON inquiries (user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE TRIGGER inquiries_touch BEFORE UPDATE ON inquiries FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE booking_requests (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'bkr_')),
  business_id  text NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  service_id   text NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  user_id      text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- NULL slot = "please propose a time".
  slot_start   timestamptz,
  slot_end     timestamptz,
  note         text CHECK (length(note) <= 500),
  status       text NOT NULL DEFAULT 'requested'
               CHECK (status IN ('requested', 'confirmed', 'declined', 'cancelled', 'completed', 'no_show')),
  owner_note   text CHECK (length(owner_note) <= 500),
  via_site_id  text CHECK (via_site_id IS NULL OR wid_valid(via_site_id, 'sit_')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CHECK ((slot_start IS NULL) = (slot_end IS NULL)),
  CHECK (slot_end IS NULL OR slot_end > slot_start)
);
CREATE UNIQUE INDEX booking_requests_no_dup ON booking_requests (service_id, user_id, slot_start)
  WHERE status IN ('requested', 'confirmed') AND slot_start IS NOT NULL;
CREATE INDEX booking_requests_business ON booking_requests (business_id, status, slot_start);
CREATE INDEX booking_requests_service_slot ON booking_requests (service_id, slot_start) WHERE status = 'confirmed';
CREATE INDEX booking_requests_user ON booking_requests (user_id, created_at DESC);
CREATE TRIGGER booking_requests_touch BEFORE UPDATE ON booking_requests FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- One open cart per (user, business); checkout is per business.
CREATE TABLE carts (
  id          text PRIMARY KEY CHECK (wid_valid(id, 'crt_')),
  user_id     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  business_id text NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'checked_out', 'abandoned')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX carts_open ON carts (user_id, business_id) WHERE status = 'open';
CREATE INDEX carts_user ON carts (user_id, updated_at DESC);
CREATE TRIGGER carts_touch BEFORE UPDATE ON carts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE cart_items (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cart_id    text NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  variant_id text REFERENCES product_variants (id) ON DELETE CASCADE,
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  -- Price seen when added (display only; checkout re-prices from the catalog).
  unit_price bigint NOT NULL CHECK (unit_price >= 0),
  via_site_id text CHECK (via_site_id IS NULL OR wid_valid(via_site_id, 'sit_')),
  added_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX cart_items_line ON cart_items (cart_id, product_id, (coalesce(variant_id, '')));

CREATE TABLE orders (
  id              text PRIMARY KEY CHECK (wid_valid(id, 'ord_')),
  business_id     text REFERENCES businesses (id) ON DELETE SET NULL,
  buyer_id        text REFERENCES users (id) ON DELETE SET NULL,
  cart_id         text REFERENCES carts (id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'pending_payment'
                  CHECK (status IN ('pending_payment', 'paid', 'fulfilled', 'cancelled', 'refunded', 'failed')),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal_amount bigint NOT NULL CHECK (subtotal_amount >= 0),
  shipping_amount bigint NOT NULL DEFAULT 0 CHECK (shipping_amount >= 0),
  total_amount    bigint NOT NULL CHECK (total_amount >= 0),
  -- Snapshots retained for accounting: {"name": …} / {"name","email","phone"}.
  seller_snapshot jsonb NOT NULL CHECK (jsonb_typeof(seller_snapshot) = 'object'),
  buyer_snapshot  jsonb NOT NULL CHECK (jsonb_typeof(buyer_snapshot) = 'object'),
  shipping        jsonb CHECK (jsonb_typeof(shipping) = 'object'),
  buyer_note      text CHECK (length(buyer_note) <= 500),
  idempotency_key text CHECK (length(idempotency_key) <= 128),
  placed_at       timestamptz NOT NULL DEFAULT now(),
  paid_at         timestamptz,
  fulfilled_at    timestamptz,
  cancelled_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (total_amount = subtotal_amount + shipping_amount)
);
CREATE UNIQUE INDEX orders_idempotency ON orders (buyer_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX orders_buyer ON orders (buyer_id, placed_at DESC, id) WHERE buyer_id IS NOT NULL;
CREATE INDEX orders_business ON orders (business_id, status, placed_at DESC) WHERE business_id IS NOT NULL;
CREATE INDEX orders_stale ON orders (placed_at) WHERE status = 'pending_payment';
CREATE TRIGGER orders_touch BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE order_items (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    text NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id  text REFERENCES products (id) ON DELETE SET NULL,
  variant_id  text REFERENCES product_variants (id) ON DELETE SET NULL,
  title       text NOT NULL CHECK (length(title) <= 200),
  unit_price  bigint NOT NULL CHECK (unit_price >= 0),
  quantity    integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  line_total  bigint NOT NULL CHECK (line_total = unit_price * quantity)
);
CREATE INDEX order_items_order ON order_items (order_id);
CREATE INDEX order_items_product ON order_items (product_id) WHERE product_id IS NOT NULL;

CREATE TABLE payments (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'pay_')),
  -- Exactly one of order_id / acquisition_id (marketplace, FK added in 0012).
  order_id     text REFERENCES orders (id) ON DELETE CASCADE,
  acquisition_id text,
  provider     text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  -- Provider-side id (payment intent / transaction key), set once known.
  provider_ref text CHECK (length(provider_ref) <= 200),
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'requires_action', 'succeeded', 'failed', 'cancelled', 'refunded')),
  amount       bigint NOT NULL CHECK (amount >= 0),
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- Next client step from the adapter: {"type":"redirect","url":"…"} | {"type":"none"}.
  next_action  jsonb CHECK (jsonb_typeof(next_action) = 'object'),
  failure_code text CHECK (length(failure_code) <= 64),
  -- Sanitised adapter payload (no card data, no secrets).
  provider_data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(provider_data) = 'object'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((order_id IS NULL) <> (acquisition_id IS NULL))
);
CREATE UNIQUE INDEX payments_provider_ref ON payments (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX payments_order ON payments (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX payments_acquisition ON payments (acquisition_id) WHERE acquisition_id IS NOT NULL;
CREATE TRIGGER payments_touch BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Provider webhook de-duplication.
CREATE TABLE payment_webhook_events (
  provider    text NOT NULL,
  event_ref   text NOT NULL CHECK (length(event_ref) <= 200),
  payment_id  text REFERENCES payments (id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_ref)
);
