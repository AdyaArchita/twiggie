import { isRestaurantOpenNow } from "./catalog-service.js";

const maximumQuantity = 99;

export class CartServiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalidRequest(message) {
  return new CartServiceError(400, "invalid_request", message);
}

function requireObject(value, field) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalidRequest(`${field} must be an object.`);
  }
}

function validateFields(input, allowed, required, field) {
  requireObject(input, field);
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw invalidRequest(`${field} contains an unsupported field.`);
  }
  if (required.some((key) => !Object.hasOwn(input, key))) {
    throw invalidRequest(`${field} is missing a required field.`);
  }
}

function validateDishId(dishId) {
  if (typeof dishId !== "string" || dishId.trim().length === 0 || dishId.length > 64) {
    throw invalidRequest("dish_id must be a non-empty string of at most 64 characters.");
  }
  return dishId.trim();
}

function validateQuantity(quantity, { defaultValue = null } = {}) {
  if (quantity === undefined && defaultValue !== null) {
    return defaultValue;
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maximumQuantity) {
    throw invalidRequest(`quantity must be a whole number between 1 and ${maximumQuantity}.`);
  }
  return quantity;
}

function asSafeInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new Error(`Stored ${field} is outside the safe integer range.`);
  }
  return number;
}

async function withTransaction(pool, action, { readOnly = false } = {}) {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query(
      readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    transactionStarted = true;
    const result = await action(client);
    await client.query("COMMIT");
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Cart transaction failed and could not be rolled back.",
        );
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function readProfile(client, userId, { lock = false } = {}) {
  const profileResult = await client.query(
    `SELECT diet, city, default_budget_paise
     FROM twiggie_commerce.user_profiles
     WHERE user_id = $1${lock ? " FOR UPDATE" : ""}`,
    [userId],
  );
  const profile = profileResult.rows[0];
  if (!profile) {
    throw new CartServiceError(404, "profile_not_found", "Profile was not found.");
  }

  const allergenResult = await client.query(
    `SELECT allergen
     FROM twiggie_commerce.user_profile_allergens
     WHERE user_id = $1
     ORDER BY allergen`,
    [userId],
  );
  return {
    diet: profile.diet,
    city: profile.city,
    default_budget_paise: asSafeInteger(
      profile.default_budget_paise,
      "default budget",
    ),
    allergens: allergenResult.rows.map((row) => row.allergen),
  };
}

async function readActiveCart(client, userId, timestamp) {
  const result = await client.query(
    `SELECT c.id AS cart_id, c.restaurant_id, c.version,
            r.name AS restaurant_name, r.is_open, r.open_hours,
            ci.dish_id, ci.quantity,
            ci.unit_price_paise AS added_price_paise,
            d.name AS dish_name, d.veg_type, d.jain_friendly, d.allergens,
            d.price_paise AS current_price_paise
     FROM twiggie_commerce.carts AS c
     LEFT JOIN twiggie_commerce.restaurants AS r ON r.id = c.restaurant_id
     LEFT JOIN twiggie_commerce.cart_items AS ci ON ci.cart_id = c.id
     LEFT JOIN twiggie_commerce.dishes AS d ON d.id = ci.dish_id
     WHERE c.user_id = $1 AND c.status = 'ACTIVE'
     ORDER BY ci.dish_id`,
    [userId],
  );
  const first = result.rows[0];
  if (!first) {
    return { cart: null, items: [], subtotal_paise: 0 };
  }

  const items = result.rows
    .filter((row) => row.dish_id !== null)
    .map((row) => {
      const pricePaise = asSafeInteger(row.current_price_paise, "dish price");
      const addedPricePaise = asSafeInteger(row.added_price_paise, "cart price");
      const quantity = Number(row.quantity);
      const lineTotal = pricePaise * quantity;
      if (!Number.isSafeInteger(lineTotal)) {
        throw new Error("Cart line total is outside the safe integer range.");
      }
      return {
        dish_id: row.dish_id,
        name: row.dish_name,
        quantity,
        unit_price_paise: pricePaise,
        added_price_paise: addedPricePaise,
        price_changed: pricePaise !== addedPricePaise,
        line_total_paise: lineTotal,
        veg_type: row.veg_type,
        jain_friendly: row.jain_friendly,
        allergens: row.allergens,
      };
    });
  const subtotal = items.reduce((total, item) => total + item.line_total_paise, 0);
  if (!Number.isSafeInteger(subtotal)) {
    throw new Error("Cart subtotal is outside the safe integer range.");
  }

  return {
    cart: {
      id: first.cart_id,
      restaurant_id: first.restaurant_id,
      restaurant_name: first.restaurant_name,
      version: asSafeInteger(first.version, "cart version"),
      is_open_now: first.restaurant_id === null
        ? null
        : isRestaurantOpenNow(first, timestamp),
    },
    items,
    subtotal_paise: subtotal,
  };
}

async function findDish(client, dishId) {
  const result = await client.query(
    `SELECT d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly,
            d.allergens, d.price_paise,
            r.city AS restaurant_city, r.is_open, r.open_hours
     FROM twiggie_commerce.dishes AS d
     JOIN twiggie_commerce.restaurants AS r ON r.id = d.restaurant_id
     WHERE d.id = $1`,
    [dishId],
  );
  const dish = result.rows[0];
  if (!dish) {
    throw new CartServiceError(404, "dish_not_found", "Dish was not found.");
  }
  return dish;
}

export function validateDishForProfile(profile, dish, now) {
  if (dish.restaurant_city !== profile.city) {
    throw new CartServiceError(
      409,
      "restaurant_outside_profile_city",
      "This restaurant is outside your profile city.",
    );
  }
  if (!isRestaurantOpenNow(dish, now)) {
    throw new CartServiceError(
      409,
      "restaurant_closed",
      "This restaurant is currently closed.",
    );
  }
  const dietAllowsDish = profile.diet === "nonveg"
    || (profile.diet === "eggetarian" && ["veg", "egg"].includes(dish.veg_type))
    || (
      profile.diet === "jain"
      && dish.veg_type === "veg"
      && dish.jain_friendly
    )
    || (profile.diet === "veg" && dish.veg_type === "veg");
  if (!dietAllowsDish) {
    throw new CartServiceError(
      409,
      "diet_restriction",
      "This dish does not match your dietary profile.",
    );
  }
  if (!Array.isArray(dish.allergens) || dish.allergens.length === 0) {
    throw new CartServiceError(
      409,
      "unknown_allergens",
      "This dish has no allergen information and cannot be added safely.",
    );
  }
  if (profile.allergens.some((allergen) => dish.allergens.includes(allergen))) {
    throw new CartServiceError(
      409,
      "allergen_conflict",
      "This dish contains an allergen in your profile.",
    );
  }
}

async function findActiveCart(client, userId) {
  const result = await client.query(
    `SELECT id, restaurant_id, version
     FROM twiggie_commerce.carts
     WHERE user_id = $1 AND status = 'ACTIVE'
     FOR UPDATE`,
    [userId],
  );
  return result.rows[0] ?? null;
}

async function getCartLine(client, cartId, dishId) {
  const result = await client.query(
    `SELECT quantity, unit_price_paise
     FROM twiggie_commerce.cart_items
     WHERE cart_id = $1 AND dish_id = $2
     FOR UPDATE`,
    [cartId, dishId],
  );
  return result.rows[0] ?? null;
}

function ensureCurrentPrice(line, dish) {
  if (
    line
    && asSafeInteger(line.unit_price_paise, "cart price")
      !== asSafeInteger(dish.price_paise, "dish price")
  ) {
    throw new CartServiceError(
      409,
      "price_changed",
      "The dish price changed; remove it and add it again to accept the current price.",
    );
  }
}

async function updateCartVersion(client, cartId, userId, restaurantId) {
  await client.query(
    `UPDATE twiggie_commerce.carts
     SET restaurant_id = $3, version = version + 1, updated_at = now()
     WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
    [cartId, userId, restaurantId],
  );
}

export function createCartService({ pool, now = () => new Date() }) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("A cart database pool is required.");
  }

  return {
    async getCart(userId) {
      return withTransaction(pool, async (client) => {
        await readProfile(client, userId);
        return readActiveCart(client, userId, now());
      }, { readOnly: true });
    },

    async addItem(userId, input) {
      validateFields(input, ["dish_id", "quantity"], ["dish_id"], "cart item");
      const dishId = validateDishId(input.dish_id);
      const quantity = validateQuantity(input.quantity, { defaultValue: 1 });

      return withTransaction(pool, async (client) => {
        const profile = await readProfile(client, userId, { lock: true });
        const dish = await findDish(client, dishId);
        validateDishForProfile(profile, dish, now());

        let cart = await findActiveCart(client, userId);
        if (!cart) {
          const created = await client.query(
            `INSERT INTO twiggie_commerce.carts (user_id, restaurant_id)
             VALUES ($1, $2)
             RETURNING id, restaurant_id, version`,
            [userId, dish.restaurant_id],
          );
          cart = created.rows[0];
        } else if (
          cart.restaurant_id !== null
          && cart.restaurant_id !== dish.restaurant_id
        ) {
          throw new CartServiceError(
            409,
            "mixed_restaurants",
            "A cart can contain dishes from only one restaurant. Clear the cart before choosing another restaurant.",
          );
        }

        const existingLine = await getCartLine(client, cart.id, dishId);
        ensureCurrentPrice(existingLine, dish);
        const nextQuantity = (existingLine?.quantity ?? 0) + quantity;
        if (nextQuantity > maximumQuantity) {
          throw invalidRequest(`A dish quantity cannot exceed ${maximumQuantity}.`);
        }

        if (existingLine) {
          await client.query(
            `UPDATE twiggie_commerce.cart_items
             SET quantity = $3, updated_at = now()
             WHERE cart_id = $1 AND dish_id = $2`,
            [cart.id, dishId, nextQuantity],
          );
        } else {
          await client.query(
            `INSERT INTO twiggie_commerce.cart_items
              (cart_id, dish_id, quantity, unit_price_paise)
             VALUES ($1, $2, $3, $4)`,
            [cart.id, dishId, quantity, dish.price_paise],
          );
        }

        await updateCartVersion(client, cart.id, userId, dish.restaurant_id);
        return readActiveCart(client, userId, now());
      });
    },

    async setQuantity(userId, dishIdInput, input) {
      validateFields(input, ["quantity"], ["quantity"], "cart item");
      const dishId = validateDishId(dishIdInput);
      const quantity = validateQuantity(input.quantity);

      return withTransaction(pool, async (client) => {
        const profile = await readProfile(client, userId, { lock: true });
        const cart = await findActiveCart(client, userId);
        if (!cart) {
          throw new CartServiceError(404, "cart_item_not_found", "Cart item was not found.");
        }
        const line = await getCartLine(client, cart.id, dishId);
        if (!line) {
          throw new CartServiceError(404, "cart_item_not_found", "Cart item was not found.");
        }
        const dish = await findDish(client, dishId);
        validateDishForProfile(profile, dish, now());
        ensureCurrentPrice(line, dish);

        await client.query(
          `UPDATE twiggie_commerce.cart_items
           SET quantity = $3, updated_at = now()
           WHERE cart_id = $1 AND dish_id = $2`,
          [cart.id, dishId, quantity],
        );
        await updateCartVersion(client, cart.id, userId, cart.restaurant_id);
        return readActiveCart(client, userId, now());
      });
    },

    async removeItem(userId, dishIdInput) {
      const dishId = validateDishId(dishIdInput);
      return withTransaction(pool, async (client) => {
        await readProfile(client, userId, { lock: true });
        const cart = await findActiveCart(client, userId);
        if (!cart) {
          throw new CartServiceError(404, "cart_item_not_found", "Cart item was not found.");
        }
        const deleted = await client.query(
          `DELETE FROM twiggie_commerce.cart_items
           WHERE cart_id = $1 AND dish_id = $2`,
          [cart.id, dishId],
        );
        if (deleted.rowCount === 0) {
          throw new CartServiceError(404, "cart_item_not_found", "Cart item was not found.");
        }
        const count = await client.query(
          "SELECT count(*)::integer AS item_count FROM twiggie_commerce.cart_items WHERE cart_id = $1",
          [cart.id],
        );
        const restaurantId = count.rows[0].item_count === 0 ? null : cart.restaurant_id;
        await updateCartVersion(client, cart.id, userId, restaurantId);
        return readActiveCart(client, userId, now());
      });
    },

    async clearCart(userId) {
      return withTransaction(pool, async (client) => {
        await readProfile(client, userId, { lock: true });
        const cart = await findActiveCart(client, userId);
        if (!cart) {
          return { cart: null, items: [], subtotal_paise: 0 };
        }
        await client.query(
          "DELETE FROM twiggie_commerce.cart_items WHERE cart_id = $1",
          [cart.id],
        );
        await updateCartVersion(client, cart.id, userId, null);
        return readActiveCart(client, userId, now());
      });
    },
  };
}
