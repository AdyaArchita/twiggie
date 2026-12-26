import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { AuthServiceError, createAuthService } from "./auth-service.js";
import { getClientIp } from "./client-ip.js";
import { createRateLimiter } from "./rate-limit.js";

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

const defaultRateLimits = Object.freeze({
  "/api/eval/token": { limit: 300, windowMs: 60_000 },
  "/api/auth/login": { limit: 10, windowMs: 15 * 60_000 },
  "/api/auth/signup": { limit: 20, windowMs: 60 * 60_000 },
});

class RouteError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request, maxBytes = 16 * 1024) {
  const contentType = request.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new RouteError(415, "unsupported_media_type", "Send a JSON request body.");
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new RouteError(413, "request_too_large", "Request body is too large.");
    }
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RouteError(400, "invalid_json", "Request body must be valid JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new RouteError(400, "invalid_json", "Request body must be a JSON object.");
  }
  return body;
}

function getBearerToken(request) {
  const authorization = request.headers.authorization;
  const match = typeof authorization === "string"
    ? /^Bearer\s+([^\s]+)$/i.exec(authorization)
    : null;
  if (!match) {
    throw new AuthServiceError(401, "authentication_required", "A bearer token is required.");
  }
  return match[1];
}

function sendError(response, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const code = typeof error?.code === "string" ? error.code : "internal_error";
  const message = status < 500
    ? error.message
    : status === 503 && code === "auth_not_configured"
      ? error.message
      : "Internal server error.";
  sendJson(response, status, { error: { code, message } });
}

export function createApiServer({
  checkDatabase = probeDatabase,
  authService = null,
  trustRenderProxy = process.env.RENDER === "true",
  rateLimits = {},
  now = () => new Date(),
} = {}) {
  const limits = { ...defaultRateLimits, ...rateLimits };
  const rateLimiters = new Map(
    Object.entries(limits).map(([route, config]) => [
      route,
      createRateLimiter({
        ...config,
        now: () => now().getTime(),
      }),
    ]),
  );
  let resolvedAuthService = authService;
  let authPool;

  function resolveAuthService() {
    if (resolvedAuthService) {
      return resolvedAuthService;
    }
    if (
      typeof process.env.AUTH_TOKEN_SECRET !== "string"
      || Buffer.byteLength(process.env.AUTH_TOKEN_SECRET, "utf8") < 32
    ) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication is not configured.",
      );
    }
    if (!process.env.DATABASE_URL) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication is not configured.",
      );
    }

    authPool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
    resolvedAuthService = createAuthService({
      pool: authPool,
      tokenSecret: process.env.AUTH_TOKEN_SECRET,
    });
    return resolvedAuthService;
  }

  return createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    try {
      if (request.method === "GET" && pathname === "/api/health") {
        try {
          await checkDatabase();
          sendJson(response, 200, {
            status: "ok",
            database: "connected",
            checkedAt: now().toISOString(),
          });
        } catch (error) {
          const database = error instanceof DatabaseNotConfiguredError
            ? "unconfigured"
            : "unavailable";
          sendJson(response, 503, { status: "error", database });
        }
        return;
      }

      if (request.method === "POST" && rateLimiters.has(pathname)) {
        const clientIp = getClientIp(request, { trustRenderProxy });
        const limitResult = rateLimiters.get(pathname).check(`${pathname}:${clientIp}`);
        if (!limitResult.allowed) {
          sendJson(
            response,
            429,
            { error: { code: "rate_limited", message: "Too many requests. Try again later." } },
            { "retry-after": String(limitResult.retryAfterSeconds) },
          );
          return;
        }

        const body = await readJsonBody(request);
        const service = resolveAuthService();
        if (pathname === "/api/auth/signup") {
          sendJson(response, 201, await service.signup(body));
        } else if (pathname === "/api/auth/login") {
          sendJson(response, 200, await service.login(body));
        } else {
          sendJson(response, 200, await service.createEvalToken(body));
        }
        return;
      }

      if (
        (request.method === "GET" || request.method === "PATCH")
        && pathname === "/api/me/profile"
      ) {
        const service = resolveAuthService();
        const userId = service.authenticate(getBearerToken(request));
        if (request.method === "GET") {
          sendJson(response, 200, await service.getProfile(userId));
        } else {
          sendJson(response, 200, await service.updateProfile(userId, await readJsonBody(request)));
        }
        return;
      }

      sendJson(response, 404, { error: { code: "not_found", message: "Not found." } });
    } catch (error) {
      sendError(response, error);
    }
  });
}

export function createHealthServer(options = {}) {
  return createApiServer(options);
}

const port = Number(process.env.PORT ?? 3000);
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApiServer().listen(port, "0.0.0.0", () => {
    console.log(`Twiggy API listening on port ${port}`);
  });
}
