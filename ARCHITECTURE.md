# Twiggy Genie Architecture

This document describes the system **as implemented** on `master` / this branch. It covers the Commerce API, remote MCP server, Genie web agent, database schema, safety rules, trade-offs, and known limitations.

## 1. High-level components

```mermaid
flowchart LR
  User[Browser user] --> GenieUI["/genie (static HTML/CSS/JS)"]
  User --> ApprovalUI["/checkout/approval"]
  ExtMCP[External MCP client] --> MCP["POST /mcp (Bearer token)"]
  GenieUI -->|"POST /api/genie/chat (SSE)"| Agent["src/genie-agent.js"]
  Agent -->|"OpenAI-compat chat/completions"| Gemini["Gemini API (gemini-3.5-flash-lite)"]
  Agent -->|"Streamable HTTP + short-lived JWT"| MCP
  MCP --> Services["catalog / cart / order / auth services"]
  API["REST API (/api/*)"] --> Services
  Services --> DB[(Neon Postgres: twiggie_commerce)]
```

| Layer | Files | Responsibility |
|---|---|---|
| **HTTP server & routing** | `src/server.js` | Serves `/genie`, `/checkout/approval`, REST `/api/*`, `/api/genie/*`, and `/mcp` using Node's built-in `http.createServer`. |
| **Auth & sessions** | `src/auth-crypto.js`, `src/auth-service.js`, `src/client-ip.js`, `src/rate-limit.js` | scrypt password hashing, 1-hour HS256 bearer tokens, `HttpOnly`/`Secure`/`SameSite=Strict` browser sessions with CSRF tokens, per-IP rate limits. |
| **Catalog** | `src/catalog-data.js`, `src/catalog-seed.js`, `src/catalog-service.js` | Dataset validation/seeding (`120` restaurants, `3,000` dishes), profile-filtered search & menus, opening hours (`Asia/Kolkata`, `10:00–23:00 IST`), ETA = prep + straight-line travel at 20 km/h. |
| **Cart & orders** | `src/cart-service.js`, `src/order-service.js` | Single-restaurant carts, server-calculated paise pricing, 10-minute checkout preview snapshots, idempotent order placement, `> ₹2,000` browser approval gate, restart-safe order status simulator, and shared cancel logic (`cancelOrder`). |
| **MCP server** | `src/mcp-server.js`, `src/mcp-order-tool-descriptions.js` | Stateless Streamable HTTP MCP server exposing 8 tools with Ajv input & output schema validation, reusing the exact same service layer as REST. |
| **Genie web agent** | `src/genie-agent.js`, `src/genie-order-gate.js`, `src/allergens.js` | Streams Gemini responses over SSE, executes MCP tools as the signed-in user, enforces later-turn `"yes"` consent in code, canonicalizes & enforces chat-detected allergies server-side, preserves `extra_content.google.thought_signature` across tool rounds. |
| **Browser UI** | `public/genie.html`, `public/genie.css`, `public/genie.js`, `public/checkout-approval.*` | Zero-build static UI under strict CSP (`default-src 'self'`, no inline scripts/styles), live cart, collapsible MCP tool trace, allergen save-to-profile prompt, mobile drawer, and opt-in local-only mock SSE mode (disabled in production and on Render). |
| **Evaluations** | `scripts/eval.js` | Runs 25+ scripted intents against `twiggie-dev` using a fixed daytime IST clock (`12:30 IST`), plus optional live Gemini turn (`--with-agent`). |

## 2. Data model (`twiggie_commerce` schema)

Migrations live in `migrations/001_catalog.sql` through `migrations/005_browser_sessions.sql`:

- **`restaurants` / `dishes`**: Seeded from `data/restaurants.json` (`120`) and `data/dishes.json` (`3,000`). Prices stored as integer `price_paise`; `allergens` as `text[]`.
- **`users` / `user_profiles` / `user_profile_allergens` / `user_addresses`**: Supports normal accounts (email + scrypt hash) and evaluation-token users (`is_eval_user = true`).
- **`browser_sessions`**: Hashed session tokens with `authenticated_at` (for 5-minute recent-login checks on `> ₹2,000` approvals) and `revoked_at`.
- **`carts` / `cart_items`**: At most one `ACTIVE` cart per user, single restaurant, version counter for optimistic concurrency at checkout.
- **`checkout_previews` / `checkout_preview_items`**: 10-minute immutable snapshots with `cart_version`, `total_paise`, `address_snapshot`, `consumed_at`, and `budget_approved_at`/`budget_approved_total_paise`.
- **`orders` / `order_items` / `order_status_events`**: Unique `(user_id, idempotency_key)` duplicate-order guard; immutable item snapshots; append-only status events with actor `USER`, `RESTAURANT`, or `SIMULATOR`.

## 3. Request flow: chat → MCP → DB

1. User signs in via `POST /api/browser/session` (sets `HttpOnly` cookie, returns CSRF token).
2. Browser sends `POST /api/genie/chat` with same-origin `Origin`, session cookie, and `x-csrf-token`.
3. `src/server.js` validates origin/session/CSRF and mints a short-lived HS256 bearer token for the user.
4. `src/genie-agent.js` runs allergy detection (`detectAllergensInMessage`), invalidates any pending preview if new allergies appear, emits `allergen_detected` SSE so the UI can ask to save them via `POST /api/genie/profile/allergens`, and calls Gemini's OpenAI-compatible endpoint with MCP tool schemas.
5. Each requested tool executes over local Streamable HTTP `POST /mcp` with the user's bearer token (never exposing it to the browser).
6. `place_order` is routed through `src/genie-order-gate.js`, which requires an unexpired preview displayed in an earlier turn and an explicit `"yes"` in a later user turn.
7. `order-service.js` rechecks cart version, dish prices, restaurant open status, diet/allergens, and (if `total_paise > 200_000`) browser approval before inserting the order transactionally.
8. SSE frames (`conversation`, `allergen_detected`, `text`, `tool_call`, `tool_result`, `error`, `done`) stream directly to `/genie`.

## 4. Safety rules enforced in code

- **Ownership**: Every REST, MCP, and Genie request derives `user_id` strictly from the verified token/session cookie; clients can never supply a `user_id`.
- **Fail-closed allergens**: Empty/missing `allergens` (`875` of `3,000` dishes) are treated as **unverified**, never safe. When allergen restrictions are active, unverified and conflicting dishes are excluded in SQL (`catalog-service.js`), refused on cart/checkout (`cart-service.js`, `order-service.js`), and blocked server-side in `genie-agent.js` for chat-mentioned allergies.
- **Diet & open hours**: Profile diet (`veg`, `jain`, `eggetarian`, `nonveg`) and `Asia/Kolkata` opening hours (`10:00–23:00 IST`) are enforced on reads, cart mutations, and checkout.
- **Consent gate**: `src/genie-order-gate.js` blocks same-turn `place_order` calls and clears pending previews on edits, declines, or allergy changes.
- **High-value approval (`> ₹2,000`)**: Enforced in Postgres via `checkout_previews.budget_approved_at` and `budget_approved_total_paise`. Requires a normal account, recent password login (≤ 5 min), same-origin request, and CSRF token on `/checkout/approval`. Approval is strictly bound to each exact `confirmation_id`.
- **Prompt-injection defense**: Restaurant `description` fields contain untrusted text and are omitted from search/menu responses so they never reach the model.
- **No blind retries**: HTTP `429` (`model_rate_limited`), timeouts (`model_timeout`), and `place_order` are never auto-retried. `GENIE_LOCAL_MOCK` is hard-disabled whenever `NODE_ENV=production` or `RENDER=true`.
- **Tool caps**: `maximumToolRounds = 6` and `maximumToolCalls = 12` per turn.

## 5. Key trade-offs & known limitations

- **Timestamp-derived order simulator**: Status advances from `orders.created_at` (`0–5 min PLACED`, `5–10 ACCEPTED`, `10–18 PREPARING`, `18–25 OUT_FOR_DELIVERY`, `25+ DELIVERED`) and is persisted lazily on `trackOrder`/`cancelOrder`. This survives Render free-plan restarts with zero background jobs, at the cost of no push event when nobody polls.
- **REST/MCP parity**: Both `POST /api/orders/:id/cancel` and MCP `cancel_order` call the shared `orderService.cancelOrder(userId, orderId)`. Cancel is permitted only while effective status is `PLACED` (< 5 minutes).
- **In-memory chat state**: Genie conversations expire after 1 hour idle or on server restart (profile allergies saved via the consent card persist in Postgres).
- **Gemini compatibility**: Uses Google's OpenAI-compatible Chat Completions endpoint (`gemini-3.5-flash-lite`) rather than a vendor SDK to keep dependencies minimal; preserves `extra_content.google.thought_signature` across multi-turn tool calls.
- **Preference memory (partial)**: Allergies can be saved from chat to Postgres with explicit consent. Other soft preferences (cuisines, spice level) are not yet persisted.
- **Live tracking (partial)**: `track_order` returns restart-safe simulated status with a 5-phase UI timeline, but does not push updates over SSE automatically.
- **ETA model**: Straight-line haversine distance at an assumed 20 km/h (no road routing or traffic).
- **Opening hours**: Outside `10:00–23:00 IST`, real restaurants return closed; `scripts/eval.js` uses a fixed daytime test clock (`12:30 IST`) so evals remain runnable at night.
