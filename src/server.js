import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { AuthServiceError, createAuthService } from "./auth-service.js";
import { CatalogServiceError, createCatalogService } from "./catalog-service.js";
import { CartServiceError, createCartService } from "./cart-service.js";
import { OrderServiceError, createOrderService } from "./order-service.js";
import { handleMcpRequest } from "./mcp-server.js";
import { createGenieAgent, GenieAgentError } from "./genie-agent.js";
import { canonicalizeAllergens } from "./allergens.js";
import { getClientIp } from "./client-ip.js";
import { createRateLimiter } from "./rate-limit.js";

const databaseConnectTimeoutMs = 5_000;
const databaseStatementTimeoutMs = 5_000;
const databaseProbeTimeoutMs = 8_000;

const defaultRateLimits = Object.freeze({
  "/api/eval/token": { limit: 300, windowMs: 60_000 },
  "/api/auth/login": { limit: 10, windowMs: 15 * 60_000 },
  "/api/auth/signup": { limit: 20, windowMs: 60 * 60_000 },
  "/api/browser/session": { limit: 10, windowMs: 15 * 60_000 },
});

const browserSessionCookieName = "twiggie_browser_session";
const browserSessionCookiePath = "/api";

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

function sendText(response, status, body, contentType, headers = {}) {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": contentType,
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(body);
}

function getCookie(request, name) {
  const cookieHeader = request.headers.cookie;
  if (typeof cookieHeader !== "string") {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) {
      continue;
    }
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  const host = request.headers.host;
  const forwardedProtocol = request.headers["x-forwarded-proto"];
  const protocol = typeof forwardedProtocol === "string"
    ? forwardedProtocol.split(",")[0].trim()
    : request.socket.encrypted
      ? "https"
      : "http";
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new RouteError(403, "cross_origin_request", "A same-origin browser request is required.");
  }
  if (
    !host
    || !["http:", "https:"].includes(parsedOrigin.protocol)
    || parsedOrigin.host !== host
    || parsedOrigin.protocol !== `${protocol}:`
  ) {
    throw new RouteError(403, "cross_origin_request", "A same-origin browser request is required.");
  }
}

function getBrowserSessionToken(request) {
  return getCookie(request, browserSessionCookieName);
}

function sessionCookie(token) {
  return `${browserSessionCookieName}=${token}; Path=${browserSessionCookiePath}; Max-Age=1800; HttpOnly; Secure; SameSite=Strict`;
}

function expiredSessionCookie() {
  return `${browserSessionCookieName}=; Path=${browserSessionCookiePath}; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

async function requireBrowserSession(request, authService, { requireRecent = false } = {}) {
  return authService.authenticateBrowserSession(
    getBrowserSessionToken(request),
    { requireRecent },
  );
}

function requireBrowserCsrf(request, authService, sessionToken) {
  const csrfToken = request.headers["x-csrf-token"];
  if (!authService.verifyBrowserCsrfToken(sessionToken, csrfToken)) {
    throw new RouteError(403, "csrf_failed", "Refresh the approval page and try again.");
  }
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
    : status === 503
      && ["auth_not_configured", "genie_not_configured"].includes(code)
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
  orderService = null,
  trustRenderProxy = process.env.RENDER === "true",
  rateLimits = {},
  now = () => new Date(),
  genieAgent = null,
  geminiApiKey = process.env.GEMINI_API_KEY,
  geminiModel = process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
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
  let resolvedOrderService = orderService;
  let authPool;
  let server;
  const genie = genieAgent ?? createGenieAgent({
    apiKey: geminiApiKey,
    model: geminiModel,
    now: () => now().getTime(),
  });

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

  function resolveOrderService() {
    if (resolvedOrderService) {
      return resolvedOrderService;
    }
    if (!authPool) {
      throw new AuthServiceError(
        503,
        "orders_not_configured",
        "Order access is not configured.",
      );
    }
    resolvedOrderService = createOrderService({ pool: authPool, now });
    return resolvedOrderService;
  }

  function localMcpUrl() {
    const address = server?.address();
    if (!address || typeof address === "string") {
      throw new GenieAgentError(
        503,
        "mcp_unavailable",
        "Twiggy's commerce tools are not ready yet. Try again shortly.",
      );
    }
    return `http://127.0.0.1:${address.port}/mcp`;
  }

  function writeSse(response, event, data) {
    if (response.destroyed || !response.writable) {
      throw new GenieAgentError(499, "client_disconnected", "The chat connection closed.");
    }
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  async function handleRequest(request, response) {
    try {
      const url = new URL(request.url, "http://localhost");
      const pathname = url.pathname;
      if (pathname === "/mcp") {
        if (!["POST", "GET", "DELETE"].includes(request.method)) {
          response.writeHead(405, { allow: "GET, POST, DELETE" });
          response.end();
          return;
        }
        const auth = resolveAuthService();
        const userId = auth.authenticate(getBearerToken(request));
        await handleMcpRequest(request, response, {
          userId,
          authService: auth,
          catalogService: resolveCatalogService(),
          cartService: resolveCartService(),
          orderService: resolveOrderService(),
          log,
        });
        return;
      }

      if (request.method === "GET" && pathname === "/api/live") {
        sendJson(response, 200, { status: "ok" });
        return;
      }

      if (request.method === "GET" && pathname === "/api/genie/ui-config") {
        const localMockEnabled = process.env.NODE_ENV !== "production"
          && process.env.RENDER !== "true"
          && process.env.GENIE_LOCAL_MOCK === "true";
        sendJson(response, 200, { local_mock_enabled: localMockEnabled });
        return;
      }

      if (request.method === "GET" && pathname === "/genie") {
        const page = await readFile(new URL("../public/genie.html", import.meta.url));
        sendText(response, 200, page, "text/html; charset=utf-8", {
          "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
          "referrer-policy": "no-referrer",
        });
        return;
      }
      if (request.method === "GET" && pathname === "/genie.js") {
        const script = await readFile(new URL("../public/genie.js", import.meta.url));
        sendText(response, 200, script, "text/javascript; charset=utf-8", {
          "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'",
          "referrer-policy": "no-referrer",
        });
        return;
      }
      if (request.method === "GET" && pathname === "/genie.css") {
        const style = await readFile(new URL("../public/genie.css", import.meta.url));
        sendText(response, 200, style, "text/css; charset=utf-8", {
          "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'",
          "referrer-policy": "no-referrer",
        });
        return;
      }

      if (request.method === "GET" && pathname === "/api/genie/cart") {
        const auth = resolveAuthService();
        const { accessToken } = await auth.issueBrowserSessionAccessToken(
          getBrowserSessionToken(request),
        );
        const cart = await genie.viewCart({
          accessToken,
          mcpUrl: localMcpUrl(),
          signal: AbortSignal.timeout(20_000),
        });
        sendJson(response, 200, cart);
        return;
      }

      if (request.method === "POST" && pathname === "/api/genie/profile/allergens") {
        requireSameOrigin(request);
        const auth = resolveAuthService();
        const sessionToken = getBrowserSessionToken(request);
        const userId = await requireBrowserSession(request, auth);
        requireBrowserCsrf(request, auth, sessionToken);
        const body = await readJsonBody(request, 4 * 1024);
        if (
          Object.keys(body).some((field) => field !== "allergens")
          || !Array.isArray(body.allergens)
          || body.allergens.length === 0
          || body.allergens.length > 32
          || body.allergens.some((item) => typeof item !== "string")
        ) {
          throw new RouteError(
            400,
            "invalid_request",
            "Supply a non-empty list of allergens to save.",
          );
        }
        const canonical = canonicalizeAllergens(body.allergens);
        if (canonical.length === 0) {
          throw new RouteError(
            400,
            "invalid_request",
            "No supported allergens were provided.",
          );
        }
        const current = await auth.getProfile(userId);
        const merged = canonicalizeAllergens([
          ...(Array.isArray(current?.allergens) ? current.allergens : []),
          ...canonical,
        ]);
        const updated = await auth.updateProfile(userId, { allergens: merged });
        sendJson(response, 200, { allergens: updated.allergens });
        return;
      }

      if (request.method === "POST" && pathname === "/api/genie/chat") {
        requireSameOrigin(request);
        const auth = resolveAuthService();
        const sessionToken = getBrowserSessionToken(request);
        const { userId, accessToken } = await auth.issueBrowserSessionAccessToken(sessionToken);
        requireBrowserCsrf(request, auth, sessionToken);
        if (!genie.isConfigured()) {
          throw new GenieAgentError(
            503,
            "genie_not_configured",
            "Genie chat is not configured on this server.",
          );
        }
        const body = await readJsonBody(request, 8 * 1024);
        if (
          Object.keys(body).some((field) => !["conversation_id", "message"].includes(field))
          || typeof body.message !== "string"
          || body.message.trim().length === 0
          || body.message.length > 2000
        ) {
          throw new RouteError(
            400,
            "invalid_request",
            "Send a message between 1 and 2,000 characters.",
          );
        }
        const conversationId = genie.getConversationId(userId, body.conversation_id);
        response.writeHead(200, {
          "cache-control": "no-cache, no-transform",
          "connection": "keep-alive",
          "content-type": "text/event-stream; charset=utf-8",
          "x-accel-buffering": "no",
          "x-content-type-options": "nosniff",
        });
        response.flushHeaders?.();
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        writeSse(response, "conversation", { conversation_id: conversationId });
        try {
          await genie.runTurn({
            userId,
            conversationId,
            message: body.message,
            accessToken,
            mcpUrl: localMcpUrl(),
            signal: controller.signal,
            sendEvent: (event, data) => writeSse(response, event, data),
          });
          writeSse(response, "done", {});
        } catch (error) {
          if (!controller.signal.aborted && !response.destroyed) {
            const code = typeof error?.code === "string" ? error.code : "genie_failed";
            log(`genie_turn_failed code=${code}`);
            writeSse(response, "error", {
              code,
              message: error instanceof GenieAgentError
                ? error.message
                : "Genie could not complete this request. Try again.",
            });
          }
        } finally {
          if (!response.destroyed) {
            response.end();
          }
        }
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

      if (request.method === "GET" && pathname === "/checkout/approval") {
        const page = await readFile(new URL("../public/checkout-approval.html", import.meta.url));
        sendText(response, 200, page, "text/html; charset=utf-8", {
          "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
          "referrer-policy": "no-referrer",
        });
        return;
      }
      if (request.method === "GET" && pathname === "/checkout/approval.js") {
        const script = await readFile(new URL("../public/checkout-approval.js", import.meta.url));
        sendText(response, 200, script, "text/javascript; charset=utf-8", {
          "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'",
          "referrer-policy": "no-referrer",
        });
        return;
      }
      if (request.method === "GET" && pathname === "/checkout/approval.css") {
        const style = await readFile(new URL("../public/checkout-approval.css", import.meta.url));
        sendText(response, 200, style, "text/css; charset=utf-8", {
          "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'",
          "referrer-policy": "no-referrer",
        });
        return;
      }

      if (request.method === "POST" && rateLimiters.has(pathname)) {
        if (pathname === "/api/browser/session") {
          requireSameOrigin(request);
        }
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
        } else if (pathname === "/api/browser/session") {
          const session = await service.createBrowserSession(body);
          sendJson(
            response,
            200,
            { csrf_token: session.csrfToken, expires_at: session.expiresAt },
            { "set-cookie": sessionCookie(session.sessionToken) },
          );
        } else {
          sendJson(response, 200, await service.createEvalToken(body));
        }
        return;
      }

      if (pathname === "/api/browser/session" && request.method === "GET") {
        const auth = resolveAuthService();
        const sessionToken = getBrowserSessionToken(request);
        await auth.authenticateBrowserSession(sessionToken);
        sendJson(response, 200, {
          csrf_token: auth.createBrowserCsrfToken(sessionToken),
        });
        return;
      }
      if (pathname === "/api/browser/session/logout" && request.method === "POST") {
        requireSameOrigin(request);
        const auth = resolveAuthService();
        const sessionToken = getBrowserSessionToken(request);
        await auth.authenticateBrowserSession(sessionToken);
        requireBrowserCsrf(request, auth, sessionToken);
        await auth.revokeBrowserSession(sessionToken);
        sendJson(
          response,
          200,
          { logged_out: true },
          { "set-cookie": expiredSessionCookie() },
        );
        return;
      }

      const browserApprovalMatch =
        /^\/api\/browser\/checkout-previews\/([^/]+)(?:\/approve)?$/.exec(pathname);
      if (browserApprovalMatch) {
        const approve = pathname.endsWith("/approve");
        const methodAllowed = approve
          ? request.method === "POST"
          : request.method === "GET";
        if (methodAllowed) {
          if (approve) {
            requireSameOrigin(request);
          }
          const auth = resolveAuthService();
          const sessionToken = getBrowserSessionToken(request);
          const userId = await requireBrowserSession(
            request,
            auth,
            { requireRecent: true },
          );
          if (approve) {
            requireBrowserCsrf(request, auth, sessionToken);
          }
          let confirmationId;
          try {
            confirmationId = decodeURIComponent(browserApprovalMatch[1]);
          } catch {
            throw new RouteError(400, "invalid_path", "Confirmation id is invalid.");
          }
          const orders = resolveOrderService();
          if (approve) {
            sendJson(
              response,
              200,
              await orders.approvePreview(userId, confirmationId),
            );
          } else {
            sendJson(
              response,
              200,
              await orders.getBrowserApprovalPreview(userId, confirmationId),
            );
          }
          return;
        }
      }

      if (pathname === "/api/orders/preview" && request.method === "POST") {
        const auth = resolveAuthService();
        const userId = auth.authenticate(getBearerToken(request));
        const body = await readJsonBody(request);
        if (Object.keys(body).length > 0) {
          throw new RouteError(400, "invalid_request", "Preview requests do not accept fields.");
        }
        sendJson(response, 200, await resolveOrderService().previewOrder(userId));
        return;
      }
      if (pathname === "/api/orders" && request.method === "POST") {
        const auth = resolveAuthService();
        const userId = auth.authenticate(getBearerToken(request));
        sendJson(
          response,
          201,
          await resolveOrderService().placeOrder(userId, await readJsonBody(request)),
        );
        return;
      }
      const orderCancelMatch = /^\/api\/orders\/([^/]+)\/cancel$/.exec(pathname);
      if (orderCancelMatch && request.method === "POST") {
        const auth = resolveAuthService();
        const userId = auth.authenticate(getBearerToken(request));
        let orderId;
        try {
          orderId = decodeURIComponent(orderCancelMatch[1]);
        } catch {
          throw new RouteError(400, "invalid_path", "Order id is invalid.");
        }
        sendJson(response, 200, await resolveOrderService().cancelOrder(userId, orderId));
        return;
      }
      const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(pathname);
      if (orderMatch && request.method === "GET") {
        const auth = resolveAuthService();
        const userId = auth.authenticate(getBearerToken(request));
        let orderId;
        try {
          orderId = decodeURIComponent(orderMatch[1]);
        } catch {
          throw new RouteError(400, "invalid_path", "Order id is invalid.");
        }
        sendJson(response, 200, await resolveOrderService().trackOrder(userId, orderId));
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
        || error instanceof OrderServiceError
        || error instanceof GenieAgentError
      ) {
        sendError(response, error);
        return;
      }
      sendUnexpectedError(response, log, "request_handler_failed", error);
    }
  }

  server = createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      sendUnexpectedError(response, log, "request_handler_rejected", error);
    });
  });
  return server;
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
