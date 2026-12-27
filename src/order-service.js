import { isRestaurantOpenNow } from "./catalog-service.js";
import { CartServiceError, validateDishForProfile } from "./cart-service.js";

const browserApprovalThresholdPaise = 200_000;
const previewTtlMs = 10 * 60_000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ORDER_STATUS_SCHEDULE = Object.freeze([
  Object.freeze({ status: "PLACED", afterMs: 0 }),
  Object.freeze({ status: "ACCEPTED", afterMs: 5 * 60_000 }),
  Object.freeze({ status: "PREPARING", afterMs: 10 * 60_000 }),
  Object.freeze({ status: "OUT_FOR_DELIVERY", afterMs: 18 * 60_000 }),
  Object.freeze({ status: "DELIVERED", afterMs: 25 * 60_000 }),
]);

export function deriveSimulatedOrderStatus(currentStatus, createdAt, currentTime) {
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") {
    return currentStatus;
  }
  const currentIndex = ORDER_STATUS_SCHEDULE.findIndex((stage) => stage.status === currentStatus);
  if (currentIndex < 0) {
    return currentStatus;
  }
  const elapsedMs = Math.max(0, toDate(currentTime).getTime() - toDate(createdAt).getTime());
  let targetIndex = currentIndex;
  for (let index = currentIndex + 1; index < ORDER_STATUS_SCHEDULE.length; index += 1) {
    if (elapsedMs >= ORDER_STATUS_SCHEDULE[index].afterMs) {
      targetIndex = index;
    }
  }
  return ORDER_STATUS_SCHEDULE[targetIndex].status;
}

async function syncSimulatedOrderStatus(client, userId, orderId, currentTime) {
  const result = await client.query(
    `SELECT status, created_at
     FROM twiggie_commerce.orders
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [orderId, userId],
  );
  const order = result.rows[0];
  if (!order) {
    throw new OrderServiceError(404, "order_not_found", "Order was not found.");
  }
  const nextStatus = deriveSimulatedOrderStatus(order.status, order.created_at, currentTime);
  if (nextStatus === order.status) {
    return order.status;
  }
  const startIndex = ORDER_STATUS_SCHEDULE.findIndex((stage) => stage.status === order.status);
  const endIndex = ORDER_STATUS_SCHEDULE.findIndex((stage) => stage.status === nextStatus);
  for (let index = startIndex; index < endIndex; index += 1) {
    const previous = ORDER_STATUS_SCHEDULE[index].status;
    const next = ORDER_STATUS_SCHEDULE[index + 1].status;
    await client.query(
      `INSERT INTO twiggie_commerce.order_status_events
        (order_id, previous_status, next_status, actor, created_at)
       VALUES ($1, $2, $3, 'SIMULATOR', $4)`,
      [orderId, previous, next, new Date(toDate(order.created_at).getTime() + ORDER_STATUS_SCHEDULE[index + 1].afterMs)],
    );
  }
  await client.query(
    `UPDATE twiggie_commerce.orders
     SET status = $3, updated_at = $4
     WHERE id = $1 AND user_id = $2`,
    [orderId, userId, nextStatus, currentTime],
  );
  return nextStatus;
}

export class OrderServiceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalidRequest(message) {
  return new OrderServiceError(400, "invalid_request", message);
}

function asSafeInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new Error(`Stored ${field} is outside the safe integer range.`);
  }
  return number;
}

function toDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("The order service clock returned an invalid time.");
  }
  return date;
}

function requireIdentifier(value, field, pattern = null) {
  if (
    typeof value !== "string"
    || value.trim().length === 0
    || value.length > 200
    || (pattern && !pattern.test(value))
  ) {
    throw invalidRequest(`${field} is invalid.`);
  }
  return value.trim();
}

function needsBrowserApproval(totalPaise) {
  return totalPaise > browserApprovalThresholdPaise;
}

function validatePreviewProfile(profile, preview) {
  if (
    profile.defaultBudgetPaise
      !== asSafeInteger(preview.default_budget_paise, "preview default budget")
  ) {
    throw new OrderServiceError(
      409,
      "profile_changed",
      "Your default budget changed after preview; preview the cart again.",
    );
  }
  const address = requireAddress(profile);
  const snapshot = preview.address_snapshot;
  if (
    address.line1 !== snapshot.line1
    || address.city !== snapshot.city
    || address.lat !== snapshot.lat
    || address.lng !== snapshot.lng
  ) {
    throw new OrderServiceError(
      409,
      "profile_changed",
      "Your delivery address changed after preview; preview the cart again.",
    );
  }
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
          "Order transaction failed and could not be rolled back.",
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
    `SELECT u.is_eval_user, p.diet, p.city, p.default_budget_paise
     FROM twiggie_commerce.users AS u
     JOIN twiggie_commerce.user_profiles AS p ON p.user_id = u.id
     WHERE u.id = $1${lock ? " FOR UPDATE OF p" : ""}`,
    [userId],
  );
  const profile = profileResult.rows[0];
  if (!profile) {
    throw new OrderServiceError(404, "profile_not_found", "Profile was not found.");
  }

  const allergenResult = await client.query(
    `SELECT allergen
     FROM twiggie_commerce.user_profile_allergens
     WHERE user_id = $1
     ORDER BY allergen`,
    [userId],
  );
  const addressResult = await client.query(
    `SELECT address_line, city, latitude, longitude
     FROM twiggie_commerce.user_addresses
     WHERE user_id = $1 AND is_default`,
    [userId],
  );
  return {
    isEvalUser: profile.is_eval_user,
    diet: profile.diet,
    city: profile.city,
    defaultBudgetPaise: asSafeInteger(profile.default_budget_paise, "default budget"),
    allergens: allergenResult.rows.map((row) => row.allergen),
    address: addressResult.rows[0] ?? null,
  };
}

function requireAddress(profile) {
  if (!profile.address) {
    throw new OrderServiceError(
      409,
      "address_required",
      "Add a delivery address before previewing an order.",
    );
  }
  return {
    line1: profile.address.address_line,
    city: profile.address.city,
    lat: profile.address.latitude,
    lng: profile.address.longitude,
  };
}

async function readActiveCart(client, userId, { lock = false } = {}) {
  const cartResult = await client.query(
    `SELECT id, restaurant_id, version, status
     FROM twiggie_commerce.carts
     WHERE user_id = $1 AND status = 'ACTIVE'
     ${lock ? "FOR UPDATE" : ""}`,
    [userId],
  );
  const cart = cartResult.rows[0];
  if (!cart) {
    throw new OrderServiceError(409, "cart_empty", "Add dishes before previewing an order.");
  }
  const itemResult = await readCartItems(client, cart.id, { lock });
  if (itemResult.length === 0) {
    throw new OrderServiceError(409, "cart_empty", "Add dishes before previewing an order.");
  }
  return { ...cart, items: itemResult };
}

async function readCartItems(client, cartId, { lock = false } = {}) {
  const result = await client.query(
    `SELECT ci.dish_id, ci.quantity,
            ci.unit_price_paise AS added_price_paise,
            d.name AS dish_name, d.veg_type, d.jain_friendly, d.allergens,
            d.price_paise AS current_price_paise,
            r.id AS restaurant_id, r.name AS restaurant_name,
            r.city AS restaurant_city, r.is_open, r.open_hours
     FROM twiggie_commerce.cart_items AS ci
     JOIN twiggie_commerce.dishes AS d ON d.id = ci.dish_id
     JOIN twiggie_commerce.restaurants AS r ON r.id = d.restaurant_id
     WHERE ci.cart_id = $1
     ORDER BY ci.dish_id
     ${lock ? "FOR UPDATE OF ci, d, r" : ""}`,
    [cartId],
  );
  return result.rows;
}

function validateLiveItems(profile, cart, rows, now) {
  if (rows.length === 0) {
    throw new OrderServiceError(409, "cart_changed", "The cart changed; preview it again.");
  }
  if (rows.some((row) => row.restaurant_id !== cart.restaurant_id)) {
    throw new OrderServiceError(409, "cart_changed", "The cart changed; preview it again.");
  }

  let subtotalPaise = 0;
  const items = rows.map((row) => {
    const currentPrice = asSafeInteger(row.current_price_paise, "dish price");
    const addedPrice = asSafeInteger(row.added_price_paise, "cart price");
    if (currentPrice !== addedPrice) {
      throw new OrderServiceError(
        409,
        "price_changed",
        "A dish price changed; update the cart and preview it again.",
      );
    }
    try {
      validateDishForProfile(profile, row, now);
    } catch (error) {
      if (error instanceof CartServiceError) {
        throw new OrderServiceError(error.status, error.code, error.message);
      }
      throw error;
    }

    const quantity = Number(row.quantity);
    const lineTotalPaise = currentPrice * quantity;
    if (!Number.isSafeInteger(lineTotalPaise)) {
      throw new Error("Cart line total is outside the safe integer range.");
    }
    subtotalPaise += lineTotalPaise;
    return {
      dish_id: row.dish_id,
      name: row.dish_name,
      veg_type: row.veg_type,
      allergens: row.allergens,
      quantity,
      unit_price_paise: currentPrice,
      line_total_paise: lineTotalPaise,
    };
  });
  if (!Number.isSafeInteger(subtotalPaise)) {
    throw new Error("Order subtotal is outside the safe integer range.");
  }
  return { items, subtotalPaise };
}

async function loadPreview(
  client,
  userId,
  confirmationId,
  { lock = false, currentTime = new Date() } = {},
) {
  const result = await client.query(
    `SELECT p.*, c.status AS cart_status, c.version AS current_cart_version,
            c.restaurant_id, r.name AS restaurant_name
     FROM twiggie_commerce.checkout_previews AS p
     JOIN twiggie_commerce.carts AS c ON c.id = p.cart_id
     JOIN twiggie_commerce.restaurants AS r ON r.id = c.restaurant_id
     WHERE p.id = $1 AND p.user_id = $2
     ${lock ? "FOR UPDATE OF p, c" : ""}`,
    [confirmationId, userId],
  );
  const preview = result.rows[0];
  if (!preview) {
    throw new OrderServiceError(
      404,
      "confirmation_not_found",
      "Order confirmation was not found.",
    );
  }
  if (preview.consumed_at) {
    throw new OrderServiceError(
      409,
      "confirmation_used",
      "This order confirmation has already been used.",
    );
  }
  if (new Date(preview.expires_at).getTime() <= currentTime.getTime()) {
    throw new OrderServiceError(
      410,
      "confirmation_expired",
      "This order confirmation has expired; preview the cart again.",
    );
  }
  if (
    preview.cart_status !== "ACTIVE"
    || asSafeInteger(preview.current_cart_version, "cart version")
      !== asSafeInteger(preview.cart_version, "preview cart version")
  ) {
    throw new OrderServiceError(
      409,
      "cart_changed",
      "The cart changed after preview; preview it again.",
    );
  }
  const itemResult = await client.query(
    `SELECT dish_id, dish_name AS name, veg_type, allergens,
            quantity, unit_price_paise
     FROM twiggie_commerce.checkout_preview_items
     WHERE preview_id = $1
     ORDER BY dish_id`,
    [confirmationId],
  );
  return { ...preview, items: itemResult.rows };
}

async function validatePreviewAgainstCart(
  client,
  profile,
  preview,
  { lock = false, currentTime = new Date() } = {},
) {
  const cart = {
    id: preview.cart_id,
    restaurant_id: preview.restaurant_id,
  };
  const liveRows = await readCartItems(client, cart.id, { lock });
  if (liveRows.length !== preview.items.length) {
    throw new OrderServiceError(
      409,
      "cart_changed",
      "The cart changed after preview; preview it again.",
    );
  }
  const snapshots = new Map(preview.items.map((item) => [item.dish_id, item]));
  const current = validateLiveItems(profile, cart, liveRows, currentTime);
  for (const item of current.items) {
    const snapshot = snapshots.get(item.dish_id);
    if (
      !snapshot
      || Number(snapshot.quantity) !== item.quantity
      || asSafeInteger(snapshot.unit_price_paise, "preview price") !== item.unit_price_paise
    ) {
      throw new OrderServiceError(
        409,
        "cart_changed",
        "The cart changed after preview; preview it again.",
      );
    }
  }
  if (current.subtotalPaise !== asSafeInteger(preview.subtotal_paise, "preview subtotal")) {
    throw new OrderServiceError(
      409,
      "price_changed",
      "The order total changed after preview; preview it again.",
    );
  }
  if (current.subtotalPaise !== asSafeInteger(preview.total_paise, "preview total")) {
    throw new OrderServiceError(
      409,
      "price_changed",
      "The order total changed after preview; preview it again.",
    );
  }
  return current;
}

function previewResponse(preview, items) {
  const defaultBudgetPaise = asSafeInteger(
    preview.default_budget_paise,
    "default budget",
  );
  const totalPaise = asSafeInteger(preview.total_paise, "order total");
  const overDefaultBudget = totalPaise > defaultBudgetPaise;
  const approvalRequired = needsBrowserApproval(totalPaise);
  return {
    confirmation_id: preview.id,
    expires_at: new Date(preview.expires_at).toISOString(),
    browser_approval_required: approvalRequired,
    browser_approval_url: approvalRequired
      ? `/checkout/approval?confirmation_id=${encodeURIComponent(preview.id)}`
      : null,
    over_default_budget: overDefaultBudget,
    budget_warning: overDefaultBudget
      ? "This order exceeds your default budget. Review the total and confirm in a later turn before ordering."
      : null,
    restaurant: {
      id: preview.restaurant_id,
      name: preview.restaurant_name,
    },
    cart_version: asSafeInteger(preview.cart_version, "cart version"),
    subtotal_paise: asSafeInteger(preview.subtotal_paise, "order subtotal"),
    total_paise: totalPaise,
    default_budget_paise: defaultBudgetPaise,
    address: preview.address_snapshot,
    items: items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name ?? item.dish_name,
      quantity: Number(item.quantity),
      unit_price_paise: asSafeInteger(item.unit_price_paise, "item price"),
      line_total_paise: asSafeInteger(item.unit_price_paise, "item price")
        * Number(item.quantity),
      veg_type: item.veg_type,
      allergens: item.allergens,
    })),
  };
}

async function readOrder(client, userId, orderId) {
  const result = await client.query(
    `SELECT id, checkout_preview_id, restaurant_id, status,
            subtotal_paise, total_paise, address_snapshot, created_at, updated_at
     FROM twiggie_commerce.orders
     WHERE id = $1 AND user_id = $2`,
    [orderId, userId],
  );
  const order = result.rows[0];
  if (!order) {
    throw new OrderServiceError(404, "order_not_found", "Order was not found.");
  }
  const itemResult = await client.query(
    `SELECT dish_id, dish_name AS name, veg_type, allergens,
            quantity, unit_price_paise
     FROM twiggie_commerce.order_items
     WHERE order_id = $1
     ORDER BY dish_id`,
    [order.id],
  );
  return {
    id: order.id,
    confirmation_id: order.checkout_preview_id,
    restaurant_id: order.restaurant_id,
    status: order.status,
    subtotal_paise: asSafeInteger(order.subtotal_paise, "order subtotal"),
    total_paise: asSafeInteger(order.total_paise, "order total"),
    address: order.address_snapshot,
    created_at: new Date(order.created_at).toISOString(),
    updated_at: new Date(order.updated_at).toISOString(),
    items: itemResult.rows.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      veg_type: item.veg_type,
      allergens: item.allergens,
      quantity: Number(item.quantity),
      unit_price_paise: asSafeInteger(item.unit_price_paise, "item price"),
    })),
  };
}

export function createOrderService({ pool, now = () => new Date() }) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("An order database pool is required.");
  }

  return {
    async previewOrder(userId) {
      return withTransaction(pool, async (client) => {
        const currentTime = toDate(now());
        const profile = await readProfile(client, userId, { lock: true });
        const address = requireAddress(profile);
        const cart = await readActiveCart(client, userId, { lock: true });
        const validated = validateLiveItems(profile, cart, cart.items, currentTime);
        const totalPaise = validated.subtotalPaise;
        const expiresAt = new Date(currentTime.getTime() + previewTtlMs);
        const result = await client.query(
          `INSERT INTO twiggie_commerce.checkout_previews
            (user_id, cart_id, cart_version, default_budget_paise,
             subtotal_paise, total_paise, address_snapshot, expires_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $5, $6::jsonb, $7, $8)
           RETURNING id, cart_version, default_budget_paise, subtotal_paise,
                     total_paise, address_snapshot, expires_at`,
          [
            userId,
            cart.id,
            cart.version,
            profile.defaultBudgetPaise,
            totalPaise,
            JSON.stringify(address),
            expiresAt,
            currentTime,
          ],
        );
        const preview = result.rows[0];
        for (const item of validated.items) {
          await client.query(
            `INSERT INTO twiggie_commerce.checkout_preview_items
              (preview_id, dish_id, dish_name, veg_type, allergens,
               quantity, unit_price_paise)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              preview.id,
              item.dish_id,
              item.name,
              item.veg_type,
              item.allergens,
              item.quantity,
              item.unit_price_paise,
            ],
          );
        }
        return previewResponse({
          ...preview,
          restaurant_id: cart.restaurant_id,
          restaurant_name: cart.items[0].restaurant_name,
        }, validated.items);
      });
    },

    async getBrowserApprovalPreview(userId, confirmationIdInput) {
      const confirmationId = requireIdentifier(
        confirmationIdInput,
        "confirmation_id",
        uuidPattern,
      );
      return withTransaction(pool, async (client) => {
        const currentTime = toDate(now());
        const profile = await readProfile(client, userId);
        const preview = await loadPreview(client, userId, confirmationId, {
          currentTime,
        });
        validatePreviewProfile(profile, preview);
        if (!needsBrowserApproval(asSafeInteger(preview.total_paise, "order total"))) {
          throw new OrderServiceError(
            409,
            "browser_approval_not_required",
            "This order does not require browser approval.",
          );
        }
        await validatePreviewAgainstCart(client, profile, preview, { currentTime });
        return previewResponse(preview, preview.items);
      }, { readOnly: true });
    },

    async approvePreview(userId, confirmationIdInput) {
      const confirmationId = requireIdentifier(
        confirmationIdInput,
        "confirmation_id",
        uuidPattern,
      );
      return withTransaction(pool, async (client) => {
        const currentTime = toDate(now());
        const profile = await readProfile(client, userId, { lock: true });
        const preview = await loadPreview(client, userId, confirmationId, {
          lock: true,
          currentTime,
        });
        validatePreviewProfile(profile, preview);
        const validated = await validatePreviewAgainstCart(
          client,
          profile,
          preview,
          { lock: true, currentTime },
        );
        if (!needsBrowserApproval(validated.subtotalPaise)) {
          throw new OrderServiceError(
            409,
            "browser_approval_not_required",
            "This order does not require browser approval.",
          );
        }
        const approvedAt = currentTime;
        await client.query(
          `UPDATE twiggie_commerce.checkout_previews
           SET budget_approved_at = $3,
               budget_approved_total_paise = total_paise
           WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL`,
          [confirmationId, userId, approvedAt],
        );
        return {
          confirmation_id: confirmationId,
          approved: true,
          total_paise: validated.subtotalPaise,
          approved_at: approvedAt.toISOString(),
        };
      });
    },

    async placeOrder(userId, input) {
      if (
        input === null
        || typeof input !== "object"
        || Array.isArray(input)
        || Object.keys(input).some((field) => !["confirmation_id", "idempotency_key"].includes(field))
      ) {
        throw invalidRequest("Order request contains unsupported fields.");
      }
      const confirmationId = requireIdentifier(
        input.confirmation_id,
        "confirmation_id",
        uuidPattern,
      );
      const idempotencyKey = requireIdentifier(input.idempotency_key, "idempotency_key");

      return withTransaction(pool, async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`${userId}:${idempotencyKey}`],
        );
        const priorOrder = await client.query(
          `SELECT id, checkout_preview_id
           FROM twiggie_commerce.orders
           WHERE user_id = $1 AND idempotency_key = $2`,
          [userId, idempotencyKey],
        );
        if (priorOrder.rows[0]) {
          if (priorOrder.rows[0].checkout_preview_id !== confirmationId) {
            throw new OrderServiceError(
              409,
              "idempotency_conflict",
              "This idempotency key was already used for a different preview.",
            );
          }
          return readOrder(client, userId, priorOrder.rows[0].id);
        }

        const currentTime = toDate(now());
        const profile = await readProfile(client, userId, { lock: true });
        const preview = await loadPreview(
          client,
          userId,
          confirmationId,
          { lock: true, currentTime },
        );
        validatePreviewProfile(profile, preview);
        const validated = await validatePreviewAgainstCart(
          client,
          profile,
          preview,
          { lock: true, currentTime },
        );
        const browserApprovalRequired = needsBrowserApproval(validated.subtotalPaise);
        if (browserApprovalRequired) {
          const approvedAt = preview.budget_approved_at
            ? new Date(preview.budget_approved_at).getTime()
            : null;
          const approvedTotal = preview.budget_approved_total_paise === null
            ? null
            : asSafeInteger(
              preview.budget_approved_total_paise,
              "approved total",
            );
          const previewCreatedAt = new Date(preview.created_at).getTime();
          if (
            approvedAt === null
            || approvedAt < previewCreatedAt
            || approvedAt > currentTime.getTime()
            || approvedTotal !== validated.subtotalPaise
          ) {
            if (profile.isEvalUser) {
              throw new OrderServiceError(
                403,
                "approval_unavailable",
                "This evaluation account cannot complete orders that require browser approval. Use a normal account and approve in Twiggy's browser page.",
              );
            }
            throw new OrderServiceError(
              409,
              "browser_approval_required",
              "Approve this exact total in Twiggy's browser page before placing the order.",
            );
          }
        }

        const restaurantId = preview.restaurant_id;
        const insertOrder = await client.query(
          `INSERT INTO twiggie_commerce.orders
            (user_id, cart_id, checkout_preview_id, idempotency_key,
             restaurant_id, subtotal_paise, total_paise, address_snapshot)
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7::jsonb)
           ON CONFLICT (user_id, idempotency_key) DO NOTHING
           RETURNING id`,
          [
            userId,
            preview.cart_id,
            confirmationId,
            idempotencyKey,
            restaurantId,
            validated.subtotalPaise,
            JSON.stringify(preview.address_snapshot),
          ],
        );
        if (!insertOrder.rows[0]) {
          const concurrentOrder = await client.query(
            `SELECT id, checkout_preview_id
             FROM twiggie_commerce.orders
             WHERE user_id = $1 AND idempotency_key = $2`,
            [userId, idempotencyKey],
          );
          if (concurrentOrder.rows[0]?.checkout_preview_id !== confirmationId) {
            throw new OrderServiceError(
              409,
              "idempotency_conflict",
              "This idempotency key was already used for a different preview.",
            );
          }
          return readOrder(client, userId, concurrentOrder.rows[0].id);
        }

        const orderId = insertOrder.rows[0].id;
        await client.query(
          `INSERT INTO twiggie_commerce.order_items
            (order_id, dish_id, dish_name, veg_type, allergens,
             quantity, unit_price_paise)
           SELECT $1, dish_id, dish_name, veg_type, allergens,
                  quantity, unit_price_paise
           FROM twiggie_commerce.checkout_preview_items
           WHERE preview_id = $2`,
          [orderId, confirmationId],
        );
        await client.query(
          `INSERT INTO twiggie_commerce.order_status_events
            (order_id, previous_status, next_status, actor)
           VALUES ($1, NULL, 'PLACED', 'USER')`,
          [orderId],
        );
        await client.query(
          `UPDATE twiggie_commerce.checkout_previews
           SET consumed_at = $3
           WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL`,
          [confirmationId, userId, currentTime],
        );
        await client.query(
          `UPDATE twiggie_commerce.carts
           SET status = 'CHECKED_OUT', version = version + 1, updated_at = $3
           WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
          [preview.cart_id, userId, currentTime],
        );
        return readOrder(client, userId, orderId);
      });
    },

    async trackOrder(userId, orderIdInput) {
      const orderId = requireIdentifier(orderIdInput, "order_id", uuidPattern);
      const currentTime = toDate(now());
      return withTransaction(pool, async (client) => {
        await syncSimulatedOrderStatus(client, userId, orderId, currentTime);
        return readOrder(client, userId, orderId);
      });
    },

    async cancelOrder(userId, orderIdInput) {
      const orderId = requireIdentifier(orderIdInput, "order_id", uuidPattern);
      const currentTime = toDate(now());
      return withTransaction(pool, async (client) => {
        const status = await syncSimulatedOrderStatus(client, userId, orderId, currentTime);
        if (status === "CANCELLED") {
          return readOrder(client, userId, orderId);
        }
        if (status !== "PLACED") {
          throw new OrderServiceError(
            409,
            "order_not_cancellable",
            "An order can only be cancelled before preparation begins.",
          );
        }

        await client.query(
          `UPDATE twiggie_commerce.orders
           SET status = 'CANCELLED', updated_at = $3
           WHERE id = $1 AND user_id = $2`,
          [orderId, userId, currentTime],
        );
        await client.query(
          `INSERT INTO twiggie_commerce.order_status_events
            (order_id, previous_status, next_status, actor)
           VALUES ($1, 'PLACED', 'CANCELLED', 'USER')`,
          [orderId],
        );
        return readOrder(client, userId, orderId);
      });
    },
  };
}
