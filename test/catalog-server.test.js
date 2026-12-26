import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { AuthServiceError } from "../src/auth-service.js";
import { CatalogServiceError } from "../src/catalog-service.js";
import { createApiServer } from "../src/server.js";

async function withServer(options, run) {
  const server = createApiServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

function authService() {
  return {
    authenticate(token) {
      if (token !== "test-token") {
        throw new AuthServiceError(401, "invalid_token", "Access token is invalid or expired.");
      }
      return "user-1";
    },
    async getProfile(userId) {
      assert.equal(userId, "user-1");
      return { city: "Bengaluru" };
    },
  };
}

test("catalog routes authenticate and delegate search and menu requests", async () => {
  const calls = [];
  const catalogService = {
    async searchRestaurants(profile, url) {
      calls.push({ operation: "search", profile, url });
      return { items: [], page: Number(url.searchParams.get("page")), total: 0 };
    },
    async getRestaurantMenu(profile, restaurantId, url) {
      calls.push({ operation: "menu", profile, restaurantId, url });
      return { restaurant: { id: restaurantId }, items: [] };
    },
  };

  await withServer({
    authService: authService(),
    catalogService,
    checkDatabase: async () => {},
  }, async (baseUrl) => {
    const unauthorized = await fetch(`${baseUrl}/api/restaurants`);
    assert.equal(unauthorized.status, 401);

    const headers = { authorization: "Bearer test-token" };
    const search = await fetch(`${baseUrl}/api/restaurants?page=2&limit=5`, { headers });
    assert.equal(search.status, 200);
    assert.deepEqual(await search.json(), { items: [], page: 2, total: 0 });
    assert.equal(calls[0].operation, "search");
    assert.equal(calls[0].url.searchParams.get("limit"), "5");

    const menu = await fetch(`${baseUrl}/api/restaurants/R001/menu?limit=10`, { headers });
    assert.equal(menu.status, 200);
    assert.deepEqual(await menu.json(), {
      restaurant: { id: "R001" },
      items: [],
    });
    assert.equal(calls[1].operation, "menu");
    assert.equal(calls[1].restaurantId, "R001");
  });
});

test("catalog service errors preserve their HTTP status and recovery message", async () => {
  await withServer({
    authService: authService(),
    catalogService: {
      async searchRestaurants() {
        throw new CatalogServiceError(400, "invalid_query", "page must be a whole number.");
      },
    },
    checkDatabase: async () => {},
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/restaurants?page=abc`, {
      headers: { authorization: "Bearer test-token" },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: { code: "invalid_query", message: "page must be a whole number." },
    });
  });
});
