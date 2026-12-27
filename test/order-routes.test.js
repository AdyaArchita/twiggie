import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { AuthServiceError } from "../src/auth-service.js";
import { OrderServiceError } from "../src/order-service.js";
import { createApiServer } from "../src/server.js";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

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

test("POST /api/orders/:id/cancel requires bearer auth and delegates to shared orderService.cancelOrder", async () => {
  const calls = [];
  const authService = {
    authenticate(token) {
      if (token !== "valid-user-token") {
        throw new AuthServiceError(401, "invalid_token", "Invalid token.");
      }
      return "user-1";
    },
  };
  const orderService = {
    async cancelOrder(userId, orderId) {
      calls.push({ userId, orderId });
      if (orderId === "not-cancellable") {
        throw new OrderServiceError(
          409,
          "order_not_cancellable",
          "An order can only be cancelled before preparation begins.",
        );
      }
      return { id: orderId, status: "CANCELLED" };
    },
  };

  await withServer({ authService, orderService, checkDatabase: async () => {} }, async (baseUrl) => {
    const unauth = await fetch(`${baseUrl}/api/orders/${ORDER_ID}/cancel`, {
      method: "POST",
    });
    assert.equal(unauth.status, 401);

    const cancelled = await fetch(`${baseUrl}/api/orders/${ORDER_ID}/cancel`, {
      method: "POST",
      headers: { authorization: "Bearer valid-user-token" },
    });
    assert.equal(cancelled.status, 200);
    assert.deepEqual(await cancelled.json(), { id: ORDER_ID, status: "CANCELLED" });

    const conflict = await fetch(`${baseUrl}/api/orders/not-cancellable/cancel`, {
      method: "POST",
      headers: { authorization: "Bearer valid-user-token" },
    });
    assert.equal(conflict.status, 409);
    const body = await conflict.json();
    assert.equal(body.error.code, "order_not_cancellable");
  });

  assert.deepEqual(calls, [
    { userId: "user-1", orderId: ORDER_ID },
    { userId: "user-1", orderId: "not-cancellable" },
  ]);
});
