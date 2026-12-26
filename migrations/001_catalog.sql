CREATE TABLE twiggie_commerce.restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  description text NOT NULL DEFAULT '',
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  rating numeric(2, 1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours text NOT NULL,
  is_open boolean NOT NULL,
  price_band smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX restaurants_city_idx ON twiggie_commerce.restaurants (city);
CREATE INDEX restaurants_cuisine_idx ON twiggie_commerce.restaurants (cuisine);

CREATE TABLE twiggie_commerce.dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL
    REFERENCES twiggie_commerce.restaurants (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens text[] NOT NULL DEFAULT '{}',
  price_paise bigint NOT NULL CHECK (price_paise > 0),
  prep_minutes integer NOT NULL CHECK (prep_minutes > 0),
  rating numeric(2, 1) NOT NULL CHECK (rating BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX dishes_restaurant_id_idx ON twiggie_commerce.dishes (restaurant_id);
CREATE INDEX dishes_veg_type_idx ON twiggie_commerce.dishes (veg_type);
CREATE INDEX dishes_price_paise_idx ON twiggie_commerce.dishes (price_paise);
CREATE INDEX dishes_allergens_idx ON twiggie_commerce.dishes USING gin (allergens);
