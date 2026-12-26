import assert from "node:assert/strict";
import { test } from "node:test";
import { isRestaurantOpenNow } from "../src/catalog-service.js";

test("opening hours use Asia/Kolkata and include cross-midnight intervals", () => {
  const restaurant = { is_open: true, open_hours: "18:00-02:00" };

  assert.equal(
    isRestaurantOpenNow(restaurant, new Date("2026-01-01T12:29:00.000Z")),
    false,
  );
  assert.equal(
    isRestaurantOpenNow(restaurant, new Date("2026-01-01T12:30:00.000Z")),
    true,
  );
  assert.equal(
    isRestaurantOpenNow(restaurant, new Date("2026-01-01T20:29:00.000Z")),
    true,
  );
  assert.equal(
    isRestaurantOpenNow(restaurant, new Date("2026-01-01T20:30:00.000Z")),
    false,
  );
});

test("a restaurant marked closed stays closed during its listed hours", () => {
  assert.equal(
    isRestaurantOpenNow(
      { is_open: false, open_hours: "10:00-23:00" },
      new Date("2026-01-01T10:00:00.000Z"),
    ),
    false,
  );
});
