import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";

export class DatabaseNotConfiguredError extends Error {}

let pool;

async function probeDatabase() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new DatabaseNotConfiguredError();
  }

  pool ??= new Pool({ connectionString });
  await pool.query("SELECT 1");
}

export function createHealthServer({
  checkDatabase = probeDatabase,
  now = () => new Date(),
} = {}) {
  return createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (request.method !== "GET" || pathname !== "/api/health") {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    try {
      await checkDatabase();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        status: "ok",
        database: "connected",
        checkedAt: now().toISOString(),
      }));
    } catch (error) {
      const database = error instanceof DatabaseNotConfiguredError
        ? "unconfigured"
        : "unavailable";
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "error", database }));
    }
  });
}

const port = Number(process.env.PORT ?? 3000);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createHealthServer().listen(port, "0.0.0.0", () => {
    console.log(`Twiggy health service listening on port ${port}`);
  });
}
