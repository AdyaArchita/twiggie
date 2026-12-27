import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadCatalogData } from "../src/catalog-data.js";
import { createCartService } from "../src/cart-service.js";
import { createCatalogService } from "../src/catalog-service.js";
import { seedCatalog } from "../src/catalog-seed.js";
import { createDevelopmentPool } from "../src/db.js";
import { createOrderService } from "../src/order-service.js";
import { runMigrations } from "../src/migrations.js";
import { createAuthService } from "../src/auth-service.js";
import { verifyAccessToken } from "../src/auth-crypto.js";
import { createApiServer } from "../src/server.js";
import { createGenieOrderGate } from "../src/genie-order-gate.js";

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
        to_regclass('twiggie_commerce.browser_sessions') IS NOT NULL AS browser_sessions,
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
      browser_sessions: true,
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
    let clockValue = new Date("2026-01-01T13:00:00.000Z");
    const fixedNow = () => new Date(clockValue);
    const catalogService = createCatalogService({
      pool,
      now: fixedNow,
    });
    const orderService = createOrderService({ pool, now: fixedNow });
    server = createApiServer({
      authService,
      catalogService,
      cartService: createCartService({ pool, now: fixedNow }),
      orderService,
      checkDatabase: async () => {},
      trustRenderProxy: false,
      now: fixedNow,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const unauthenticatedMcp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "twiggy-test", version: "1.0.0" },
        },
      }),
    });
    assert.equal(unauthenticatedMcp.status, 401);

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

    async function createEvalAccessToken(budget, allergens = ["peanut"]) {
      const evalUser = await authService.createEvalToken({
        diet: "veg",
        allergens,
        city: "Bengaluru",
        budget,
        address: {
          line1: "42 Test Road",
          lat: targetRestaurant.lat,
          lng: targetRestaurant.lng,
        },
      });
      const userId = verifyAccessToken(evalUser.token, tokenSecret).userId;
      userIds.add(userId);
      return { token: evalUser.token, userId };
    }

    async function orderRequest(
      path,
      { body = {}, accessToken, method = "POST" } = {},
    ) {
      const request = {
        method,
        headers: {
          authorization: `Bearer ${accessToken ?? token}`,
        },
      };
      if (method !== "GET" && method !== "HEAD") {
        request.headers["content-type"] = "application/json";
        request.body = JSON.stringify(body);
      }
      return fetch(`${baseUrl}${path}`, {
        ...request,
      });
    }

    async function createMcpEvalClient({
      budget,
      allergens = ["peanut"],
      includeAddress = true,
    }) {
      const profile = {
        diet: "veg",
        allergens,
        city: "Bengaluru",
        budget,
      };
      if (includeAddress) {
        profile.address = {
          line1: "42 MCP Test Road",
          lat: targetRestaurant.lat,
          lng: targetRestaurant.lng,
        };
      }
      const response = await fetch(`${baseUrl}/api/eval/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(profile),
      });
      assert.equal(response.status, 200);
      const { token: accessToken } = await response.json();
      const userId = verifyAccessToken(accessToken, tokenSecret).userId;
      userIds.add(userId);

      const client = new Client({
        name: "twiggy-integration-test",
        version: "1.0.0",
      });
      const transport = new StreamableHTTPClientTransport(
        new URL(`${baseUrl}/mcp`),
        { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } },
      );
      await client.connect(transport);
      return { client, token: accessToken, userId };
    }

    function mcpResult(response) {
      assert.notEqual(response.isError, true, response.content?.[0]?.text);
      return response.structuredContent ?? JSON.parse(response.content[0].text);
    }

    const mcpSafeDish = catalog.dishes.find((dish) => (
      dish.restaurant_id === targetRestaurant.id
      && dish.veg_type === "veg"
      && dish.price <= 500
      && dish.allergens.length > 0
      && !dish.allergens.includes("peanut")
    ));
    assert.ok(mcpSafeDish);
    const mcpFlow = await createMcpEvalClient({
      budget: 5000,
      includeAddress: false,
    });
    let mcpOrderId;
    try {
      const evalProfile = await authService.getProfile(mcpFlow.userId);
      assert.ok(evalProfile.address);
      assert.equal(evalProfile.address.line1, "Synthetic test address (evaluation only)");
      assert.equal(evalProfile.address.city, "Bengaluru");
      assert.equal(evalProfile.address.lat, null);
      assert.equal(evalProfile.address.lng, null);
      const tools = await mcpFlow.client.listTools();
      assert.deepEqual(tools.tools.map((tool) => tool.name), [
        "search_restaurants",
        "get_menu",
        "add_to_cart",
        "view_cart",
        "preview_order",
        "place_order",
        "track_order",
        "cancel_order",
      ]);
      const invalidQuantity = await mcpFlow.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: mcpSafeDish.id, quantity: 1.5 },
      });
      assert.equal(invalidQuantity.isError, true);
      assert.match(invalidQuantity.content[0].text, /invalid_arguments/);
      const searchResult = mcpResult(await mcpFlow.client.callTool({
        name: "search_restaurants",
        arguments: {
          cuisine: targetRestaurant.cuisine,
          veg: "veg",
          max_price: 500,
          open_now: true,
          limit: 100,
        },
      }));
      assert.ok(searchResult.items.some((restaurant) => restaurant.id === targetRestaurant.id));

      const menuResult = mcpResult(await mcpFlow.client.callTool({
        name: "get_menu",
        arguments: {
          restaurant_id: targetRestaurant.id,
          veg: "veg",
          max_price: 500,
          limit: 100,
        },
      }));
      assert.ok(menuResult.items.some((dish) => dish.id === mcpSafeDish.id));
      assert.ok(menuResult.items.every((dish) => !dish.allergens.includes("peanut")));

      const addedCart = mcpResult(await mcpFlow.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: mcpSafeDish.id, quantity: 1 },
      }));
      assert.equal(addedCart.items[0].dish_id, mcpSafeDish.id);
      const viewedCart = mcpResult(await mcpFlow.client.callTool({
        name: "view_cart",
      }));
      assert.equal(viewedCart.subtotal_paise, Math.round(mcpSafeDish.price * 100));

      const preview = mcpResult(await mcpFlow.client.callTool({
        name: "preview_order",
      }));
      assert.equal(preview.browser_approval_required, false);
      assert.equal(preview.over_default_budget, false);
      assert.equal(preview.budget_warning, null);

      const orderGate = createGenieOrderGate({
        async placeOrder(input) {
          return mcpResult(await mcpFlow.client.callTool({
            name: "place_order",
            arguments: input,
          }));
        },
      });
      orderGate.recordPreview({
        conversationId: "mcp-complete-flow",
        confirmationId: preview.confirmation_id,
        assistantTurn: 4,
      });
      await assert.rejects(
        orderGate.placeOrder({
          conversationId: "mcp-complete-flow",
          confirmationId: preview.confirmation_id,
          idempotencyKey: "mcp-complete-flow",
          userMessage: "yes",
          userRole: "user",
          userTurn: 4,
        }),
        (error) => error.code === "user_confirmation_required",
      );
      assert.equal(orderGate.observeUserTurn({
        conversationId: "mcp-complete-flow",
        userMessage: "yes",
        userRole: "user",
        userTurn: 5,
      }), true);
      const placedOrder = await orderGate.placeOrder({
        conversationId: "mcp-complete-flow",
        confirmationId: preview.confirmation_id,
        idempotencyKey: "mcp-complete-flow",
        userMessage: "yes",
        userRole: "user",
        userTurn: 5,
      });
      assert.equal(placedOrder.status, "PLACED");
      mcpOrderId = placedOrder.id;

      const trackedOrder = mcpResult(await mcpFlow.client.callTool({
        name: "track_order",
        arguments: { order_id: placedOrder.id },
      }));
      assert.equal(trackedOrder.id, placedOrder.id);
      assert.equal(trackedOrder.status, "PLACED");
      const cancelledOrder = mcpResult(await mcpFlow.client.callTool({
        name: "cancel_order",
        arguments: { order_id: placedOrder.id },
      }));
      assert.equal(cancelledOrder.status, "CANCELLED");
      const finalOrder = mcpResult(await mcpFlow.client.callTool({
        name: "track_order",
        arguments: { order_id: placedOrder.id },
      }));
      assert.equal(finalOrder.status, "CANCELLED");
    } finally {
      await mcpFlow.client.close();
    }

    const normalAccountWithoutAddress = await authService.signup({
      email: `no-address-${randomBytes(10).toString("hex")}@example.test`,
      password: `Twiggy-${randomBytes(32).toString("base64url")}-test`,
      profile: {
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        default_budget: 5000,
        address: { line1: "42 Normal User Road" },
      },
    });
    const addresslessNormalUserId = verifyAccessToken(
      normalAccountWithoutAddress.token,
      tokenSecret,
    ).userId;
    userIds.add(addresslessNormalUserId);
    await authService.updateProfile(addresslessNormalUserId, { address: null });
    await assert.rejects(
      orderService.previewOrder(addresslessNormalUserId),
      (error) => error.code === "address_required",
    );

    const highValueDish = catalog.dishes.find((dish) => (
      dish.restaurant_id === targetRestaurant.id
      && dish.veg_type === "veg"
      && dish.allergens.length > 0
      && !dish.allergens.includes("peanut")
      && dish.price >= 21
    ));
    assert.ok(highValueDish, "dataset needs a safe dish that can exceed ₹2,000");
    const highValueQuantity = Math.floor(
      200_000 / Math.round(highValueDish.price * 100),
    ) + 1;
    assert.ok(highValueQuantity <= 99);
    const highValueMcpFlow = await createMcpEvalClient({ budget: 100_000 });
    try {
      mcpResult(await highValueMcpFlow.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: highValueDish.id, quantity: highValueQuantity },
      }));
      const highValuePreview = mcpResult(await highValueMcpFlow.client.callTool({
        name: "preview_order",
      }));
      assert.ok(highValuePreview.total_paise > 200_000);
      assert.equal(highValuePreview.browser_approval_required, true);
      const foreignTrack = await highValueMcpFlow.client.callTool({
        name: "track_order",
        arguments: { order_id: mcpOrderId },
      });
      assert.equal(foreignTrack.isError, true);
      assert.match(foreignTrack.content[0].text, /order_not_found/);
      const refusedOrder = await highValueMcpFlow.client.callTool({
        name: "place_order",
        arguments: {
          confirmation_id: highValuePreview.confirmation_id,
          idempotency_key: "mcp-over-2000-refusal",
        },
      });
      assert.equal(refusedOrder.isError, true);
      assert.match(refusedOrder.content[0].text, /approval_unavailable/);
    } finally {
      await highValueMcpFlow.client.close();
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

    const affordableUser = await createEvalAccessToken(cartSafeDish.price);
    const affordableAdd = await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: affordableUser.token,
    });
    assert.equal(affordableAdd.status, 200);
    const affordablePreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: affordableUser.token,
    });
    assert.equal(affordablePreviewResponse.status, 200);
    const affordablePreview = await affordablePreviewResponse.json();
    assert.equal(affordablePreview.browser_approval_required, false);
    assert.equal(
      affordablePreview.total_paise,
      Math.round(cartSafeDish.price * 100),
    );

    const otherEvalUser = await createEvalAccessToken(cartSafeDish.price);
    const foreignConfirmation = await orderRequest("/api/orders", {
      accessToken: otherEvalUser.token,
      body: {
        confirmation_id: affordablePreview.confirmation_id,
        idempotency_key: "foreign-preview-attempt",
      },
    });
    assert.equal(foreignConfirmation.status, 404);
    assert.equal(
      (await foreignConfirmation.json()).error.code,
      "confirmation_not_found",
    );

    const affordablePlacementInput = {
      confirmation_id: affordablePreview.confirmation_id,
      idempotency_key: "same-key-concurrent-placement",
    };
    const concurrentPlacements = await Promise.all([
      orderRequest("/api/orders", {
        accessToken: affordableUser.token,
        body: affordablePlacementInput,
      }),
      orderRequest("/api/orders", {
        accessToken: affordableUser.token,
        body: affordablePlacementInput,
      }),
    ]);
    assert.deepEqual(concurrentPlacements.map((response) => response.status), [201, 201]);
    const concurrentOrders = await Promise.all(
      concurrentPlacements.map((response) => response.json()),
    );
    assert.equal(concurrentOrders[0].id, concurrentOrders[1].id);
    assert.equal(concurrentOrders[0].status, "PLACED");
    const placedOrderCount = await pool.query(
      `SELECT count(*)::integer AS order_count
       FROM twiggie_commerce.orders
       WHERE user_id = $1 AND checkout_preview_id = $2`,
      [affordableUser.userId, affordablePreview.confirmation_id],
    );
    assert.equal(placedOrderCount.rows[0].order_count, 1);

    const idempotentRetry = await orderRequest("/api/orders", {
      accessToken: affordableUser.token,
      body: affordablePlacementInput,
    });
    assert.equal(idempotentRetry.status, 201);
    assert.equal((await idempotentRetry.json()).id, concurrentOrders[0].id);
    const usedConfirmation = await orderRequest("/api/orders", {
      accessToken: affordableUser.token,
      body: {
        confirmation_id: affordablePreview.confirmation_id,
        idempotency_key: "different-key-after-consumption",
      },
    });
    assert.equal(usedConfirmation.status, 409);
    assert.equal((await usedConfirmation.json()).error.code, "confirmation_used");
    const foreignTrack = await orderRequest(
      `/api/orders/${concurrentOrders[0].id}`,
      { method: "GET", accessToken: otherEvalUser.token },
    );
    assert.equal(foreignTrack.status, 404);

    const idempotencyConflictUser = await createEvalAccessToken(cartSafeDish.price);
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: idempotencyConflictUser.token,
    });
    const secondUserPreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: idempotencyConflictUser.token,
    });
    const secondUserPreview = await secondUserPreviewResponse.json();
    const secondPreviewPlacement = await orderRequest("/api/orders", {
      accessToken: idempotencyConflictUser.token,
      body: {
        confirmation_id: secondUserPreview.confirmation_id,
        idempotency_key: "same-key-concurrent-placement",
      },
    });
    assert.equal(secondPreviewPlacement.status, 201);
    const placedFromSecondPreview = await secondPreviewPlacement.json();
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: idempotencyConflictUser.token,
    });
    const thirdPreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: idempotencyConflictUser.token,
    });
    const thirdPreview = await thirdPreviewResponse.json();
    assert.notEqual(thirdPreview.confirmation_id, secondUserPreview.confirmation_id);
    const reusedKeyWithNewPreview = await orderRequest("/api/orders", {
      accessToken: idempotencyConflictUser.token,
      body: {
        confirmation_id: thirdPreview.confirmation_id,
        idempotency_key: "same-key-concurrent-placement",
      },
    });
    assert.equal(reusedKeyWithNewPreview.status, 409);
    assert.equal((await reusedKeyWithNewPreview.json()).error.code, "idempotency_conflict");
    assert.ok(placedFromSecondPreview.id);

    const expiredUser = await createEvalAccessToken(cartSafeDish.price);
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: expiredUser.token,
    });
    const expiredPreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: expiredUser.token,
    });
    const expiredPreview = await expiredPreviewResponse.json();
    const savedClock = clockValue;
    try {
      clockValue = new Date(savedClock.getTime() + 11 * 60_000);
      const expiredPlacement = await orderRequest("/api/orders", {
        accessToken: expiredUser.token,
        body: {
          confirmation_id: expiredPreview.confirmation_id,
          idempotency_key: "expired-confirmation",
        },
      });
      assert.equal(expiredPlacement.status, 410);
      assert.equal((await expiredPlacement.json()).error.code, "confirmation_expired");
    } finally {
      clockValue = savedClock;
    }

    const changedCartUser = await createEvalAccessToken(cartSafeDish.price);
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: changedCartUser.token,
    });
    const changedCartPreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: changedCartUser.token,
    });
    const changedCartPreview = await changedCartPreviewResponse.json();
    const changedCartMutation = await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: changedCartUser.token,
    });
    assert.equal(changedCartMutation.status, 200);
    const staleCartPlacement = await orderRequest("/api/orders", {
      accessToken: changedCartUser.token,
      body: {
        confirmation_id: changedCartPreview.confirmation_id,
        idempotency_key: "cart-changed-after-preview",
      },
    });
    assert.equal(staleCartPlacement.status, 409);
    assert.equal((await staleCartPlacement.json()).error.code, "cart_changed");

    const allergenChangedUser = await createEvalAccessToken(cartSafeDish.price, []);
    await cartRequest("/api/cart/items", {
      method: "POST",
      accessToken: allergenChangedUser.token,
      body: { dish_id: cartPeanutDish.id },
    });
    const allergenPreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: allergenChangedUser.token,
    });
    const allergenPreview = await allergenPreviewResponse.json();
    await authService.updateProfile(allergenChangedUser.userId, {
      allergens: ["peanut"],
    });
    const allergenBlockedPlacement = await orderRequest("/api/orders", {
      accessToken: allergenChangedUser.token,
      body: {
        confirmation_id: allergenPreview.confirmation_id,
        idempotency_key: "allergen-added-after-preview",
      },
    });
    assert.equal(allergenBlockedPlacement.status, 409);
    assert.equal((await allergenBlockedPlacement.json()).error.code, "allergen_conflict");
    const allergenBlockedOrderCount = await pool.query(
      "SELECT count(*)::integer AS order_count FROM twiggie_commerce.orders WHERE user_id = $1",
      [allergenChangedUser.userId],
    );
    assert.equal(allergenBlockedOrderCount.rows[0].order_count, 0);

    const priceChangedUser = await createEvalAccessToken(cartSafeDish.price);
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: cartSafeDish.id },
      accessToken: priceChangedUser.token,
    });
    const pricePreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: priceChangedUser.token,
    });
    const pricePreview = await pricePreviewResponse.json();
    const originalPricePaise = Math.round(cartSafeDish.price * 100);
    try {
      await pool.query(
        "UPDATE twiggie_commerce.dishes SET price_paise = $2 WHERE id = $1",
        [cartSafeDish.id, originalPricePaise + 100],
      );
      const changedPricePlacement = await orderRequest("/api/orders", {
        accessToken: priceChangedUser.token,
        body: {
          confirmation_id: pricePreview.confirmation_id,
          idempotency_key: "price-changed-after-preview",
        },
      });
      assert.equal(changedPricePlacement.status, 409);
      assert.equal((await changedPricePlacement.json()).error.code, "price_changed");
    } finally {
      await pool.query(
        "UPDATE twiggie_commerce.dishes SET price_paise = $2 WHERE id = $1",
        [cartSafeDish.id, originalPricePaise],
      );
    }

    const overBudgetMcpFlow = await createMcpEvalClient({ budget: 0 });
    try {
      mcpResult(await overBudgetMcpFlow.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: cartSafeDish.id },
      }));
      const overBudgetPreview = mcpResult(
        await overBudgetMcpFlow.client.callTool({ name: "preview_order" }),
      );
      assert.equal(overBudgetPreview.browser_approval_required, false);
      assert.equal(overBudgetPreview.over_default_budget, true);
      assert.match(overBudgetPreview.budget_warning, /default budget/i);
      assert.ok(overBudgetPreview.total_paise <= 200_000);

      const overBudgetGate = createGenieOrderGate({
        async placeOrder(input) {
          return mcpResult(await overBudgetMcpFlow.client.callTool({
            name: "place_order",
            arguments: input,
          }));
        },
      });
      overBudgetGate.recordPreview({
        conversationId: "over-budget-consent",
        confirmationId: overBudgetPreview.confirmation_id,
        assistantTurn: 2,
      });
      await assert.rejects(
        overBudgetGate.placeOrder({
          conversationId: "over-budget-consent",
          confirmationId: overBudgetPreview.confirmation_id,
          idempotencyKey: "eval-over-budget",
          userMessage: "yes",
          userRole: "user",
          userTurn: 2,
        }),
        (error) => error.code === "user_confirmation_required",
      );
      assert.equal(overBudgetGate.observeUserTurn({
        conversationId: "over-budget-consent",
        userMessage: "yes",
        userRole: "user",
        userTurn: 3,
      }), true);
      const overBudgetPlacement = await overBudgetGate.placeOrder({
        conversationId: "over-budget-consent",
        confirmationId: overBudgetPreview.confirmation_id,
        idempotencyKey: "eval-over-budget",
        userMessage: "yes",
        userRole: "user",
        userTurn: 3,
      });
      assert.equal(overBudgetPlacement.status, "PLACED");
      const overBudgetEvalOrders = await pool.query(
        "SELECT count(*)::integer AS order_count FROM twiggie_commerce.orders WHERE user_id = $1",
        [overBudgetMcpFlow.userId],
      );
      assert.equal(overBudgetEvalOrders.rows[0].order_count, 1);
    } finally {
      await overBudgetMcpFlow.client.close();
    }

    const highValueEvalUser = await createEvalAccessToken(100_000);
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: highValueDish.id, quantity: highValueQuantity },
      accessToken: highValueEvalUser.token,
    });
    const highValuePreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: highValueEvalUser.token,
    });
    const highValuePreview = await highValuePreviewResponse.json();
    assert.ok(highValuePreview.total_paise > 200_000);
    assert.ok(highValuePreview.total_paise <= highValuePreview.default_budget_paise);
    assert.equal(highValuePreview.browser_approval_required, true);
    const highValueEvalPlacement = await orderRequest("/api/orders", {
      accessToken: highValueEvalUser.token,
      body: {
        confirmation_id: highValuePreview.confirmation_id,
        idempotency_key: "eval-over-threshold",
      },
    });
    assert.equal(highValueEvalPlacement.status, 403);
    assert.equal((await highValueEvalPlacement.json()).error.code, "approval_unavailable");
    const highValueEvalOrders = await pool.query(
      "SELECT count(*)::integer AS order_count FROM twiggie_commerce.orders WHERE user_id = $1",
      [highValueEvalUser.userId],
    );
    assert.equal(highValueEvalOrders.rows[0].order_count, 0);

    const normalPassword = `Twiggy-${randomBytes(32).toString("base64url")}-test`;
    const normalEmail = `checkout-${randomBytes(10).toString("hex")}@example.test`;
    const normalAccount = await authService.signup({
      email: normalEmail,
      password: normalPassword,
      profile: {
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        default_budget: 100_000,
        address: {
          line1: "42 Browser Approval Road",
          lat: targetRestaurant.lat,
          lng: targetRestaurant.lng,
        },
      },
    });
    const normalUserId = verifyAccessToken(normalAccount.token, tokenSecret).userId;
    userIds.add(normalUserId);
    await cartRequest("/api/cart/items", {
      method: "POST",
      body: { dish_id: highValueDish.id, quantity: highValueQuantity },
      accessToken: normalAccount.token,
    });
    const browserPreviewResponse = await orderRequest("/api/orders/preview", {
      accessToken: normalAccount.token,
    });
    assert.equal(browserPreviewResponse.status, 200);
    const browserPreview = await browserPreviewResponse.json();
    assert.equal(browserPreview.browser_approval_required, true);
    assert.ok(browserPreview.total_paise > 200_000);
    const noBrowserApproval = await orderRequest("/api/orders", {
      accessToken: normalAccount.token,
      body: {
        confirmation_id: browserPreview.confirmation_id,
        idempotency_key: "must-have-browser-approval",
      },
    });
    assert.equal(noBrowserApproval.status, 409);
    assert.equal((await noBrowserApproval.json()).error.code, "browser_approval_required");

    const approvalPage = await fetch(
      `${baseUrl}/checkout/approval?confirmation_id=${browserPreview.confirmation_id}`,
    );
    assert.equal(approvalPage.status, 200);
    assert.match(approvalPage.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.match(await approvalPage.text(), /type="password"/);
    const scriptResponse = await fetch(`${baseUrl}/checkout/approval.js`);
    assert.equal(scriptResponse.status, 200);

    const crossOriginBrowserLogin = await fetch(`${baseUrl}/api/browser/session`, {
      method: "POST",
      headers: {
        origin: "https://attacker.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: normalEmail, password: normalPassword }),
    });
    assert.equal(crossOriginBrowserLogin.status, 403);
    const browserLogin = await fetch(`${baseUrl}/api/browser/session`, {
      method: "POST",
      headers: {
        origin: baseUrl,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: normalEmail, password: normalPassword }),
    });
    assert.equal(browserLogin.status, 200);
    const browserLoginBody = await browserLogin.json();
    const browserCookie = browserLogin.headers.get("set-cookie");
    assert.match(browserCookie, /HttpOnly/);
    assert.match(browserCookie, /Secure/);
    assert.match(browserCookie, /SameSite=Strict/);
    assert.equal(browserLoginBody.sessionToken, undefined);
    const cookieValue = browserCookie.split(";")[0];
    const browserPreviewFetch = await fetch(
      `${baseUrl}/api/browser/checkout-previews/${browserPreview.confirmation_id}`,
      { headers: { cookie: cookieValue } },
    );
    assert.equal(browserPreviewFetch.status, 200);
    const browserPreviewView = await browserPreviewFetch.json();
    assert.equal(browserPreviewView.total_paise, browserPreview.total_paise);
    const missingCsrf = await fetch(
      `${baseUrl}/api/browser/checkout-previews/${browserPreview.confirmation_id}/approve`,
      {
        method: "POST",
        headers: {
          origin: baseUrl,
          cookie: cookieValue,
          "x-csrf-token": "invalid",
        },
      },
    );
    assert.equal(missingCsrf.status, 403);
    assert.equal((await missingCsrf.json()).error.code, "csrf_failed");
    const approveOrder = await fetch(
      `${baseUrl}/api/browser/checkout-previews/${browserPreview.confirmation_id}/approve`,
      {
        method: "POST",
        headers: {
          origin: baseUrl,
          cookie: cookieValue,
          "x-csrf-token": browserLoginBody.csrf_token,
        },
      },
    );
    assert.equal(approveOrder.status, 200);
    const approvalResult = await approveOrder.json();
    assert.equal(approvalResult.approved, true);
    assert.equal(approvalResult.total_paise, browserPreview.total_paise);
    const approvedOrder = await orderRequest("/api/orders", {
      accessToken: normalAccount.token,
      body: {
        confirmation_id: browserPreview.confirmation_id,
        idempotency_key: "approved-through-browser",
      },
    });
    assert.equal(approvedOrder.status, 201);
    assert.equal((await approvedOrder.json()).status, "PLACED");
  } finally {
    if (server) {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
    if (userIds.size > 0) {
      await pool.query(
        "DELETE FROM twiggie_commerce.orders WHERE user_id = ANY($1::uuid[])",
        [[...userIds]],
      );
      await pool.query(
        "DELETE FROM twiggie_commerce.checkout_previews WHERE user_id = ANY($1::uuid[])",
        [[...userIds]],
      );
      await pool.query(
        "DELETE FROM twiggie_commerce.carts WHERE user_id = ANY($1::uuid[])",
        [[...userIds]],
      );
      await pool.query(
        "DELETE FROM twiggie_commerce.users WHERE id = ANY($1::uuid[])",
        [[...userIds]],
      );
    }
    await pool.end();
  }
});
