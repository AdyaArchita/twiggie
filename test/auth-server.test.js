import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { createAuthService } from "../src/auth-service.js";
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

test("signup rejects an explicitly null address", async () => {
  const authService = createAuthService({
    pool: { connect: async () => { throw new Error("Database should not be used."); } },
    tokenSecret: randomBytes(32).toString("base64url"),
  });

  await withServer({ authService, checkDatabase: async () => {} }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "signup@example.test",
        password: "correct horse battery staple",
        profile: {
          diet: "veg",
          allergens: [],
          city: "Bengaluru",
          default_budget: 500,
          address: null,
        },
      }),
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: {
        code: "invalid_request",
        message: "A delivery address is required.",
      },
    });
  });
});

test("eval token rejects an unknown allergen and lists canonical values", async () => {
  const authService = createAuthService({
    pool: { connect: async () => { throw new Error("Database should not be used."); } },
    tokenSecret: randomBytes(32).toString("base64url"),
  });

  await withServer({ authService, checkDatabase: async () => {} }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        diet: "veg",
        allergens: ["cashew"],
        city: "Bengaluru",
        budget: 500,
      }),
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: {
        code: "invalid_request",
        message: "Allergens must be one or more of: dairy, egg, gluten, peanut, shellfish, soy, tree_nut.",
      },
    });
  });
});

test("oversized JSON request bodies receive a 413 response", async () => {
  await withServer({
    authService: {
      async createEvalToken() {
        throw new Error("Oversized body should not reach authentication.");
      },
    },
    checkDatabase: async () => {},
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget: 500,
        extra: "x".repeat(17 * 1024),
      }),
    });

    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), {
      error: {
        code: "request_too_large",
        message: "Request body is too large.",
      },
    });
  });
});

test("auth pool uses injected factory, timeouts, and one error listener", async () => {
  const previousSecret = process.env.AUTH_TOKEN_SECRET;
  process.env.AUTH_TOKEN_SECRET = randomBytes(32).toString("base64url");
  let pool;
  let poolOptions;

  try {
    await withServer({
      getDatabaseUrl: () => "postgres://twiggie-dev.invalid/db",
      createPool: (options) => {
        poolOptions = options;
        pool = new EventEmitter();
        pool.connect = async () => { throw new Error("Database should not be used."); };
        return pool;
      },
      checkDatabase: async () => {},
    }, async (baseUrl) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/me/profile`, {
          headers: { authorization: "Bearer invalid" },
        });
        assert.equal(response.status, 401);
      }

      assert.equal(poolOptions.connectionString, "postgres://twiggie-dev.invalid/db");
      assert.equal(poolOptions.connectionTimeoutMillis, 5_000);
      assert.equal(poolOptions.statement_timeout, 5_000);
      assert.equal(poolOptions.query_timeout, 5_000);
      assert.equal(pool.listenerCount("error"), 1);
    });
  } finally {
    if (previousSecret === undefined) {
      delete process.env.AUTH_TOKEN_SECRET;
    } else {
      process.env.AUTH_TOKEN_SECRET = previousSecret;
    }
  }
});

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

test("browser password login is rate limited and requires a same-origin request", async () => {
  let sessionsCreated = 0;
  const authService = {
    async createBrowserSession() {
      sessionsCreated += 1;
      return {
        sessionToken: "a".repeat(43),
        csrfToken: "csrf-token",
        expiresAt: "2026-01-01T00:30:00.000Z",
      };
    },
  };
  await withServer({
    authService,
    checkDatabase: async () => {},
    rateLimits: { "/api/browser/session": { limit: 1, windowMs: 60_000 } },
  }, async (baseUrl) => {
    const login = async (origin) => fetch(`${baseUrl}/api/browser/session`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "user@example.test", password: "not-a-real-password" }),
    });

    const crossOrigin = await login("https://attacker.example");
    assert.equal(crossOrigin.status, 403);
    const first = await login(baseUrl);
    assert.equal(first.status, 200);
    const second = await login(baseUrl);
    assert.equal(second.status, 429);
    assert.equal(sessionsCreated, 1);
  });
});
