CREATE TABLE twiggie_commerce.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text,
  password_hash text,
  is_eval_user boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_auth_mode_check CHECK (
    (is_eval_user AND email IS NULL AND password_hash IS NULL)
    OR
    (NOT is_eval_user AND email IS NOT NULL AND password_hash IS NOT NULL)
  )
);

CREATE UNIQUE INDEX users_email_lower_unique_idx
  ON twiggie_commerce.users (lower(email))
  WHERE email IS NOT NULL;

CREATE TABLE twiggie_commerce.user_profiles (
  user_id uuid PRIMARY KEY
    REFERENCES twiggie_commerce.users (id) ON DELETE CASCADE,
  diet text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  city text NOT NULL,
  default_budget_paise bigint NOT NULL CHECK (default_budget_paise >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE twiggie_commerce.user_profile_allergens (
  user_id uuid NOT NULL
    REFERENCES twiggie_commerce.user_profiles (user_id) ON DELETE CASCADE,
  allergen text NOT NULL CHECK (char_length(allergen) BETWEEN 1 AND 64),
  PRIMARY KEY (user_id, allergen)
);

CREATE TABLE twiggie_commerce.user_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL
    REFERENCES twiggie_commerce.user_profiles (user_id) ON DELETE CASCADE,
  address_line text NOT NULL CHECK (char_length(address_line) BETWEEN 5 AND 200),
  city text NOT NULL,
  latitude double precision,
  longitude double precision,
  is_default boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_addresses_coordinate_pair_check CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR
    (
      latitude IS NOT NULL
      AND longitude IS NOT NULL
      AND latitude BETWEEN -90 AND 90
      AND longitude BETWEEN -180 AND 180
    )
  )
);

CREATE UNIQUE INDEX user_addresses_one_default_idx
  ON twiggie_commerce.user_addresses (user_id)
  WHERE is_default;
