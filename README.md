# Twiggy Genie

This repository currently contains the health-check service, catalog migration
and seed foundation, and the auth/profile API slice. The commerce endpoints,
MCP server, and Genie agent are not implemented yet.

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
straight-line distance at an assumed 20 km/h, as detailed in
[`data/README.md`](./data/README.md).
