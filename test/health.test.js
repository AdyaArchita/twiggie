import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import {
  createHealthServer,
  DatabaseNotConfiguredError,
} from "../src/server.js";

async function withServer(options, run) {
  const server = createHealthServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("health reports success only after the database probe succeeds", async () => {
  let checks = 0;
  await withServer({
    checkDatabase: async () => { checks += 1; },
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ok",
      database: "connected",
      checkedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(checks, 1);
  });
});

test("health reports database configuration and connection failures without details", async () => {
  for (const [error, expected] of [
    [new DatabaseNotConfiguredError(), "unconfigured"],
    [new Error("private database diagnostic"), "unavailable"],
  ]) {
    await withServer({
      checkDatabase: async () => { throw error; },
      log: () => {},
    }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/health`);
      assert.equal(response.status, 503);
      const body = await response.text();
      assert.deepEqual(JSON.parse(body), { status: "error", database: expected });
      assert.doesNotMatch(body, /private database diagnostic/);
    });
  }
});

test("other paths do not run the database probe", async () => {
  let checks = 0;
  await withServer({ checkDatabase: async () => { checks += 1; } }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 404);
    assert.equal(checks, 0);
  });
});

test("liveness endpoint returns 200 without probing the database", async () => {
  let checks = 0;
  await withServer({
    checkDatabase: async () => { checks += 1; },
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/live`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
    assert.equal(checks, 0);
  });
});

test("health returns 503 when the database probe exceeds its deadline", async () => {
  await withServer({
    checkDatabase: () => new Promise(() => {}),
    databaseProbeTimeoutMs: 25,
    log: () => {},
  }, async (baseUrl) => {
    const startedAt = performance.now();
    const response = await fetch(`${baseUrl}/api/health`);
    const durationMs = performance.now() - startedAt;

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: "error", database: "unavailable" });
    assert.ok(durationMs < 500);
  });
});

test("idle pool errors are observed and logged without diagnostic details", async () => {
  const pool = new EventEmitter();
  pool.query = async () => {};
  const messages = [];

  await withServer({
    getDatabaseUrl: () => "postgres://test.invalid/db",
    createPool: () => pool,
    log: (message) => messages.push(message),
  }, async (baseUrl) => {
    const firstProbe = await fetch(`${baseUrl}/api/health`);
    assert.equal(firstProbe.status, 200);
    assert.equal(pool.listenerCount("error"), 1);

    const idleError = new Error("connection details must not be logged");
    idleError.code = "ECONNRESET";
    pool.emit("error", idleError);

    const secondProbe = await fetch(`${baseUrl}/api/health`);
    assert.equal(secondProbe.status, 200);
    assert.match(messages[0], /database_idle_client_error code=ECONNRESET/);
    assert.doesNotMatch(messages[0], /connection details/);
  });
});
