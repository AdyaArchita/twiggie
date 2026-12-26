import assert from "node:assert/strict";
import { test } from "node:test";
import { getClientIp } from "../src/client-ip.js";
import { createRateLimiter } from "../src/rate-limit.js";

test("Render client IP comes from the final proxy-appended address", () => {
  const request = {
    socket: { remoteAddress: "10.0.0.4" },
    headers: { "x-forwarded-for": "198.51.100.90, 203.0.113.17" },
  };
  assert.equal(getClientIp(request, { trustRenderProxy: true }), "203.0.113.17");
});

test("local requests ignore spoofable forwarded headers", () => {
  const request = {
    socket: { remoteAddress: "::ffff:192.0.2.14" },
    headers: { "x-forwarded-for": "198.51.100.90" },
  };
  assert.equal(getClientIp(request, { trustRenderProxy: false }), "192.0.2.14");
});

test("invalid final forwarded address falls back to the socket peer", () => {
  const request = {
    socket: { remoteAddress: "10.0.0.4" },
    headers: { "x-forwarded-for": "198.51.100.90, not-an-ip" },
  };
  assert.equal(getClientIp(request, { trustRenderProxy: true }), "10.0.0.4");
});

test("rate limits are isolated by the supplied client identity and expire", () => {
  let now = 10_000;
  const limiter = createRateLimiter({
    limit: 1,
    windowMs: 1_000,
    now: () => now,
  });

  assert.equal(limiter.check("203.0.113.17").allowed, true);
  assert.equal(limiter.check("203.0.113.17").allowed, false);
  assert.equal(limiter.check("203.0.113.18").allowed, true);
  now += 1_000;
  assert.equal(limiter.check("203.0.113.17").allowed, true);
});
