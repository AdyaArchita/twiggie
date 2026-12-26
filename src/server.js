import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";

const databaseConnectTimeoutMs = 5_000;
const databaseStatementTimeoutMs = 5_000;
const databaseProbeTimeoutMs = 8_000;

export class DatabaseNotConfiguredError extends Error {}

class DatabaseProbeTimeoutError extends Error {}

function reportDatabaseFailure(log, event, error) {
  const errorCode = typeof error?.code === "string" && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code
    : "unknown";
  log(`${event} code=${errorCode}`);
}

function createDatabaseProbe({ getDatabaseUrl, createPool, log }) {
  let pool;

  return async () => {
    const connectionString = getDatabaseUrl();
    if (!connectionString) {
      throw new DatabaseNotConfiguredError();
    }

    if (!pool) {
      pool = createPool({
        connectionString,
        connectionTimeoutMillis: databaseConnectTimeoutMs,
        statement_timeout: databaseStatementTimeoutMs,
      });
      pool.on("error", (error) => {
        reportDatabaseFailure(log, "database_idle_client_error", error);
      });
    }

    await pool.query({
      text: "SELECT 1",
      query_timeout: databaseStatementTimeoutMs,
    });
  };
}

async function withTimeout(action, timeoutMs) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(action),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DatabaseProbeTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createHealthServer({
  checkDatabase,
  getDatabaseUrl = () => process.env.DATABASE_URL,
  createPool = (options) => new Pool(options),
  log = (message) => console.error(message),
  databaseProbeTimeoutMs: probeTimeoutMs = databaseProbeTimeoutMs,
  now = () => new Date(),
} = {}) {
  const probe = checkDatabase ?? createDatabaseProbe({ getDatabaseUrl, createPool, log });

  async function handleRequest(request, response) {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      if (request.method === "GET" && pathname === "/api/live") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: "ok" }));
        return;
      }

      if (request.method !== "GET" || pathname !== "/api/health") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Not found" }));
        return;
      }

      try {
        await withTimeout(probe, probeTimeoutMs);
      } catch (error) {
        const database = error instanceof DatabaseNotConfiguredError
          ? "unconfigured"
          : "unavailable";
        if (!(error instanceof DatabaseNotConfiguredError)) {
          reportDatabaseFailure(log, "database_health_probe_failed", error);
        }
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ status: "error", database }));
        return;
      }

      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        status: "ok",
        database: "connected",
        checkedAt: now().toISOString(),
      }));
    } catch (error) {
      reportDatabaseFailure(log, "request_handler_failed", error);
      if (response.destroyed) {
        return;
      }
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "error" }));
    }
  }

  return createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      reportDatabaseFailure(log, "request_handler_rejected", error);
      if (response.destroyed) {
        return;
      }
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "error" }));
    });
  });
}

const port = Number(process.env.PORT ?? 3000);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createHealthServer().listen(port, "0.0.0.0", () => {
    console.log(`Twiggy health service listening on port ${port}`);
  });
}
