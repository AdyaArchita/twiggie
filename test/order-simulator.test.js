import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createOrderService,
  deriveSimulatedOrderStatus,
} from "../src/order-service.js";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const PREVIEW_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

function makeFakeOrderPool(initialOrder) {
  const state = {
    order: { ...initialOrder },
    events: [],
  };
  const client = {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, " ").trim();
      if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
        return { rows: [] };
      }
      if (normalized.startsWith("SELECT status, created_at FROM twiggie_commerce.orders")) {
        const [id, userId] = params;
        if (id !== state.order.id || userId !== state.order.user_id) {
          return { rows: [] };
        }
        return { rows: [{ status: state.order.status, created_at: state.order.created_at }] };
      }
      if (normalized.startsWith("SELECT id, checkout_preview_id, restaurant_id, status")) {
        const [id, userId] = params;
        if (id !== state.order.id || userId !== state.order.user_id) {
          return { rows: [] };
        }
        return { rows: [{ ...state.order }] };
      }
      if (normalized.startsWith("SELECT dish_id, dish_name AS name")) {
        return { rows: [] };
      }
      if (normalized.startsWith("INSERT INTO twiggie_commerce.order_status_events")) {
        state.events.push({
          order_id: params[0],
          previous_status: params[1],
          next_status: params[2],
          actor: normalized.includes("'SIMULATOR'") ? "SIMULATOR" : "USER",
        });
        return { rows: [] };
      }
      if (normalized.startsWith("UPDATE twiggie_commerce.orders SET status = 'CANCELLED'")) {
        state.order.status = "CANCELLED";
        state.order.updated_at = params[2];
        return { rows: [] };
      }
      if (normalized.startsWith("UPDATE twiggie_commerce.orders SET status = $3")) {
        state.order.status = params[2];
        state.order.updated_at = params[3];
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL: ${normalized}`);
    },
    release() {},
  };
  return {
    state,
    pool: {
      async connect() {
        return client;
      },
    },
  };
}

test("deriveSimulatedOrderStatus advances by elapsed time with a 5-minute PLACED window", () => {
  const created = new Date("2026-12-27T07:00:00Z");
  const atMinutes = (m) => new Date(created.getTime() + m * 60_000);

  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(0)), "PLACED");
  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(4.9)), "PLACED");
  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(5)), "ACCEPTED");
  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(10)), "PREPARING");
  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(18)), "OUT_FOR_DELIVERY");
  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(25)), "DELIVERED");
  assert.equal(deriveSimulatedOrderStatus("PLACED", created, atMinutes(120)), "DELIVERED");
  assert.equal(deriveSimulatedOrderStatus("CANCELLED", created, atMinutes(60)), "CANCELLED");
  assert.equal(deriveSimulatedOrderStatus("DELIVERED", created, atMinutes(1)), "DELIVERED");
});

test("trackOrder persists intermediate SIMULATOR events after a restart and blocks cancel after 5 minutes", async () => {
  const createdAt = new Date("2026-12-27T07:00:00Z");
  const fake = makeFakeOrderPool({
    id: ORDER_ID,
    user_id: USER_ID,
    checkout_preview_id: PREVIEW_ID,
    restaurant_id: "R073",
    status: "PLACED",
    subtotal_paise: 40900,
    total_paise: 40900,
    address_snapshot: { line1: "12 Test Rd", city: "Bengaluru" },
    created_at: createdAt,
    updated_at: createdAt,
  });

  // At 3 minutes, order is still PLACED and cancellable.
  let clock = new Date(createdAt.getTime() + 3 * 60_000);
  const service = createOrderService({ pool: fake.pool, now: () => clock });
  const trackedEarly = await service.trackOrder(USER_ID, ORDER_ID);
  assert.equal(trackedEarly.status, "PLACED");
  assert.equal(fake.state.events.length, 0);

  // Simulate process restart jumping to 12 minutes -> PREPARING with both intermediate SIMULATOR events.
  clock = new Date(createdAt.getTime() + 12 * 60_000);
  const restarted = createOrderService({ pool: fake.pool, now: () => clock });
  const trackedLater = await restarted.trackOrder(USER_ID, ORDER_ID);
  assert.equal(trackedLater.status, "PREPARING");
  assert.deepEqual(
    fake.state.events.map((e) => `${e.previous_status}->${e.next_status}:${e.actor}`),
    ["PLACED->ACCEPTED:SIMULATOR", "ACCEPTED->PREPARING:SIMULATOR"],
  );

  // Cancelling after the 5-minute window must fail with 409 order_not_cancellable.
  await assert.rejects(
    restarted.cancelOrder(USER_ID, ORDER_ID),
    (error) => error.status === 409 && error.code === "order_not_cancellable",
  );
});

test("cancelOrder succeeds within the 5-minute PLACED window and is idempotent on repeat", async () => {
  const createdAt = new Date("2026-12-27T07:00:00Z");
  const fake = makeFakeOrderPool({
    id: ORDER_ID,
    user_id: USER_ID,
    checkout_preview_id: PREVIEW_ID,
    restaurant_id: "R073",
    status: "PLACED",
    subtotal_paise: 40900,
    total_paise: 40900,
    address_snapshot: { line1: "12 Test Rd", city: "Bengaluru" },
    created_at: createdAt,
    updated_at: createdAt,
  });

  const service = createOrderService({
    pool: fake.pool,
    now: () => new Date(createdAt.getTime() + 2 * 60_000),
  });
  const first = await service.cancelOrder(USER_ID, ORDER_ID);
  assert.equal(first.status, "CANCELLED");
  const second = await service.cancelOrder(USER_ID, ORDER_ID);
  assert.equal(second.status, "CANCELLED");
  assert.equal(fake.state.events.length, 1);
  assert.equal(fake.state.events[0].actor, "USER");
});
