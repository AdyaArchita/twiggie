# Twiggy Genie — deployment step 1

This repository currently contains only the approved deployment health-check
slice. It does not yet implement the commerce API, MCP server, or Genie agent.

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
