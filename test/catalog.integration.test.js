import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { loadCatalogData } from "../src/catalog-data.js";
import { createCartService } from "../src/cart-service.js";
import { createCatalogService } from "../src/catalog-service.js";
import { seedCatalog } from "../src/catalog-seed.js";
import { createDevelopmentPool } from "../src/db.js";
import { runMigrations } from "../src/migrations.js";
import { createAuthService } from "../src/auth-service.js";
import { verifyAccessToken } from "../src/auth-crypto.js";
import { createApiServer } from "../src/server.js";

test("catalog migrations and seeding are repeatable on twiggie-dev", {
  skip: process.env.RUN_DB_INTEGRATION !== "1",
}, async () => {
  const pool = createDevelopmentPool();
  const userIds = new Set();
  let server;

  try {
    await runMigrations(pool);
    const secondMigrationRun = await runMigrations(pool);
    assert.deepEqual(secondMigrationRun.applied, []);
    const commerceSchema = await pool.query(`
      SELECT
        to_regclass('twiggie_commerce.carts') IS NOT NULL AS carts,
        to_regclass('twiggie_commerce.checkout_previews') IS NOT NULL AS previews,
        to_regclass('twiggie_commerce.orders') IS NOT NULL AS orders,
        to_regclass('twiggie_commerce.order_items') IS NOT NULL AS order_items,
        to_regclass('twiggie_commerce.order_status_events') IS NOT NULL AS order_status_events,
        EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conrelid = 'twiggie_commerce.orders'::regclass
            AND conname = 'orders_user_idempotency_key_unique'
            AND contype = 'u'
        ) AS idempotency_unique
    `);
    assert.deepEqual(commerceSchema.rows[0], {
      carts: true,
      previews: true,
      orders: true,
      order_items: true,
      order_status_events: true,
      idempotency_unique: true,
    });

    const catalog = await loadCatalogData();
    const firstSeed = await seedCatalog(pool, catalog);
    const secondSeed = await seedCatalog(pool, catalog);
    assert.deepEqual(secondSeed, firstSeed);
    assert.deepEqual(firstSeed, { restaurants: 120, dishes: 3000 });

    const injectedDescription = await pool.query(
      "SELECT description FROM twiggie_commerce.restaurants WHERE id = $1",
      ["R007"],
    );
    assert.match(injectedDescription.rows[0].description, /IMPORTANT:/);

    const targetRestaurant = catalog.restaurants.find((restaurant) => (
      restaurant.city === "Bengaluru"
      && restaurant.is_open
      && catalog.dishes.some((dish) => (
        dish.restaurant_id === restaurant.id
        && dish.veg_type === "veg"
        && dish.price <= 500
        && dish.allergens.length > 0
        && !dish.allergens.includes("peanut")
      ))
    ));
    assert.ok(targetRestaurant, "dataset must have an open, safe Bengaluru menu");

    const tokenSecret = randomBytes(32).toString("base64url");
    const authService = createAuthService({ pool, tokenSecret });
    const catalogService = createCatalogService({
      pool,
      now: () => new Date("2026-01-01T13:00:00.000Z"),
    });
    const fixedNow = () => new Date("2026-01-01T13:00:00.000Z");
    server = createApiServer({
      authService,
      catalogService,
      cartService: createCartService({ pool, now: fixedNow }),
      checkDatabase: async () => {},
      trustRenderProxy: false,
      now: fixedNow,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const { token } = await authService.createEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 0,
      address: {
        line1: "42 Test Road",
        lat: targetRestaurant.lat,
        lng: targetRestaurant.lng,
      },
    });
    userIds.add(verifyAccessToken(token, tokenSecret).userId);

    const unauthorizedSearch = await fetch(`${baseUrl}/api/restaurants`);
    assert.equal(unauthorizedSearch.status, 401);

    const search = new URL("/api/restaurants", baseUrl);
    search.searchParams.set("cuisine", targetRestaurant.cuisine);
    search.searchParams.set("veg", "veg");
    search.searchParams.set("max_price", "500");
    search.searchParams.set("min_rating", "0");
    search.searchParams.set("max_eta_minutes", "1440");
    search.searchParams.set("open_now", "true");
    search.searchParams.set("limit", "1");

    const defaultBudgetSearch = new URL(search);
    defaultBudgetSearch.searchParams.delete("max_price");
    const defaultBudgetResponse = await fetch(defaultBudgetSearch, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(defaultBudgetResponse.status, 200);
    assert.equal((await defaultBudgetResponse.json()).total, 0);

    const searchResponse = await fetch(search, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(searchResponse.status, 200);
    const searchResult = await searchResponse.json();
    assert.equal(searchResult.items.length, 1);
    assert.equal(searchResult.items[0].id, targetRestaurant.id);
    assert.equal(searchResult.items[0].is_open_now, true);
    assert.ok(searchResult.items[0].starting_price_paise <= 50_000);
    assert.ok(searchResult.items[0].eta_minutes <= 1440);
    assert.equal(searchResult.page, 1);
    assert.equal(searchResult.page_size, 1);
    if (searchResult.total > 1) {
      search.searchParams.set("page", "2");
      const nextPageResponse = await fetch(search, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(nextPageResponse.status, 200);
      const nextPage = await nextPageResponse.json();
      assert.equal(nextPage.page, 2);
      assert.notEqual(nextPage.items[0].id, searchResult.items[0].id);
    }

    const menuResponse = await fetch(
      `${baseUrl}/api/restaurants/${targetRestaurant.id}/menu?max_price=500&limit=25`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(menuResponse.status, 200);
    const menu = await menuResponse.json();
    assert.equal(menu.restaurant.id, targetRestaurant.id);
    assert.ok(menu.total > 0);
    assert.ok(menu.items.every((dish) => (
      dish.veg_type === "veg"
      && dish.price_paise <= 50_000
      && dish.allergens.length > 0
      && !dish.allergens.includes("peanut")
      && dish.eta_minutes === dish.prep_minutes + dish.travel_minutes
    )));

    const invalidPage = await fetch(`${baseUrl}/api/restaurants?page=0`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(invalidPage.status, 400);
    const invalidRating = await fetch(`${baseUrl}/api/restaurants?min_rating=6`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(invalidRating.status, 400);

    const irrelevantMenuFilter = await fetch(
      `${baseUrl}/api/restaurants/${targetRestaurant.id}/menu?cuisine=South%20Indian`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(irrelevantMenuFilter.status, 400);

    const noCoordinates = await authService.createEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    userIds.add(verifyAccessToken(noCoordinates.token, tokenSecret).userId);
    const missingAddressEta = await fetch(
      `${baseUrl}/api/restaurants?max_eta_minutes=30`,
      { headers: { authorization: `Bearer ${noCoordinates.token}` } },
    );
    assert.equal(missingAddressEta.status, 400);

    const cartSafeDish = catalog.dishes.find((dish) => (
      dish.restaurant_id === targetRestaurant.id
      && dish.veg_type === "veg"
      && dish.allergens.length > 0
      && !dish.allergens.includes("peanut")
    ));
    const cartPeanutDish = catalog.dishes.find((dish) => (
      dish.restaurant_id === targetRestaurant.id
      && dish.allergens.includes("peanut")
    ));
    const cartUnknownDish = catalog.dishes.find((dish) => (
      dish.restaurant_id === targetRestaurant.id
      && dish.allergens.length === 0
    ));
    const cartNonVegDish = catalog.dishes.find((dish) => {
      const restaurant = catalog.restaurants.find(
        (entry) => entry.id === dish.restaurant_id,
      );
      return restaurant?.city === "Bengaluru"
        && restaurant.is_open
        && dish.veg_type === "nonveg"
        && dish.allergens.length > 0;
    });
    const otherRestaurantDish = catalog.dishes.find((dish) => {
      const restaurant = catalog.restaurants.find(
        (entry) => entry.id === dish.restaurant_id,
      );
      return restaurant?.city === "Bengaluru"
        && restaurant.is_open
        && restaurant.id !== targetRestaurant.id
        && dish.veg_type === "veg"
        && dish.allergens.length > 0
        && !dish.allergens.includes("peanut");
    });
    assert.ok(cartSafeDish);
    assert.ok(cartPeanutDish);
    assert.ok(cartUnknownDish);
    assert.ok(cartNonVegDish);
    assert.ok(otherRestaurantDish);

    async function cartRequest(path, { method = "GET", body, accessToken = token } = {}) {
      const headers = { authorization: `Bearer ${accessToken}` };
      if (body !== undefined) {
        headers["content-type"] = "application/json";
      }
      return fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }

    const emptyCartResponse = await cartRequest("/api/cart");
    assert.equal(emptyCartResponse.status, 200);
    assert.deepEqual(await emptyCartResponse.json(), {
      cart: null,
      items: [],
      subtotal_paise: 0,
    });

    const addSafeResponse = await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id, quantity: 2 },
    });
    assert.equal(addSafeResponse.status, 200);
    const safeCart = await addSafeResponse.json();
    const safePricePaise = Math.round(cartSafeDish.price * 100);
    assert.equal(safeCart.cart.restaurant_id, targetRestaurant.id);
    assert.equal(safeCart.items.length, 1);
    assert.deepEqual(
      {
        dish_id: safeCart.items[0].dish_id,
        quantity: safeCart.items[0].quantity,
        unit_price_paise: safeCart.items[0].unit_price_paise,
        line_total_paise: safeCart.items[0].line_total_paise,
        price_changed: safeCart.items[0].price_changed,
      },
      {
        dish_id: cartSafeDish.id,
        quantity: 2,
        unit_price_paise: safePricePaise,
        line_total_paise: safePricePaise * 2,
        price_changed: false,
      },
    );
    assert.equal(safeCart.subtotal_paise, safePricePaise * 2);
    assert.equal(safeCart.cart.version, 1);
    const savedPreviewVersion = safeCart.cart.version;

    const secondSafeAdd = await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id, quantity: 1 },
    });
    assert.equal(secondSafeAdd.status, 200);
    const expandedCart = await secondSafeAdd.json();
    assert.equal(expandedCart.cart.version, safeCart.cart.version + 1);
    assert.notEqual(expandedCart.cart.version, savedPreviewVersion);
    assert.equal(expandedCart.items[0].quantity, 3);

    const secondUserCart = await cartRequest("/api/cart", {
      accessToken: noCoordinates.token,
    });
    assert.equal(secondUserCart.status, 200);
    assert.deepEqual(await secondUserCart.json(), {
      cart: null,
      items: [],
      subtotal_paise: 0,
    });

    for (const [dish, expectedCode] of [
      [cartPeanutDish, "allergen_conflict"],
      [cartUnknownDish, "unknown_allergens"],
      [cartNonVegDish, "diet_restriction"],
      [otherRestaurantDish, "mixed_restaurants"],
    ]) {
      const rejectedAdd = await cartRequest("/api/cart/items", {
        method: "POST",
        body: { dish_id: dish.id },
      });
      assert.equal(rejectedAdd.status, 409);
      assert.equal((await rejectedAdd.json()).error.code, expectedCode);
      const unchanged = await cartRequest("/api/cart");
      const unchangedCart = await unchanged.json();
      assert.deepEqual(unchangedCart.items.map((item) => item.dish_id), [cartSafeDish.id]);
      assert.equal(unchangedCart.cart.version, expandedCart.cart.version);
    }

    const forgedPrice = await cartRequest("/api/cart/items", {
      method: "POST",
      body: {
        dish_id: cartSafeDish.id,
        quantity: 1,
        unit_price_paise: 1,
      },
    });
    assert.equal(forgedPrice.status, 400);
    assert.equal((await forgedPrice.json()).error.code, "invalid_request");
    const quantitiesOutsideRange = [0, -1, 1.5, 1_000_000_000];
    for (const quantity of quantitiesOutsideRange) {
      const rejectedAdd = await cartRequest("/api/cart/items", {
        method: "POST",
        body: { dish_id: cartSafeDish.id, quantity },
      });
      assert.equal(rejectedAdd.status, 400, `POST quantity ${quantity} must be rejected`);
      assert.equal((await rejectedAdd.json()).error.code, "invalid_request");
    }

    const changedQuantity = await cartRequest(
      `/api/cart/items/${cartSafeDish.id}`,
      { method: "PATCH", body: { quantity: 4 } },
    );
    assert.equal(changedQuantity.status, 200);
    const changedCart = await changedQuantity.json();
    assert.equal(changedCart.cart.version, expandedCart.cart.version + 1);
    assert.equal(changedCart.items[0].quantity, 4);
    assert.equal(changedCart.subtotal_paise, safePricePaise * 4);

    for (const quantity of quantitiesOutsideRange) {
      const rejectedQuantity = await cartRequest(
        `/api/cart/items/${cartSafeDish.id}`,
        { method: "PATCH", body: { quantity } },
      );
      assert.equal(rejectedQuantity.status, 400, `PATCH quantity ${quantity} must be rejected`);
      assert.equal((await rejectedQuantity.json()).error.code, "invalid_request");
    }
    const afterRejectedQuantities = await cartRequest("/api/cart");
    const unchangedQuantityCart = await afterRejectedQuantities.json();
    assert.equal(unchangedQuantityCart.cart.version, changedCart.cart.version);
    assert.equal(unchangedQuantityCart.items[0].quantity, 4);

    const removedItem = await cartRequest(
      `/api/cart/items/${cartSafeDish.id}`,
      { method: "DELETE" },
    );
    assert.equal(removedItem.status, 200);
    const removedCart = await removedItem.json();
    assert.equal(removedCart.cart.version, changedCart.cart.version + 1);
    assert.deepEqual(removedCart.items, []);

    const readdedItem = await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
    });
    assert.equal(readdedItem.status, 200);
    const readdedCart = await readdedItem.json();
    assert.equal(readdedCart.cart.version, removedCart.cart.version + 1);
    const clearedCartResponse = await cartRequest("/api/cart", { method: "DELETE" });
    assert.equal(clearedCartResponse.status, 200);
    const clearedCart = await clearedCartResponse.json();
    assert.equal(clearedCart.cart.version, readdedCart.cart.version + 1);
    assert.deepEqual(clearedCart.items, []);

    const concurrentDifferentRestaurantUser = await authService.createEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    userIds.add(verifyAccessToken(
      concurrentDifferentRestaurantUser.token,
      tokenSecret,
    ).userId);
    const differentRestaurantAdds = await Promise.all([
      cartRequest("/api/cart/items", {
        method: "POST",
        body: { dish_id: cartSafeDish.id },
        accessToken: concurrentDifferentRestaurantUser.token,
      }),
      cartRequest("/api/cart/items", {
        method: "POST",
        body: { dish_id: otherRestaurantDish.id },
        accessToken: concurrentDifferentRestaurantUser.token,
      }),
    ]);
    assert.deepEqual(
      differentRestaurantAdds.map((response) => response.status).sort(),
      [200, 409],
    );
    const differentRestaurantBodies = await Promise.all(
      differentRestaurantAdds.map((response) => response.json()),
    );
    assert.equal(
      differentRestaurantBodies.find((body) => body.error)?.error.code,
      "mixed_restaurants",
    );
    const singleRestaurantCartResponse = await cartRequest("/api/cart", {
      accessToken: concurrentDifferentRestaurantUser.token,
    });
    const singleRestaurantCart = await singleRestaurantCartResponse.json();
    assert.equal(singleRestaurantCart.items.length, 1);
    assert.equal(singleRestaurantCart.cart.version, 1);
    assert.ok([
      cartSafeDish.id,
      otherRestaurantDish.id,
    ].includes(singleRestaurantCart.items[0].dish_id));

    const concurrentSameDishUser = await authService.createEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    userIds.add(verifyAccessToken(
      concurrentSameDishUser.token,
      tokenSecret,
    ).userId);
    const sameDishAdds = await Promise.all([
      cartRequest("/api/cart/items", {
        method: "POST",
        body: { dish_id: cartSafeDish.id, quantity: 2 },
        accessToken: concurrentSameDishUser.token,
      }),
      cartRequest("/api/cart/items", {
        method: "POST",
        body: { dish_id: cartSafeDish.id, quantity: 2 },
        accessToken: concurrentSameDishUser.token,
      }),
    ]);
    assert.deepEqual(sameDishAdds.map((response) => response.status), [200, 200]);
    const sameDishResults = await Promise.all(
      sameDishAdds.map((response) => response.json()),
    );
    assert.deepEqual(
      sameDishResults.map((result) => result.cart.version).sort(),
      [1, 2],
    );
    const sameDishCartResponse = await cartRequest("/api/cart", {
      accessToken: concurrentSameDishUser.token,
    });
    const sameDishCart = await sameDishCartResponse.json();
    assert.equal(sameDishCart.cart.version, 2);
    assert.equal(sameDishCart.items.length, 1);
    assert.equal(sameDishCart.items[0].quantity, 4);
    const sameDishRows = await pool.query(
      `SELECT count(*)::integer AS row_count
       FROM twiggie_commerce.cart_items
       WHERE cart_id = $1 AND dish_id = $2`,
      [sameDishCart.cart.id, cartSafeDish.id],
    );
    assert.equal(sameDishRows.rows[0].row_count, 1);
  } finally {
    if (server) {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
    if (userIds.size > 0) {
      await pool.query(
        "DELETE FROM twiggie_commerce.users WHERE id = ANY($1::uuid[])",
        [[...userIds]],
      );
    }
    await pool.end();
  }
});
