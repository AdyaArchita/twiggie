CREATE TABLE twiggie_commerce.carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL
    REFERENCES twiggie_commerce.user_profiles (user_id) ON DELETE CASCADE,
  restaurant_id text
    REFERENCES twiggie_commerce.restaurants (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'CHECKED_OUT', 'ABANDONED')),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX carts_one_active_per_user_idx
  ON twiggie_commerce.carts (user_id)
  WHERE status = 'ACTIVE';

CREATE TABLE twiggie_commerce.cart_items (
  cart_id uuid NOT NULL
    REFERENCES twiggie_commerce.carts (id) ON DELETE CASCADE,
  dish_id text NOT NULL
    REFERENCES twiggie_commerce.dishes (id) ON DELETE RESTRICT,
  quantity smallint NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  unit_price_paise bigint NOT NULL CHECK (unit_price_paise > 0),
  added_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cart_id, dish_id)
);

CREATE INDEX cart_items_dish_id_idx
  ON twiggie_commerce.cart_items (dish_id);
