import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { AuthServiceError, createAuthService } from "./auth-service.js";
import { CatalogServiceError, createCatalogService } from "./catalog-service.js";
import { CartServiceError, createCartService } from "./cart-service.js";
import { getClientIp } from "./client-ip.js";
import { createRateLimiter } from "./rate-limit.js";

const databaseConnectTimeoutMs = 5_000;
const databaseStatementTimeoutMs = 5_000;
const databaseProbeTimeoutMs = 8_000;

const defaultRateLimits = Object.freeze({
  "/api/eval/token": { limit: 300, windowMs: 60_000 },
  "/api/auth/login": { limit: 10, windowMs: 15 * 60_000 },
  "/api/auth/signup": { limit: 20, windowMs: 60 * 60_000 },
});

export class DatabaseNotConfiguredError extends Error {}

class DatabaseProbeTimeoutError extends Error {}

class RouteError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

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

function sendUnexpectedError(response, log, event, error) {
  reportDatabaseFailure(log, event, error);
  if (response.destroyed) {
    return;
  }
  if (response.headersSent) {
    response.destroy();
    return;
  }
  sendJson(response, 500, { status: "error" });
}

export function createApiServer({
  checkDatabase,
  getDatabaseUrl = () => process.env.DATABASE_URL,
  createPool = (options) => new Pool(options),
  log = (message) => console.error(message),
  databaseProbeTimeoutMs: probeTimeoutMs = databaseProbeTimeoutMs,
  authService = null,
  catalogService = null,
  cartService = null,
  trustRenderProxy = process.env.RENDER === "true",
  rateLimits = {},
  now = () => new Date(),
} = {}) {
  const probe = checkDatabase ?? createDatabaseProbe({ getDatabaseUrl, createPool, log });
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
  let resolvedCatalogService = catalogService;
  let resolvedCartService = cartService;
  let authPool;

  function resolveAuthService() {
    if (resolvedAuthService) {
      return resolvedAuthService;
    }
    if (
      typeof process.env.AUTH_TOKEN_SECRET !== "string"
      || Buffer.byteLength(process.env.AUTH_TOKEN_SECRET, "utf8") < 32
      || !getDatabaseUrl()
    ) {
      throw new AuthServiceError(
        503,
        "auth_not_configured",
        "Authentication is not configured.",
      );
    }

    if (!authPool) {
      authPool = createPool({
        connectionString: getDatabaseUrl(),
        max: 4,
        connectionTimeoutMillis: databaseConnectTimeoutMs,
        statement_timeout: databaseStatementTimeoutMs,
        query_timeout: databaseStatementTimeoutMs,
      });
      authPool.on("error", (error) => {
        reportDatabaseFailure(log, "database_auth_pool_error", error);
      });
    }
    resolvedAuthService = createAuthService({
      pool: authPool,
      tokenSecret: process.env.AUTH_TOKEN_SECRET,
    });
    return resolvedAuthService;
  }

  function resolveCatalogService() {
    if (resolvedCatalogService) {
      return resolvedCatalogService;
    }
    if (!authPool) {
      throw new AuthServiceError(
        503,
        "catalog_not_configured",
        "Catalog access is not configured.",
      );
    }
    resolvedCatalogService = createCatalogService({ pool: authPool, now });
    return resolvedCatalogService;
  }

  function resolveCartService() {
    if (resolvedCartService) {
      return resolvedCartService;
    }
    if (!authPool) {
      throw new AuthServiceError(
        503,
        "cart_not_configured",
        "Cart access is not configured.",
      );
    }
    resolvedCartService = createCartService({ pool: authPool, now });
    return resolvedCartService;
  }

  async function handleRequest(request, response) {
    try {
      const url = new URL(request.url, "http://localhost");
      const pathname = url.pathname;
      if (request.method === "GET" && pathname === "/api/live") {
        sendJson(response, 200, { status: "ok" });
        return;
      }

      if (request.method === "GET" && pathname === "/api/health") {
        try {
          await withTimeout(probe, probeTimeoutMs);
          sendJson(response, 200, {
            status: "ok",
            database: "connected",
            checkedAt: now().toISOString(),
          });
        } catch (error) {
          const database = error instanceof DatabaseNotConfiguredError
            ? "unconfigured"
            : "unavailable";
          if (!(error instanceof DatabaseNotConfiguredError)) {
            reportDatabaseFailure(log, "database_health_probe_failed", error);
          }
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

      const menuMatch = /^\/api\/restaurants\/([^/]+)\/menu$/.exec(pathname);
      if (
        request.method === "GET"
        && (pathname === "/api/restaurants" || menuMatch)
      ) {
        const service = resolveAuthService();
        const userId = service.authenticate(getBearerToken(request));
        const profile = await service.getProfile(userId);
        const catalog = resolveCatalogService();
        if (menuMatch) {
          let restaurantId;
          try {
            restaurantId = decodeURIComponent(menuMatch[1]);
          } catch {
            throw new RouteError(400, "invalid_path", "Restaurant id is invalid.");
          }
          sendJson(
            response,
            200,
            await catalog.getRestaurantMenu(profile, restaurantId, url),
          );
        } else {
          sendJson(
            response,
            200,
            await catalog.searchRestaurants(profile, url),
          );
        }
        return;
      }

      const cartItemMatch = /^\/api\/cart\/items\/([^/]+)$/.exec(pathname);
      if (
        pathname === "/api/cart"
        || pathname === "/api/cart/items"
        || cartItemMatch
      ) {
        const supportedMethod = pathname === "/api/cart"
          ? request.method === "GET" || request.method === "DELETE"
          : pathname === "/api/cart/items"
            ? request.method === "POST"
            : request.method === "PATCH" || request.method === "DELETE";
        if (supportedMethod) {
          const service = resolveAuthService();
          const userId = service.authenticate(getBearerToken(request));
          const cart = resolveCartService();

          if (request.method === "GET") {
            sendJson(response, 200, await cart.getCart(userId));
          } else if (request.method === "POST") {
            sendJson(response, 200, await cart.addItem(userId, await readJsonBody(request)));
          } else if (request.method === "PATCH") {
            let dishId;
            try {
              dishId = decodeURIComponent(cartItemMatch[1]);
            } catch {
              throw new RouteError(400, "invalid_path", "Dish id is invalid.");
            }
            sendJson(
              response,
              200,
              await cart.setQuantity(userId, dishId, await readJsonBody(request)),
            );
          } else if (pathname === "/api/cart/items") {
            sendJson(
              response,
              200,
              await cart.addItem(userId, await readJsonBody(request)),
            );
          } else if (cartItemMatch) {
            let dishId;
            try {
              dishId = decodeURIComponent(cartItemMatch[1]);
            } catch {
              throw new RouteError(400, "invalid_path", "Dish id is invalid.");
            }
            sendJson(response, 200, await cart.removeItem(userId, dishId));
          } else {
            sendJson(response, 200, await cart.clearCart(userId));
          }
          return;
        }
      }

      sendJson(response, 404, { error: { code: "not_found", message: "Not found." } });
    } catch (error) {
      if (
        error instanceof RouteError
        || error instanceof AuthServiceError
        || error instanceof CatalogServiceError
        || error instanceof CartServiceError
      ) {
        sendError(response, error);
        return;
      }
      sendUnexpectedError(response, log, "request_handler_failed", error);
    }
  }

  return createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      sendUnexpectedError(response, log, "request_handler_rejected", error);
    });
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
