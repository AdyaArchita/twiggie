# Twiggy Genie

This repository contains the Twiggy commerce API, authenticated Streamable
HTTP MCP server at `/mcp`, and Genie, Twiggy's browser-based food-ordering
assistant at `/genie`. Genie uses the same MCP tools as outside clients and
enforces its later-turn checkout consent gate in server-side code.

**Live app:** https://twiggie.onrender.com/genie  
**MCP endpoint:** `https://twiggie.onrender.com/mcp` (bearer token from `POST /api/eval/token`)

> Restaurants are open 10:00–23:00 IST, so ordering works only in that window.
> The free-plan server may be slow on the first request.

## Health endpoint

`GET /api/health` runs `SELECT 1` against Postgres and reports:

- `200` with `{"status":"ok","database":"connected"}` when the database is reachable.
- `503` with a non-sensitive database status when `DATABASE_URL` is missing or
  the connection fails.

## Deploy

The Render Blueprint in `render.yaml` creates a Node web service and uses this
endpoint as its health check. Set `DATABASE_URL` to the connection string for
the Neon Postgres database during service setup. Do not commit the connection
string or place it in source control.

After deployment, verify `https://<render-service>.onrender.com/api/health`
returns HTTP 200 and `database: "connected"`.

## Local checks

Requires Node.js 22 or later.

```sh
npm ci
npm test
npm start
```

For Genie chat, set `GEMINI_API_KEY` in the server environment. Optionally set
`GEMINI_MODEL`; it defaults to `gemini-3.5-flash-lite`. The web client never
receives either value; the server calls Gemini's OpenAI-compatible Chat
Completions API at
`https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` and
connects to the local `/mcp` endpoint using a short-lived token minted from the
signed-in user's HttpOnly browser session. Genie requires the database to be
migrated and seeded as described below.

### Local UI demo (no Gemini or database)

To exercise the chat layout and sample SSE flow without an account, database or
Gemini key, opt in when starting the local server:

```powershell
$env:GENIE_LOCAL_MOCK = "true"
npm start
```

Open `http://localhost:3000/genie` and choose **Try the local demo**. This mode
shows a persistent local-demo label and uses browser-only sample restaurant,
menu, cart and order data. It can simulate a high-value approval preview, a
model-busy response and order-status updates; it never calls the chat, cart or
order APIs and cannot approve or submit an actual order. The simulated order
also requires a preview followed by “yes” in a later turn. The server only
exposes this mode when explicitly enabled outside production; it is always
disabled when `NODE_ENV=production` or Render's `RENDER=true` is present.
`GENIE_LOCAL_MOCK` is not a production setting.

To try Genie locally:

1. Configure `DATABASE_URL`, `AUTH_TOKEN_SECRET` (at least 32 bytes), and
   `GEMINI_API_KEY` in your local server environment. Set `GEMINI_MODEL` only
   if you want to override the default. Never put these values in a browser
   bundle or commit them.
2. Run `npm start` and open `http://localhost:3000/genie`.
3. Use **Create account** to register with an address and profile, or **Sign
   in** with an existing normal account. Evaluation-token accounts cannot
   create browser sessions.
4. Ask for food, inspect the visible tool trace and cart, then review the order
   preview. Genie only calls `place_order` after a separate, explicit “yes” in a
   later chat turn. Above ₹2,000, the existing first-party browser approval is
   still required; a chat confirmation does not replace it.

The chat endpoint streams server-sent events from `POST /api/genie/chat`. It
requires the browser session cookie, same-origin request and CSRF token. The
agent's conversations are in-memory, scoped to the authenticated user, and
expire after an hour; start a new chat if the server restarts or a conversation
expires. Gemini rate limits are shown as “Gemini is busy right now. Please try
again shortly.” Genie does not blindly retry a rate-limited request or repeat
`place_order`; if a response is interrupted after an order tool succeeded,
check order status before asking again. Stopping a response does not undo an
order action that already completed.

## Commerce database foundation

The migrations and seed scripts use the `twiggie_commerce` schema and accept
`DATABASE_URL` only when `NEON_BRANCH_NAME=twiggie-dev`. They do not load
connection strings from files or print them. Run them only with the development
branch connection:

```powershell
npm run db:migrate
npm run db:seed
$env:RUN_DB_INTEGRATION = "1"
npm run test:db
```

The seed source is `data/restaurants.json` and `data/dishes.json`. Seeding is
transactional and repeatable; it upserts the provided dataset IDs and verifies
the expected 120 restaurants and 3,000 dishes.

## Authentication and profiles

Authentication uses scrypt password hashes and one-hour HS256 bearer tokens.
Set `AUTH_TOKEN_SECRET` to a random value of at least 32 bytes in the runtime
environment; never commit it. Auth routes return generic errors and do not log
passwords or tokens.

- `POST /api/auth/signup` creates a user, profile and default address.
- `POST /api/auth/login` returns an access token.
- `POST /api/browser/session` signs in a normal account for first-party browser
  approval. It sets a `Secure`, `HttpOnly`, `SameSite=Strict` cookie and returns
  a CSRF token; browser login is rate limited separately.
- `POST /api/eval/token` creates a fresh evaluation user from the required
  `diet`, `allergens`, `city` and `budget` profile fields and returns only a
  token.
- `GET /api/me/profile` and `PATCH /api/me/profile` require a bearer token.

The evaluation-token endpoint permits up to 300 requests per client IP per
minute to leave headroom for automated evaluations. Login and signup have
separate, stricter limits. On Render, the rate limiter uses only the final
valid address in `X-Forwarded-For`; locally it ignores forwarded headers and
uses the socket peer. Render documents that inbound traffic passes through its
proxy, but its public docs do not specify the forwarded-chain ordering. Verify
the header behavior in the deployed service before relying on IP-based limits
as a security boundary.

## Catalog read API

Restaurant search and menus require the authenticated user's bearer token.
Diet and allergen restrictions from that user's profile are always applied;
the default budget also limits results unless `max_price` is supplied.
`max_price` is an item-price ceiling in rupees and may be higher than the
profile default; the API only browses catalogue items and does not authorize or
place an order.

- `GET /api/restaurants` supports `cuisine`, `veg` (`veg`, `egg` or `nonveg`),
  `max_price`, `min_rating`, `max_eta_minutes`, `open_now`, `page` and `limit`.
- `GET /api/restaurants/:id/menu` returns the restaurant's profile-filtered
  dishes and supports `veg`, `max_price`, `min_rating`, `max_eta_minutes`,
  `page` and `limit`.

Both return a paginated `items` array with `page`, `page_size`, `total` and
`total_pages`. Limits default to 20 and are capped at 100. Restaurant search
uses the authenticated profile city; ETA filters require delivery-address
coordinates. Search and menu results omit restaurant descriptions, which
contain untrusted dataset text. Prices come from the server-side catalogue in
paise. Opening status uses `Asia/Kolkata`; ETA is an estimate based on
straight-line distance at an assumed 20 km/h.

## Cart API

Cart endpoints require a bearer token and derive ownership only from that
token. Each user has at most one active cart, and a cart can contain dishes
from only one restaurant. Adding a dish from another restaurant returns
`409 mixed_restaurants` without changing the cart.

- `GET /api/cart` returns the authenticated user's cart and server-calculated
  subtotal in paise.
- `POST /api/cart/items` accepts `dish_id` and optional `quantity` (default 1).
- `PATCH /api/cart/items/:dishId` accepts a new `quantity`.
- `DELETE /api/cart/items/:dishId` removes a line.
- `DELETE /api/cart` clears the active cart.

Quantities are limited to 1–99 per dish. The server reads prices from the
catalogue and rejects client-supplied price fields. Cart lines retain the
server-observed add price; `GET /api/cart` reports `price_changed` if the
catalogue price later differs. Add and quantity changes recheck the current
profile diet and allergens and require the restaurant to be open. Dishes with
empty/unknown allergen data are always refused by cart mutations. Checkout
repeats these checks in its order transaction. The schema includes preview,
order-item snapshot and status-event storage; `(user_id, idempotency_key)` is
unique as a database-level duplicate-order guard.

## Checkout and browser approval

- `POST /api/orders/preview` snapshots the active cart, current server prices,
  address and cart version. Its confirmation id expires after ten minutes. If
  the total exceeds the default budget but is at or below ₹2,000, the preview
  includes `over_default_budget: true` and a `budget_warning`; the client must
  show it and wait for a later explicit “yes” before placing the order.
- `POST /api/orders` requires that confirmation id and an idempotency key.
  Placement rechecks cart version, dish prices, restaurant availability and
  profile restrictions; retries with the same key and preview return the
  original order.
- If the total is above ₹2,000, the server refuses placement until the user
  approves that exact total in the first-party browser page at
  `/checkout/approval?confirmation_id=...`, regardless of the profile budget.
- The URL only identifies the preview; opening or submitting it is not
  approval. A normal account must sign in on that page with its password.
  Passwords are not sent through chat or returned by the API. Approval requires
  a recent password login, a same-origin request and a CSRF token. The session
  cookie is Secure, HttpOnly and SameSite=Strict. Evaluation-token users cannot
  create browser sessions and receive `approval_unavailable` for orders above
  ₹2,000; orders at or below that threshold still work after the client enforces
  later-turn consent, including when the preview warns that the total exceeds
  the default budget.
- Genie must show the preview and wait for an explicit “yes” in a later user
  turn before calling `place_order`. `src/genie-order-gate.js` enforces that
  rule in code: the agent records the displayed preview, passes every incoming
  user turn to `observeUserTurn`, then routes placement through the gate. Edits
  and declines invalidate the pending preview. The checkout tool descriptions are in
  `src/mcp-order-tool-descriptions.js`.
- The order API cannot verify a conversational “yes” received by an outside
  MCP client. That client must follow the `place_order` tool description and
  enforce the later-turn confirmation itself. The server enforces the
  confirmation id, expiry, idempotency and any required browser approval.

## MCP server

The remote MCP server uses the official TypeScript SDK's stateless Streamable
HTTP transport at `POST /mcp`. Every request requires the same per-user
`Authorization: Bearer <token>` used by the REST API. Tools derive ownership
from that token; clients cannot supply a user id.

The tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`,
`preview_order`, `place_order`, `track_order` and `cancel_order`. They reuse
the catalog, cart and order services and publish JSON input and output schemas.
`cancel_order` only cancels an order while its status is `PLACED`.

To get a test bearer token, send the required profile to
`POST /api/eval/token`, for example:

```json
{
  "diet": "veg",
  "allergens": ["peanut"],
  "city": "Bengaluru",
  "budget": 500
}
```

The endpoint returns `{"token":"..."}`; use that value only in the MCP
client's authorization header. A delivery address is also needed to preview
and place an order. If omitted, eval-token creation adds the clearly labelled
`Synthetic test address (evaluation only)` in the requested city; it is not a
real delivery location. A supplied address is retained. Normal signups still
require an address. In MCP Inspector, connect to the service's
`/mcp` URL and configure the bearer authorization header. For outside MCP
clients, `place_order`'s description explains that the client must enforce a
later-turn “yes”; the server cannot observe chat turns.

## Dataset validation and assumptions

The supplied dataset README describes spice levels as 1 to 5, but the dish
data contains 430 dishes with `spice_level: 0`. Catalog validation accepts the
observed integer range 0 to 5, where 0 represents non-spicy food.

The dataset does not define whether an empty allergen list means allergen-free
or unspecified. The API conservatively treats it as unspecified and excludes
those dishes when the user's profile has allergen restrictions. Profile diet
and allergens remain enforced even when a request supplies explicit search
filters; an explicit `max_price` can override the default budget, but cannot
override allergen exclusion.

The dataset does not specify an opening-hours timezone; the API interprets
hours in `Asia/Kolkata` (`10:00–23:00 IST` for the seeded restaurants) and
supports intervals that cross midnight. Live ordering requires restaurants to
be open in IST; `scripts/eval.js` uses a fixed daytime clock (`12:30 IST`) so
evaluations remain runnable at night. The brief defines ETA as prep time plus
distance-based travel time but does not specify a travel model; the API uses
straight-line distance at an assumed 20 km/h, without road routing or traffic.

## Order lifecycle, REST cancel & partial features

- **Restart-safe order status simulator**: `trackOrder` and `cancelOrder` in
  `src/order-service.js` derive the current status from `orders.created_at`
  (`0–5 min: PLACED`, `5–10 min: ACCEPTED`, `10–18 min: PREPARING`,
  `18–25 min: OUT_FOR_DELIVERY`, `25+ min: DELIVERED`) and append any newly
  crossed transitions to `order_status_events` with `actor = 'SIMULATOR'`.
  Orders survive Render free-plan restarts without background timers.
- **REST & MCP cancel parity**: Both `POST /api/orders/:id/cancel` (bearer
  auth) and MCP `cancel_order` call the shared `orderService.cancelOrder`.
  Cancellation is allowed only while effective status is `PLACED` (< 5 minutes).
- **Architecture**: See [ARCHITECTURE.md](ARCHITECTURE.md) for components,
  data model, request flow, safety rules, trade-offs, and known limitations.
- **Partial features**:
  - **Preference memory (partial)**: Chat-detected allergies can be saved to
    Postgres via an explicit consent card (`POST /api/genie/profile/allergens`).
    Soft preferences (cuisines, spice level) are not yet persisted.
  - **Live tracking (partial)**: `track_order` returns restart-safe simulated
    status and `/genie` renders a 5-phase timeline, but status updates are not
    yet pushed automatically over SSE.

## Evaluation results (`scripts/eval.js` on `twiggie-dev`)

Run against `twiggie-dev` only (the script refuses to run unless
`NEON_BRANCH_NAME=twiggie-dev`):

```powershell
node scripts/eval.js --load-test-env --with-agent
```

Latest run (`2026-12-27`, fixed test clock `2026-12-27T12:30+05:30`,
`gemini-3.5-flash-lite` for `E26`):

| Metric | Value |
|---|---|
| Total cases | `26` (`25` MCP/REST + `1` live Gemini agent turn) |
| Passed | **`25`** |
| Failed | **`1`** (`E25`) |
| Task success rate | **`96.2%`** |
| Constraint violations | **`0`** |
| Average tool calls / case | `1.54` |
| Average latency / case | `2286 ms` |
| Estimated Gemini cost | `$0.000282` |

### Notable failures / notes (unmodified)
- **`FAIL E25 [lifecycle]`**: `after_12m=PLACED`, `late_cancel` succeeded.
  Cause: Postgres defaulted `orders.created_at` to the real DB wall clock
  (`now()`, ~`17:26Z`), while the eval script jumped its injected JS test clock
  to `07:12Z` (earlier than `created_at`), so elapsed time clamped to `0`.
  The unit tests in `test/order-simulator.test.js` verify the 5-minute `PLACED`
  window and `SIMULATOR` transition persistence directly.
- **`PASS E13 [diet]`**: blocked with `restaurant_outside_profile_city` rather
  than `diet_restriction` because the first matching non-veg fixture dish was
  in another city. No constraint violation occurred.
