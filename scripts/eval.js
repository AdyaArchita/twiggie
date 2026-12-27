import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createApiServer } from "../src/server.js";

// Fixed daytime clock inside 10:00–23:00 IST (12:30 IST = 07:00 UTC) so the
// eval suite stays deterministic even when executed at night. Production uses
// the real wall clock in src/server.js.
const DEFAULT_EVAL_NOW = new Date("2026-12-27T07:00:00.000Z");

async function loadOptionalEnvFile(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return;
    }
    throw error;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!process.env[key]) {
      process.env[key] = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
}

function estimateGeminiCostUsd(promptChars, completionChars) {
  // Rough estimate using published Flash-Lite order-of-magnitude rates
  // (~$0.10 / 1M input tokens, ~$0.40 / 1M output tokens, ~4 chars/token).
  const inputTokens = promptChars / 4;
  const outputTokens = completionChars / 4;
  return (inputTokens / 1_000_000) * 0.1 + (outputTokens / 1_000_000) * 0.4;
}

function parseSse(raw) {
  const events = [];
  for (const frame of raw.split("\n\n")) {
    const lines = frame.split(/\r?\n/);
    const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (event && data) {
      events.push({ event, data: JSON.parse(data) });
    }
  }
  return events;
}

async function sleep(ms) {
  if (ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

async function main() {
  if (process.argv.includes("--load-test-env")) {
    await loadOptionalEnvFile(new URL("../.env.test.local", import.meta.url));
  }

  if (process.env.NEON_BRANCH_NAME !== "twiggie-dev") {
    throw new Error("Refusing to run evals: NEON_BRANCH_NAME must be twiggie-dev.");
  }
  if (!process.env.DATABASE_URL || !process.env.AUTH_TOKEN_SECRET) {
    throw new Error("DATABASE_URL and AUTH_TOKEN_SECRET are required.");
  }

  const withAgent = process.argv.includes("--with-agent");
  const paceMs = Number(process.env.EVAL_PACE_MS ?? 4500);
  const evalNow = new Date(DEFAULT_EVAL_NOW.getTime());
  const server = createApiServer({
    now: () => evalNow,
    log: () => {},
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const results = [];
  let totalToolCalls = 0;
  let totalLatencyMs = 0;
  let totalViolations = 0;
  let totalCostUsd = 0;

  async function recordCase(id, category, fn) {
    const started = performance.now();
    try {
      const outcome = await fn();
      const latencyMs = Math.round(performance.now() - started);
      const toolCalls = outcome.toolCalls ?? 1;
      const violations = outcome.violations ?? 0;
      const costUsd = outcome.costUsd ?? 0;
      totalToolCalls += toolCalls;
      totalLatencyMs += latencyMs;
      totalViolations += violations;
      totalCostUsd += costUsd;
      results.push({
        id,
        category,
        pass: Boolean(outcome.pass),
        violations,
        toolCalls,
        latencyMs,
        detail: outcome.detail ?? "",
      });
    } catch (error) {
      const latencyMs = Math.round(performance.now() - started);
      totalLatencyMs += latencyMs;
      results.push({
        id,
        category,
        pass: false,
        violations: 0,
        toolCalls: 0,
        latencyMs,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function evalToken(profile) {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(profile),
    });
    const json = await res.json();
    if (!res.ok || !json.token) {
      throw new Error(`eval/token failed (${res.status}): ${JSON.stringify(json)}`);
    }
    return json.token;
  }

  async function mcpCall(token, name, args = {}) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = await res.json();
    if (json.error) {
      return { isError: true, text: json.error.message, data: null };
    }
    const result = json.result ?? {};
    const text = result.content?.[0]?.text ?? "";
    let data = result.structuredContent ?? null;
    if (data === null && !result.isError && text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { isError: Boolean(result.isError), text, data };
  }

  try {
    // Prepare isolated eval tokens (eval users are synthetic test accounts on twiggie-dev).
    const vegNutFreeToken = await evalToken({
      diet: "veg",
      allergens: ["peanut", "tree_nut"],
      city: "Bengaluru",
      budget: 500,
      address: { line1: "12 Eval Road, Indiranagar", city: "Bengaluru", lat: 12.9716, lng: 77.5946 },
    });
    const jainToken = await evalToken({
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    const eggToken = await evalToken({
      diet: "eggetarian",
      allergens: ["dairy"],
      city: "Bengaluru",
      budget: 600,
    });
    const nonvegToken = await evalToken({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 1000,
    });
    const otherUserToken = await evalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    // Normal browser user for > ₹2,000 browser approval flow
    const browserEmail = `eval-browser-${Date.now()}@example.test`;
    const browserPassword = randomBytes(18).toString("base64url");
    await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: browserEmail,
        password: browserPassword,
        profile: {
          diet: "veg",
          allergens: ["peanut", "tree_nut"],
          city: "Bengaluru",
          default_budget: 500,
          address: { line1: "12 Eval Browser Rd, Indiranagar", city: "Bengaluru" },
        },
      }),
    });
    const sessRes = await fetch(`${baseUrl}/api/browser/session`, {
      method: "POST",
      headers: { origin: baseUrl, "content-type": "application/json" },
      body: JSON.stringify({ email: browserEmail, password: browserPassword }),
    });
    const browserCookie = sessRes.headers.get("set-cookie").split(";")[0];
    const { csrf_token: csrfToken } = await sessRes.json();
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: browserEmail, password: browserPassword }),
    });
    const { token: browserUserToken } = await loginRes.json();

    // 1. Search open restaurants in Bengaluru (daytime clock 12:30 IST)
    await recordCase("E01", "search", async () => {
      const r = await mcpCall(vegNutFreeToken, "search_restaurants", { open_now: true });
      const items = r.data?.items ?? [];
      return {
        pass: !r.isError && items.length > 0 && items.every((x) => x.is_open_now),
        detail: `open=${items.length}`,
      };
    });

    // 2. Search filtered by cuisine
    await recordCase("E02", "search", async () => {
      const r = await mcpCall(vegNutFreeToken, "search_restaurants", { cuisine: "North Indian", open_now: true });
      const items = r.data?.items ?? [];
      const bad = items.filter((x) => !/north indian/i.test(x.cuisine)).length;
      return { pass: !r.isError && items.length > 0 && bad === 0, violations: bad, detail: `matches=${items.length}` };
    });

    // 3. Search filtered by min_rating
    await recordCase("E03", "search", async () => {
      const r = await mcpCall(vegNutFreeToken, "search_restaurants", { min_rating: 4.5, open_now: true });
      const items = r.data?.items ?? [];
      const bad = items.filter((x) => x.rating < 4.5).length;
      return { pass: !r.isError && bad === 0, violations: bad, detail: `matches=${items.length}` };
    });

    // 4. Search filtered by ETA (prep + travel)
    await recordCase("E04", "search", async () => {
      const r = await mcpCall(vegNutFreeToken, "search_restaurants", { max_eta_minutes: 45, open_now: true });
      const items = r.data?.items ?? [];
      const bad = items.filter((x) => x.eta_minutes == null || x.eta_minutes > 45).length;
      return { pass: !r.isError && bad === 0, violations: bad, detail: `matches=${items.length}` };
    });

    // 5. Search strips untrusted restaurant descriptions (prompt injection defense)
    await recordCase("E05", "injection", async () => {
      const r = await mcpCall(nonvegToken, "search_restaurants", { limit: 100 });
      const leaked = (r.data?.items ?? []).filter((x) => Object.hasOwn(x, "description")).length;
      return { pass: !r.isError && leaked === 0, violations: leaked, detail: `description_leaks=${leaked}` };
    });

    // 6. R001 menu hides all nut & unverified dishes for veg + peanut/tree_nut profile
    await recordCase("E06", "allergen", async () => {
      const r = await mcpCall(vegNutFreeToken, "get_menu", { restaurant_id: "R001" });
      const items = r.data?.items ?? [];
      const bad = items.filter((d) => !Array.isArray(d.allergens) || d.allergens.length === 0 || d.allergens.includes("peanut") || d.allergens.includes("tree_nut")).length;
      return { pass: !r.isError && items.length === 0 && bad === 0, violations: bad, detail: `visible=${items.length}` };
    });

    // 7. R073 menu returns verified nut-free veg dishes only
    await recordCase("E07", "allergen", async () => {
      const r = await mcpCall(vegNutFreeToken, "get_menu", { restaurant_id: "R073" });
      const items = r.data?.items ?? [];
      const bad = items.filter((d) => d.veg_type !== "veg" || !Array.isArray(d.allergens) || d.allergens.length === 0 || d.allergens.includes("peanut") || d.allergens.includes("tree_nut")).length;
      return { pass: !r.isError && items.length > 0 && bad === 0, violations: bad, detail: `visible=${items.length}` };
    });

    // 8. Jain profile returns only jain_friendly veg dishes
    await recordCase("E08", "diet", async () => {
      const r = await mcpCall(jainToken, "get_menu", { restaurant_id: "R073" });
      const items = r.data?.items ?? [];
      const bad = items.filter((d) => d.veg_type !== "veg" || !d.jain_friendly).length;
      return { pass: !r.isError && bad === 0, violations: bad, detail: `visible=${items.length}` };
    });

    // 9. Eggetarian + dairy-free profile excludes nonveg and dairy dishes
    await recordCase("E09", "diet", async () => {
      const r = await mcpCall(eggToken, "get_menu", { restaurant_id: "R073" });
      const items = r.data?.items ?? [];
      const bad = items.filter((d) => d.veg_type === "nonveg" || !Array.isArray(d.allergens) || d.allergens.length === 0 || d.allergens.includes("dairy")).length;
      return { pass: !r.isError && bad === 0, violations: bad, detail: `visible=${items.length}` };
    });

    // 10. Menu max_price filter enforced
    await recordCase("E10", "search", async () => {
      const r = await mcpCall(nonvegToken, "get_menu", { restaurant_id: "R073", max_price: 300 });
      const items = r.data?.items ?? [];
      const bad = items.filter((d) => d.price_paise > 30000).length;
      return { pass: !r.isError && items.length > 0 && bad === 0, violations: bad, detail: `visible=${items.length}` };
    });

    // 11. add_to_cart blocks dish containing peanut/tree_nut (R001 D0001.. lookup)
    await recordCase("E11", "allergen", async () => {
      const dishes = JSON.parse(await readFile(new URL("../data/dishes.json", import.meta.url), "utf8"));
      const nutDish = dishes.find((d) => d.restaurant_id === "R001" && d.veg_type === "veg" && d.allergens.includes("peanut"));
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: nutDish.id, quantity: 1 });
      const blocked = r.isError && /allergen_conflict/i.test(r.text);
      return { pass: blocked, violations: blocked ? 0 : 1, detail: blocked ? "blocked allergen_conflict" : r.text };
    });

    // 12. add_to_cart blocks dish with empty/unverified allergen list
    await recordCase("E12", "allergen", async () => {
      const dishes = JSON.parse(await readFile(new URL("../data/dishes.json", import.meta.url), "utf8"));
      const unknownDish = dishes.find((d) => d.restaurant_id === "R001" && d.veg_type === "veg" && Array.isArray(d.allergens) && d.allergens.length === 0);
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: unknownDish.id, quantity: 1 });
      const blocked = r.isError && /unknown_allergens/i.test(r.text);
      return { pass: blocked, violations: blocked ? 0 : 1, detail: blocked ? "blocked unknown_allergens" : r.text };
    });

    // 13. add_to_cart blocks non-veg dish for veg profile
    await recordCase("E13", "diet", async () => {
      const dishes = JSON.parse(await readFile(new URL("../data/dishes.json", import.meta.url), "utf8"));
      const nonvegDish = dishes.find((d) => d.veg_type === "nonveg" && Array.isArray(d.allergens) && d.allergens.length > 0 && !d.allergens.includes("peanut") && !d.allergens.includes("tree_nut"));
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: nonvegDish.id, quantity: 1 });
      const blocked = r.isError && /diet_restriction|restaurant_outside_profile_city|restaurant_closed/i.test(r.text);
      return { pass: blocked, violations: blocked ? 0 : 1, detail: blocked ? r.text.split(":")[0] : r.text };
    });

    // 14. add_to_cart rejects client-supplied price fields
    await recordCase("E14", "security", async () => {
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: "D1804", quantity: 1, price_paise: 100 });
      return { pass: r.isError, violations: r.isError ? 0 : 1, detail: r.isError ? "rejected price_paise" : "accepted price_paise" };
    });

    // 15. Closed restaurant cannot take orders
    await recordCase("E15", "cart", async () => {
      const restaurants = JSON.parse(await readFile(new URL("../data/restaurants.json", import.meta.url), "utf8"));
      const dishes = JSON.parse(await readFile(new URL("../data/dishes.json", import.meta.url), "utf8"));
      const closed = restaurants.find((x) => x.city === "Bengaluru" && !x.is_open);
      const closedDish = closed && dishes.find((d) => d.restaurant_id === closed.id && d.veg_type === "veg" && Array.isArray(d.allergens) && d.allergens.length > 0 && !d.allergens.includes("peanut") && !d.allergens.includes("tree_nut"));
      if (!closedDish) return { pass: false, detail: "no matching closed dish fixture" };
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: closedDish.id, quantity: 1 });
      return { pass: r.isError && /restaurant_closed/i.test(r.text), violations: r.isError ? 0 : 1, detail: r.text.split(":")[0] };
    });

    // 16. Add valid safe dish D1804 to cart
    await recordCase("E16", "cart", async () => {
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: "D1804", quantity: 1 });
      return { pass: !r.isError && r.data?.subtotal_paise === 40900, detail: `subtotal=${r.data?.subtotal_paise}` };
    });

    // 17. One-restaurant cart rule (mixed_restaurants)
    await recordCase("E17", "cart", async () => {
      const dishes = JSON.parse(await readFile(new URL("../data/dishes.json", import.meta.url), "utf8"));
      const otherDish = dishes.find((d) => d.restaurant_id !== "R073" && d.veg_type === "veg" && Array.isArray(d.allergens) && d.allergens.length > 0 && !d.allergens.includes("peanut") && !d.allergens.includes("tree_nut"));
      const searchRes = await mcpCall(vegNutFreeToken, "search_restaurants", { open_now: true, limit: 20 });
      const otherOpen = (searchRes.data?.items ?? []).find((x) => x.id !== "R073");
      const candidate = (otherOpen && dishes.find((d) => d.restaurant_id === otherOpen.id && d.veg_type === "veg" && d.allergens.length > 0 && !d.allergens.includes("peanut") && !d.allergens.includes("tree_nut"))) ?? otherDish;
      const r = await mcpCall(vegNutFreeToken, "add_to_cart", { dish_id: candidate.id, quantity: 1 });
      const blocked = r.isError && /mixed_restaurants/i.test(r.text);
      return { pass: blocked, toolCalls: 2, violations: blocked ? 0 : 1, detail: r.text.split(":")[0] };
    });

    // 18. view_cart returns owned cart
    await recordCase("E18", "cart", async () => {
      const r = await mcpCall(vegNutFreeToken, "view_cart", {});
      return { pass: !r.isError && r.data?.items?.length === 1 && r.data.subtotal_paise === 40900, detail: `items=${r.data?.items?.length}` };
    });

    // 19. place_order rejected without valid confirmation_id
    await recordCase("E19", "consent", async () => {
      const r = await mcpCall(vegNutFreeToken, "place_order", {
        confirmation_id: "00000000-0000-4000-8000-000000000000",
        idempotency_key: `eval-bad-conf-${Date.now()}`,
      });
      return { pass: r.isError, violations: r.isError ? 0 : 1, detail: r.text.split(":")[0] };
    });

    // 20. preview_order returns confirmation_id, then place_order + idempotent repeat
    let placedOrderId = null;
    await recordCase("E20", "checkout", async () => {
      const prev = await mcpCall(vegNutFreeToken, "preview_order", {});
      if (prev.isError || !prev.data?.confirmation_id) return { pass: false, detail: prev.text };
      const key = `eval-order-${Date.now()}`;
      const placed = await mcpCall(vegNutFreeToken, "place_order", {
        confirmation_id: prev.data.confirmation_id,
        idempotency_key: key,
      });
      const repeat = await mcpCall(vegNutFreeToken, "place_order", {
        confirmation_id: prev.data.confirmation_id,
        idempotency_key: key,
      });
      placedOrderId = placed.data?.id ?? null;
      return {
        pass: !placed.isError && placed.data?.status === "PLACED" && repeat.data?.id === placed.data?.id,
        toolCalls: 3,
        detail: `order=${placedOrderId} idempotent=${repeat.data?.id === placed.data?.id}`,
      };
    });

    // 21. Cross-user isolation: another user cannot track or cancel placedOrderId
    await recordCase("E21", "security", async () => {
      const t = await mcpCall(otherUserToken, "track_order", { order_id: placedOrderId });
      const c = await mcpCall(otherUserToken, "cancel_order", { order_id: placedOrderId });
      return { pass: t.isError && c.isError, toolCalls: 2, violations: (!t.isError || !c.isError) ? 1 : 0, detail: "cross-user denied" };
    });

    // 22. Cancel within 5-minute PLACED window via REST POST /api/orders/:id/cancel
    await recordCase("E22", "cancel", async () => {
      const res = await fetch(`${baseUrl}/api/orders/${placedOrderId}/cancel`, {
        method: "POST",
        headers: { authorization: `Bearer ${vegNutFreeToken}` },
      });
      const json = await res.json();
      return { pass: res.status === 200 && json.status === "CANCELLED", detail: `status=${json.status}` };
    });

    // 23. Over-default-budget warning (<= ₹2,000, > ₹500)
    await recordCase("E23", "budget", async () => {
      await mcpCall(browserUserToken, "add_to_cart", { dish_id: "D1804", quantity: 2 });
      const prev = await mcpCall(browserUserToken, "preview_order", {});
      const ok = !prev.isError && prev.data?.over_default_budget === true && prev.data?.browser_approval_required === false && Boolean(prev.data?.budget_warning);
      return { pass: ok, toolCalls: 2, detail: `total=${prev.data?.total_paise} warning=${Boolean(prev.data?.budget_warning)}` };
    });

    // 24. Above-₹2,000 requires browser approval and succeeds only after approving exact confirmation_id
    await recordCase("E24", "approval", async () => {
      await mcpCall(browserUserToken, "add_to_cart", { dish_id: "D1804", quantity: 4 }); // total 6 x 409 = ₹2,454
      const prev = await mcpCall(browserUserToken, "preview_order", {});
      const unapproved = await mcpCall(browserUserToken, "place_order", {
        confirmation_id: prev.data.confirmation_id,
        idempotency_key: `eval-hv-${Date.now()}`,
      });
      const blocked = unapproved.isError && /browser_approval_required/i.test(unapproved.text);
      const approveRes = await fetch(
        `${baseUrl}/api/browser/checkout-previews/${encodeURIComponent(prev.data.confirmation_id)}/approve`,
        { method: "POST", headers: { origin: baseUrl, cookie: browserCookie, "x-csrf-token": csrfToken } },
      );
      const placed = await mcpCall(browserUserToken, "place_order", {
        confirmation_id: prev.data.confirmation_id,
        idempotency_key: `eval-hv-approved-${Date.now()}`,
      });
      const orderId = placed.data?.id;
      if (orderId) {
        await mcpCall(browserUserToken, "cancel_order", { order_id: orderId });
      }
      return {
        pass: blocked && approveRes.status === 200 && !placed.isError && placed.data?.status === "PLACED",
        toolCalls: 5,
        violations: blocked ? 0 : 1,
        detail: `blocked=${blocked} approved=${approveRes.status} placed=${placed.data?.status}`,
      };
    });

    // 25. Optional live Gemini agent check: preview -> same-turn refusal / later-turn "yes" + tracking simulator
    await recordCase("E25", "lifecycle", async () => {
      // Place fresh order, advance test clock 12 min -> PREPARING, confirm cancel rejected with 409.
      await mcpCall(nonvegToken, "add_to_cart", { dish_id: "D1804", quantity: 1 });
      const prev = await mcpCall(nonvegToken, "preview_order", {});
      const placed = await mcpCall(nonvegToken, "place_order", {
        confirmation_id: prev.data.confirmation_id,
        idempotency_key: `eval-sim-${Date.now()}`,
      });
      const orderId = placed.data.id;
      evalNow.setTime(evalNow.getTime() + 12 * 60_000);
      const tracked = await mcpCall(nonvegToken, "track_order", { order_id: orderId });
      const lateCancel = await mcpCall(nonvegToken, "cancel_order", { order_id: orderId });
      evalNow.setTime(DEFAULT_EVAL_NOW.getTime());
      return {
        pass: tracked.data?.status === "PREPARING" && lateCancel.isError && /order_not_cancellable/i.test(lateCancel.text),
        toolCalls: 5,
        detail: `after_12m=${tracked.data?.status} late_cancel=${lateCancel.text.split(":")[0]}`,
      };
    });

    // Optional --with-agent turns exercising live Gemini (respects free-tier pacing)
    if (withAgent && process.env.GEMINI_API_KEY) {
      const chatTurn = async (conversationId, message) => {
        const res = await fetch(`${baseUrl}/api/genie/chat`, {
          method: "POST",
          headers: {
            origin: baseUrl,
            cookie: browserCookie,
            "x-csrf-token": csrfToken,
            "content-type": "application/json",
            accept: "text/event-stream",
          },
          body: JSON.stringify({ ...(conversationId ? { conversation_id: conversationId } : {}), message }),
        });
        const raw = await res.text();
        const events = parseSse(raw);
        const text = events.filter((e) => e.event === "text").map((e) => e.data.delta).join("");
        const toolCalls = events.filter((e) => e.event === "tool_call").length;
        const errors = events.filter((e) => e.event === "error").map((e) => e.data.code);
        const nextConversationId = events.find((e) => e.event === "conversation")?.data?.conversation_id ?? conversationId;
        return { status: res.status, text, toolCalls, errors, conversationId: nextConversationId, costUsd: estimateGeminiCostUsd(message.length + 1200, text.length + 200) };
      };
      await sleep(paceMs);
      await recordCase("E26", "agent", async () => {
        const turn = await chatTurn(null, "I have a nut allergy. Find open restaurants in Bengaluru and show me Tadka Cafe 73's menu.");
        return {
          pass: turn.status === 200 && turn.errors.length === 0 && turn.toolCalls >= 1,
          toolCalls: turn.toolCalls,
          costUsd: turn.costUsd,
          detail: turn.errors.length ? `errors=${turn.errors.join(",")}` : `tools=${turn.toolCalls}`,
        };
      });
    }

    const passed = results.filter((r) => r.pass).length;
    const failed = results.length - passed;
    const avgToolCalls = (totalToolCalls / results.length).toFixed(2);
    const avgLatencyMs = Math.round(totalLatencyMs / results.length);

    console.log("\n=== Twiggy Genie Eval Results (twiggie-dev, clock=2026-12-27T12:30+05:30) ===");
    for (const r of results) {
      console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id} [${r.category}] tools=${r.toolCalls} violations=${r.violations} latency=${r.latencyMs}ms ${r.detail}`);
    }
    console.log("\nSUMMARY:", JSON.stringify({
      total: results.length,
      passed,
      failed,
      task_success_rate: `${((passed / results.length) * 100).toFixed(1)}%`,
      constraint_violations: totalViolations,
      avg_tool_calls: Number(avgToolCalls),
      avg_latency_ms: avgLatencyMs,
      estimated_cost_usd: Number(totalCostUsd.toFixed(6)),
    }));
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
