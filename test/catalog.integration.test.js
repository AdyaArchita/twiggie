import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { loadCatalogData } from "../src/catalog-data.js";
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
    server = createApiServer({
      authService,
      catalogService,
      checkDatabase: async () => {},
      trustRenderProxy: false,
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
