import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createApiServer } from "../src/server.js";

async function withServer(options, run) {
  const server = createApiServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

test("evaluation-token rate limiting ignores spoofed X-Forwarded-For prefixes", async () => {
  let issued = 0;
  const authService = {
    async createEvalToken() {
      issued += 1;
      return { token: `opaque-${issued}` };
    },
  };
  await withServer({
    authService,
    checkDatabase: async () => {},
    trustRenderProxy: true,
    rateLimits: { "/api/eval/token": { limit: 1, windowMs: 60_000 } },
  }, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/eval/token`;
    const profile = {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    };
    const first = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.91, 203.0.113.17",
      },
      body: JSON.stringify(profile),
    });
    const second = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "192.0.2.92, 203.0.113.17",
      },
      body: JSON.stringify(profile),
    });
    const third = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.91, 203.0.113.18",
      },
      body: JSON.stringify(profile),
    });

    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(third.status, 200);
    assert.equal(issued, 2);
  });
});
