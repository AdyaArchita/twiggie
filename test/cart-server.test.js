import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { AuthServiceError } from "../src/auth-service.js";
import { CartServiceError } from "../src/cart-service.js";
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
  };
}

test("cart routes authenticate and delegate each operation", async () => {
  const calls = [];
  const cartService = {
    async getCart(userId) {
      calls.push(["getCart", userId]);
      return { cart: null, items: [], subtotal_paise: 0 };
    },
    async addItem(userId, body) {
      calls.push(["addItem", userId, body]);
      return { items: [{ dish_id: body.dish_id }] };
    },
    async setQuantity(userId, dishId, body) {
      calls.push(["setQuantity", userId, dishId, body]);
      return { items: [{ dish_id: dishId, quantity: body.quantity }] };
    },
    async removeItem(userId, dishId) {
      calls.push(["removeItem", userId, dishId]);
      return { items: [] };
    },
    async clearCart(userId) {
      calls.push(["clearCart", userId]);
      return { cart: null, items: [], subtotal_paise: 0 };
    },
  };

  await withServer({
    authService: authService(),
    cartService,
    checkDatabase: async () => {},
  }, async (baseUrl) => {
    const unauthenticated = await fetch(`${baseUrl}/api/cart`);
    assert.equal(unauthenticated.status, 401);

    const headers = {
      authorization: "Bearer test-token",
      "content-type": "application/json",
    };
    const get = await fetch(`${baseUrl}/api/cart`, { headers });
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), { cart: null, items: [], subtotal_paise: 0 });

    const add = await fetch(`${baseUrl}/api/cart/items`, {
      method: "POST",
      headers,
      body: JSON.stringify({ dish_id: "D0003", quantity: 2 }),
    });
    assert.equal(add.status, 200);
    assert.deepEqual(await add.json(), { items: [{ dish_id: "D0003" }] });

    const update = await fetch(`${baseUrl}/api/cart/items/D0003`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ quantity: 3 }),
    });
    assert.equal(update.status, 200);
    assert.deepEqual(await update.json(), {
      items: [{ dish_id: "D0003", quantity: 3 }],
    });

    const remove = await fetch(`${baseUrl}/api/cart/items/D0003`, {
      method: "DELETE",
      headers: { authorization: "Bearer test-token" },
    });
    assert.equal(remove.status, 200);
    assert.deepEqual(await remove.json(), { items: [] });

    const clear = await fetch(`${baseUrl}/api/cart`, {
      method: "DELETE",
      headers: { authorization: "Bearer test-token" },
    });
    assert.equal(clear.status, 200);
    assert.deepEqual(await clear.json(), { cart: null, items: [], subtotal_paise: 0 });
    assert.deepEqual(calls.map(([method]) => method), [
      "getCart",
      "addItem",
      "setQuantity",
      "removeItem",
      "clearCart",
    ]);
  });
});

test("cart service errors return clear client errors", async () => {
  await withServer({
    authService: authService(),
    cartService: {
      async addItem() {
        throw new CartServiceError(409, "mixed_restaurants", "Clear the cart before choosing another restaurant.");
      },
    },
    checkDatabase: async () => {},
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/cart/items`, {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ dish_id: "D2107" }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      error: {
        code: "mixed_restaurants",
        message: "Clear the cart before choosing another restaurant.",
      },
    });
  });
});
