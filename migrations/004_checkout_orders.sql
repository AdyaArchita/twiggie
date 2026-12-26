CREATE TABLE twiggie_commerce.checkout_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL
    REFERENCES twiggie_commerce.user_profiles (user_id) ON DELETE CASCADE,
  cart_id uuid NOT NULL
    REFERENCES twiggie_commerce.carts (id) ON DELETE RESTRICT,
  cart_version bigint NOT NULL CHECK (cart_version >= 0),
  default_budget_paise bigint NOT NULL CHECK (default_budget_paise >= 0),
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise >= 0),
  total_paise bigint NOT NULL CHECK (total_paise >= subtotal_paise),
  address_snapshot jsonb NOT NULL
    CHECK (jsonb_typeof(address_snapshot) = 'object'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  budget_approved_at timestamptz,
  budget_approved_total_paise bigint
    CHECK (budget_approved_total_paise >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checkout_previews_budget_approval_pair_check CHECK (
    (budget_approved_at IS NULL AND budget_approved_total_paise IS NULL)
    OR
    (budget_approved_at IS NOT NULL AND budget_approved_total_paise IS NOT NULL)
  )
);

CREATE INDEX checkout_previews_user_created_idx
  ON twiggie_commerce.checkout_previews (user_id, created_at DESC);

CREATE INDEX checkout_previews_expiry_idx
  ON twiggie_commerce.checkout_previews (expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE twiggie_commerce.checkout_preview_items (
  preview_id uuid NOT NULL
    REFERENCES twiggie_commerce.checkout_previews (id) ON DELETE CASCADE,
  dish_id text NOT NULL
    REFERENCES twiggie_commerce.dishes (id) ON DELETE RESTRICT,
  dish_name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  allergens text[] NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  PRIMARY KEY (preview_id, dish_id)
);

CREATE TABLE twiggie_commerce.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL
    REFERENCES twiggie_commerce.user_profiles (user_id) ON DELETE CASCADE,
  cart_id uuid NOT NULL
    REFERENCES twiggie_commerce.carts (id) ON DELETE RESTRICT,
  checkout_preview_id uuid NOT NULL UNIQUE
    REFERENCES twiggie_commerce.checkout_previews (id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL
    CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
  restaurant_id text NOT NULL
    REFERENCES twiggie_commerce.restaurants (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'PLACED'
    CHECK (status IN (
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED'
    )),
  subtotal_paise bigint NOT NULL CHECK (subtotal_paise >= 0),
  total_paise bigint NOT NULL CHECK (total_paise >= subtotal_paise),
  address_snapshot jsonb NOT NULL
    CHECK (jsonb_typeof(address_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_user_idempotency_key_unique UNIQUE (user_id, idempotency_key)
);

CREATE INDEX orders_user_created_idx
  ON twiggie_commerce.orders (user_id, created_at DESC);

CREATE INDEX orders_status_idx
  ON twiggie_commerce.orders (status, updated_at);

CREATE TABLE twiggie_commerce.order_items (
  order_id uuid NOT NULL
    REFERENCES twiggie_commerce.orders (id) ON DELETE CASCADE,
  dish_id text NOT NULL
    REFERENCES twiggie_commerce.dishes (id) ON DELETE RESTRICT,
  dish_name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  allergens text[] NOT NULL,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE twiggie_commerce.order_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL
    REFERENCES twiggie_commerce.orders (id) ON DELETE CASCADE,
  previous_status text
    CHECK (previous_status IS NULL OR previous_status IN (
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED'
    )),
  next_status text NOT NULL CHECK (next_status IN (
    'PLACED',
    'ACCEPTED',
    'PREPARING',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED'
  )),
  actor text NOT NULL CHECK (actor IN ('USER', 'RESTAURANT', 'SIMULATOR')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_status_events_order_created_idx
  ON twiggie_commerce.order_status_events (order_id, created_at, id);
