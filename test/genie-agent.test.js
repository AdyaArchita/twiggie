import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { createAuthService, AuthServiceError } from "../src/auth-service.js";
import { createGenieAgent } from "../src/genie-agent.js";
import { createApiServer } from "../src/server.js";

function chatCompletionResponse({ content, toolCall }) {
  const delta = {};
  if (content !== undefined) {
    delta.content = content;
  }
  if (toolCall) {
    delta.tool_calls = [{
      index: 0,
      id: toolCall.id,
      type: "function",
      function: {
        name: toolCall.name,
        arguments: JSON.stringify(toolCall.arguments),
      },
    }];
  }
  const payload = {
    choices: [{
      delta,
      finish_reason: toolCall ? "tool_calls" : "stop",
    }],
  };
  return new Response(
    `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("Genie gates the real MCP place_order call on a later user turn", async () => {
  const confirmationId = "preview-1";
  const orderCalls = [];
  const mcpCalls = [];
  let modelCall = 0;
  const preview = {
    confirmation_id: confirmationId,
    total_paise: 25000,
    items: [],
    address: { line1: "Test address", city: "Bengaluru" },
    browser_approval_required: false,
  };
  const order = { id: "order-1", status: "PLACED" };
  const agent = createGenieAgent({
    apiKey: "test-gemini-key",
    model: "gemini-3.5-flash-lite",
    fetchImpl: async (url, options) => {
      assert.equal(
        url,
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      );
      assert.equal(options.headers.authorization, "Bearer test-gemini-key");
      const body = JSON.parse(options.body);
      assert.equal(body.model, "gemini-3.5-flash-lite");
      assert.equal(body.max_tokens, 1200);
      assert.equal("max_completion_tokens" in body, false);
      modelCall += 1;
      if (modelCall === 1) {
        return chatCompletionResponse({
          toolCall: {
            id: "call-preview",
            name: "preview_order",
            arguments: {},
          },
        });
      }
      if (modelCall === 2 || modelCall === 4) {
        return chatCompletionResponse({
          toolCall: {
            id: `call-place-${modelCall}`,
            name: "place_order",
            arguments: {
              confirmation_id: confirmationId,
              idempotency_key: `key-${modelCall}`,
            },
          },
        });
      }
      return chatCompletionResponse({ content: "Order confirmation checked." });
    },
    mcpClientFactory: async () => ({
      async listTools() {
        return {
          tools: ["preview_order", "place_order"].map((name) => ({
            name,
            description: "",
            inputSchema: { type: "object", properties: {} },
          })),
        };
      },
      async callTool({ name, arguments: input }) {
        mcpCalls.push(name);
        if (name === "preview_order") {
          return {
            isError: false,
            structuredContent: preview,
            content: [{ type: "text", text: JSON.stringify(preview) }],
          };
        }
        orderCalls.push(input);
        return {
          isError: false,
          structuredContent: order,
          content: [{ type: "text", text: JSON.stringify(order) }],
        };
      },
      async close() {},
    }),
  });
  const conversationId = agent.getConversationId("user-1");
  const events = [];
  const sendEvent = (name, data) => events.push({ name, data });

  await agent.runTurn({
    userId: "user-1",
    conversationId,
    message: "Order the items in my cart.",
    accessToken: "internal-token",
    mcpUrl: "http://127.0.0.1:3000/mcp",
    sendEvent,
  });

  assert.deepEqual(mcpCalls, ["preview_order"]);
  assert.equal(orderCalls.length, 0);
  assert.ok(events.some((event) => (
    event.name === "tool_result"
    && event.data.name === "place_order"
    && event.data.is_error
    && String(event.data.result).includes("user_confirmation_required")
  )));

  await agent.runTurn({
    userId: "user-1",
    conversationId,
    message: "yes",
    accessToken: "internal-token",
    mcpUrl: "http://127.0.0.1:3000/mcp",
    sendEvent,
  });

  assert.equal(orderCalls.length, 1);
  assert.deepEqual(mcpCalls, ["preview_order", "place_order"]);
  assert.equal(orderCalls[0].confirmation_id, confirmationId);
  assert.ok(events.some((event) => (
    event.name === "tool_result"
    && event.data.name === "place_order"
    && !event.data.is_error
    && event.data.result.id === order.id
  )));
});

test("Genie reads Gemini credentials and defaults to gemini-3.5-flash-lite", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousModel = process.env.GEMINI_MODEL;
  process.env.GEMINI_API_KEY = "server-side-gemini-key";
  delete process.env.GEMINI_MODEL;
  let request;
  try {
    const agent = createGenieAgent({
      fetchImpl: async (url, options) => {
        request = { url, options };
        return chatCompletionResponse({ content: "Ready." });
      },
      mcpClientFactory: async () => ({
        async listTools() {
          return { tools: [] };
        },
        async close() {},
      }),
    });
    assert.equal(agent.isConfigured(), true);
    const conversationId = agent.getConversationId("user-1");
    await agent.runTurn({
      userId: "user-1",
      conversationId,
      message: "Find something for lunch.",
      accessToken: "internal-token",
      mcpUrl: "http://127.0.0.1:3000/mcp",
      sendEvent() {},
    });

    assert.equal(
      request.url,
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    );
    assert.equal(request.options.headers.authorization, "Bearer server-side-gemini-key");
    const body = JSON.parse(request.options.body);
    assert.equal(body.model, "gemini-3.5-flash-lite");
  } finally {
    if (previousKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = previousKey;
    }
    if (previousModel === undefined) {
      delete process.env.GEMINI_MODEL;
    } else {
      process.env.GEMINI_MODEL = previousModel;
    }
  }
});

async function withServer(options, run) {
  const server = createApiServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

test("Genie local mock flag requires opt-in and is disabled in production or on Render", async () => {
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    render: process.env.RENDER,
    mock: process.env.GENIE_LOCAL_MOCK,
  };
  const readConfig = async (expected) => {
    await withServer({ checkDatabase: async () => {} }, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/genie/ui-config`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { local_mock_enabled: expected });
    });
  };

  try {
    process.env.NODE_ENV = "development";
    delete process.env.RENDER;
    process.env.GENIE_LOCAL_MOCK = "true";
    await readConfig(true);

    process.env.NODE_ENV = "production";
    await readConfig(false);

    process.env.NODE_ENV = "development";
    process.env.RENDER = "true";
    await readConfig(false);

    delete process.env.GENIE_LOCAL_MOCK;
    delete process.env.RENDER;
    await readConfig(false);
  } finally {
    if (previous.nodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previous.nodeEnv;
    }
    if (previous.render === undefined) {
      delete process.env.RENDER;
    } else {
      process.env.RENDER = previous.render;
    }
    if (previous.mock === undefined) {
      delete process.env.GENIE_LOCAL_MOCK;
    } else {
      process.env.GENIE_LOCAL_MOCK = previous.mock;
    }
  }
});

test("Genie session routes protect cart/chat and stream without exposing the MCP token", async () => {
  const sessionToken = "s".repeat(43);
  const csrfToken = "csrf-for-test";
  const authService = {
    async issueBrowserSessionAccessToken(token) {
      if (token !== sessionToken) {
        throw new AuthServiceError(401, "browser_session_required", "Sign in.");
      }
      return { userId: "user-1", accessToken: "secret-internal-mcp-token" };
    },
    verifyBrowserCsrfToken(token, supplied) {
      return token === sessionToken && supplied === csrfToken;
    },
  };
  const invocations = [];
  const genieAgent = {
    isConfigured: () => true,
    getConversationId: (_userId, requestedId) => requestedId ?? "conversation-1",
    async viewCart(input) {
      invocations.push({ kind: "cart", ...input });
      return { cart: null, items: [], subtotal_paise: 0 };
    },
    async runTurn(input) {
      invocations.push({
        kind: "chat",
        userId: input.userId,
        accessToken: input.accessToken,
      });
      input.sendEvent("text", { delta: "Ready to help." });
    },
  };

  await withServer({
    authService,
    checkDatabase: async () => {},
    genieAgent,
  }, async (baseUrl) => {
    const page = await fetch(`${baseUrl}/genie`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Twiggy Genie/);
    assert.match(html, /id="signup-form"/);
    assert.match(html, /id="start-local-mock"/);
    assert.match(html, /order preview and waits for your “yes”/);
    const script = await fetch(`${baseUrl}/genie.js`);
    assert.equal(script.status, 200);
    assert.match(await script.text(), /api\/genie\/chat/);

    const denied = await fetch(`${baseUrl}/api/genie/cart`);
    assert.equal(denied.status, 401);

    const cookie = `twiggie_browser_session=${sessionToken}`;
    const cartResponse = await fetch(`${baseUrl}/api/genie/cart`, {
      headers: { cookie },
    });
    assert.equal(cartResponse.status, 200);
    assert.deepEqual(await cartResponse.json(), {
      cart: null,
      items: [],
      subtotal_paise: 0,
    });
    assert.equal(invocations[0].accessToken, "secret-internal-mcp-token");
    assert.equal(invocations[0].mcpUrl, `${baseUrl}/mcp`);

    const csrfDenied = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: {
        origin: baseUrl,
        cookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Find lunch" }),
    });
    assert.equal(csrfDenied.status, 403);

    const chatResponse = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: {
        origin: baseUrl,
        cookie,
        "x-csrf-token": csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Find lunch" }),
    });
    assert.equal(chatResponse.status, 200);
    assert.match(chatResponse.headers.get("content-type"), /text\/event-stream/);
    const stream = await chatResponse.text();
    assert.match(stream, /event: conversation/);
    assert.match(stream, /event: text/);
    assert.match(stream, /Ready to help\./);
    assert.match(stream, /event: done/);
    assert.doesNotMatch(stream, /secret-internal-mcp-token/);
    assert.equal(invocations[1].userId, "user-1");
    assert.equal(invocations[1].accessToken, "secret-internal-mcp-token");
  });
});

test("Genie reports missing server-side model configuration", async () => {
  const sessionToken = "s".repeat(43);
  const authService = {
    async issueBrowserSessionAccessToken() {
      return {
        userId: "user-1",
        accessToken: "secret-internal-mcp-token",
      };
    },
    verifyBrowserCsrfToken: () => true,
  };
  const genieAgent = {
    isConfigured: () => false,
  };

  await withServer({
    authService,
    checkDatabase: async () => {},
    genieAgent,
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: {
        origin: baseUrl,
        cookie: `twiggie_browser_session=${sessionToken}`,
        "x-csrf-token": "csrf-for-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Find lunch" }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: {
        code: "genie_not_configured",
        message: "Genie chat is not configured on this server.",
      },
    });
  });
});

test("Gemini 429 streams a friendly message without retrying or placing an order", async () => {
  let modelRequests = 0;
  let toolCalls = 0;
  const sessionToken = "s".repeat(43);
  const agent = createGenieAgent({
    apiKey: "test-gemini-key",
    fetchImpl: async () => {
      modelRequests += 1;
      return new Response("{}", { status: 429 });
    },
    mcpClientFactory: async () => ({
      async listTools() {
        return {
          tools: [{
            name: "place_order",
            description: "",
            inputSchema: { type: "object", properties: {} },
          }],
        };
      },
      async callTool() {
        toolCalls += 1;
        return {
          isError: false,
          structuredContent: { id: "unexpected-order" },
          content: [],
        };
      },
      async close() {},
    }),
  });
  const authService = {
    async issueBrowserSessionAccessToken() {
      return {
        userId: "user-1",
        accessToken: "internal-token",
      };
    },
    verifyBrowserCsrfToken: () => true,
  };

  await withServer({
    authService,
    checkDatabase: async () => {},
    genieAgent: agent,
  }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: {
        origin: baseUrl,
        cookie: `twiggie_browser_session=${sessionToken}`,
        "x-csrf-token": "csrf-for-test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "Order this for me." }),
    });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /event: error/);
    assert.match(stream, /Gemini is busy right now\. Please try again shortly\./);
  });

  assert.equal(modelRequests, 1);
  assert.equal(toolCalls, 0);
});

test("browser-session MCP token issuance returns the user id without a second session lookup", async () => {
  let sessionLookups = 0;
  const auth = createAuthService({
    pool: {
      async connect() {
        throw new Error("This test should not open a transaction.");
      },
      async query() {
        sessionLookups += 1;
        return {
          rows: [{
            user_id: "11111111-1111-4111-8111-111111111111",
            authenticated_at: new Date().toISOString(),
          }],
        };
      },
    },
    tokenSecret: randomBytes(32).toString("base64url"),
  });

  const credentials = await auth.issueBrowserSessionAccessToken("s".repeat(43));
  assert.equal(credentials.userId, "11111111-1111-4111-8111-111111111111");
  assert.equal(auth.authenticate(credentials.accessToken), credentials.userId);
  assert.equal(sessionLookups, 1);
});

test("Genie server code canonicalizes chat allergies, filters menu, and blocks cart and checkout", async () => {
  const cashewDish = {
    id: "dish-cashew",
    name: "Cashew Kurma",
    veg_type: "veg",
    allergens: ["tree_nut", "dairy"],
    price_paise: 26500,
  };
  const unverifiedDish = {
    id: "dish-unverified",
    name: "Mystery Thali",
    veg_type: "veg",
    allergens: [],
    price_paise: 22000,
  };
  const safeDish = {
    id: "dish-safe",
    name: "Plain Dosa",
    veg_type: "veg",
    allergens: ["dairy"],
    price_paise: 15000,
  };

  let modelCall = 0;
  const mcpCalls = [];
  const agent = createGenieAgent({
    apiKey: "test-gemini-key",
    fetchImpl: async () => {
      modelCall += 1;
      if (modelCall === 1) {
        return chatCompletionResponse({
          toolCall: { id: "c1", name: "get_menu", arguments: { restaurant_id: "r1" } },
        });
      }
      if (modelCall === 2) {
        return chatCompletionResponse({
          toolCall: { id: "c2", name: "add_to_cart", arguments: { dish_id: "dish-cashew", quantity: 1 } },
        });
      }
      if (modelCall === 3) {
        return chatCompletionResponse({
          toolCall: { id: "c3", name: "add_to_cart", arguments: { dish_id: "dish-unverified", quantity: 1 } },
        });
      }
      if (modelCall === 4) {
        return chatCompletionResponse({
          toolCall: { id: "c4", name: "preview_order", arguments: {} },
        });
      }
      return chatCompletionResponse({ content: "Filtered for your nut allergy." });
    },
    mcpClientFactory: async () => ({
      async listTools() {
        return {
          tools: ["get_menu", "add_to_cart", "preview_order", "place_order"].map((name) => ({
            name,
            description: "",
            inputSchema: { type: "object", properties: {} },
          })),
        };
      },
      async callTool({ name }) {
        mcpCalls.push(name);
        if (name === "get_menu") {
          const data = { restaurant: { id: "r1", name: "Test Kitchen" }, items: [cashewDish, unverifiedDish, safeDish], total: 3 };
          return { isError: false, structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
        }
        if (name === "preview_order") {
          const data = { confirmation_id: "conf-bad", items: [cashewDish], total_paise: 26500 };
          return { isError: false, structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
        }
        throw new Error(`Unexpected MCP call: ${name}`);
      },
      async close() {},
    }),
  });

  const conversationId = agent.getConversationId("user-allergy");
  const events = [];
  await agent.runTurn({
    userId: "user-allergy",
    conversationId,
    message: "I have a nut allergy, show me the menu.",
    accessToken: "internal-token",
    mcpUrl: "http://127.0.0.1:3000/mcp",
    sendEvent: (name, data) => events.push({ name, data }),
  });

  const menuCall = events.find((e) => e.name === "tool_call" && e.data.name === "get_menu");
  assert.deepEqual(menuCall.data.arguments.exclude_allergens, ["peanut", "tree_nut"]);

  const menuResult = events.find((e) => e.name === "tool_result" && e.data.name === "get_menu");
  assert.equal(menuResult.data.is_error, false);
  assert.deepEqual(menuResult.data.result.excluded_allergens, ["peanut", "tree_nut"]);
  assert.equal(menuResult.data.result.hidden_count, 2);
  assert.deepEqual(menuResult.data.result.items.map((d) => d.id), ["dish-safe"]);

  const addCashew = events.find((e) => e.name === "tool_result" && e.data.id === "c2");
  assert.equal(addCashew.data.is_error, true);
  assert.match(String(addCashew.data.result), /allergen_conflict/);

  const addUnverified = events.find((e) => e.name === "tool_result" && e.data.id === "c3");
  assert.equal(addUnverified.data.is_error, true);
  assert.match(String(addUnverified.data.result), /unknown_allergens/);

  const previewResult = events.find((e) => e.name === "tool_result" && e.data.id === "c4");
  assert.equal(previewResult.data.is_error, true);
  assert.match(String(previewResult.data.result), /allergen_conflict/);
  assert.equal(mcpCalls.includes("add_to_cart"), false);
  assert.equal(mcpCalls.includes("place_order"), false);
});

test("Genie times out cleanly without retrying and enforces per-turn tool-call cap", async () => {
  let timeoutAttempts = 0;
  const timeoutAgent = createGenieAgent({
    apiKey: "test-gemini-key",
    modelTimeoutMs: 25,
    fetchImpl: async (_url, options) => {
      timeoutAttempts += 1;
      await new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    },
    mcpClientFactory: async () => ({
      async listTools() {
        return { tools: [] };
      },
      async close() {},
    }),
  });
  const conv1 = timeoutAgent.getConversationId("user-timeout");
  await assert.rejects(
    timeoutAgent.runTurn({
      userId: "user-timeout",
      conversationId: conv1,
      message: "Find food.",
      accessToken: "internal-token",
      mcpUrl: "http://127.0.0.1:3000/mcp",
      sendEvent() {},
    }),
    (error) => error.code === "model_timeout" && error.status === 504,
  );
  assert.equal(timeoutAttempts, 1);

  const capAgent = createGenieAgent({
    apiKey: "test-gemini-key",
    fetchImpl: async () => chatCompletionResponse({
      toolCall: { id: "loop-call", name: "view_cart", arguments: {} },
    }),
    mcpClientFactory: async () => ({
      async listTools() {
        return { tools: [{ name: "view_cart", description: "", inputSchema: { type: "object", properties: {} } }] };
      },
      async callTool() {
        return { isError: false, structuredContent: { items: [] }, content: [] };
      },
      async close() {},
    }),
  });
  const conv2 = capAgent.getConversationId("user-cap");
  await assert.rejects(
    capAgent.runTurn({
      userId: "user-cap",
      conversationId: conv2,
      message: "Loop test.",
      accessToken: "internal-token",
      mcpUrl: "http://127.0.0.1:3000/mcp",
      sendEvent() {},
    }),
    (error) => error.code === "tool_limit_reached",
  );
});

test("Genie preserves extra_content thought_signature on streamed tool calls across rounds", async () => {
  const sentBodies = [];
  const signature = "sig-test-thought-123";
  let modelCall = 0;
  const agent = createGenieAgent({
    apiKey: "test-gemini-key",
    fetchImpl: async (_url, options) => {
      sentBodies.push(JSON.parse(options.body));
      modelCall += 1;
      if (modelCall === 1) {
        const payload = {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call-sig-1",
                type: "function",
                extra_content: { google: { thought_signature: signature } },
                function: { name: "view_cart", arguments: "{}" },
              }],
            },
            finish_reason: "tool_calls",
          }],
        };
        return new Response(
          `data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return chatCompletionResponse({ content: "Done." });
    },
    mcpClientFactory: async () => ({
      async listTools() {
        return {
          tools: [{ name: "view_cart", description: "", inputSchema: { type: "object", properties: {} } }],
        };
      },
      async callTool() {
        return { isError: false, structuredContent: { items: [], subtotal_paise: 0 }, content: [] };
      },
      async close() {},
    }),
  });

  const conversationId = agent.getConversationId("user-sig");
  await agent.runTurn({
    userId: "user-sig",
    conversationId,
    message: "Check my cart.",
    accessToken: "internal-token",
    mcpUrl: "http://127.0.0.1:3000/mcp",
    sendEvent() {},
  });

  assert.equal(sentBodies.length, 2);
  const assistantMessage = sentBodies[1].messages.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
  assert.ok(assistantMessage, "Round 2 must include assistant message with tool_calls");
  assert.deepEqual(
    assistantMessage.tool_calls[0].extra_content,
    { google: { thought_signature: signature } },
  );
});

test("chat-detected allergies emit save prompt, persist via CSRF-protected route, and survive new conversation and server restart", async () => {
  const sessionToken = "p".repeat(43);
  const csrfToken = "csrf-save-allergens";
  // Persistent profile store simulating Postgres across server restarts.
  const storedProfile = { diet: "veg", allergens: ["dairy"], city: "Bengaluru", default_budget: 500 };

  const makeAuthService = () => ({
    async authenticateBrowserSession(token) {
      if (token !== sessionToken) {
        throw new AuthServiceError(401, "browser_session_required", "Sign in.");
      }
      return "user-persist";
    },
    verifyBrowserCsrfToken(token, supplied) {
      return token === sessionToken && supplied === csrfToken;
    },
    async issueBrowserSessionAccessToken(token) {
      if (token !== sessionToken) {
        throw new AuthServiceError(401, "browser_session_required", "Sign in.");
      }
      return { userId: "user-persist", accessToken: "mcp-persist-token" };
    },
    async getProfile() {
      return { ...storedProfile, allergens: [...storedProfile.allergens] };
    },
    async updateProfile(_userId, patch) {
      if (Object.hasOwn(patch, "allergens")) {
        storedProfile.allergens = [...patch.allergens];
      }
      return { ...storedProfile, allergens: [...storedProfile.allergens] };
    },
  });

  const makeAgent = () => createGenieAgent({
    apiKey: "test-gemini-key",
    fetchImpl: async () => chatCompletionResponse({ content: "Noted your allergy." }),
    mcpClientFactory: async () => ({
      async listTools() {
        return { tools: [] };
      },
      async close() {},
    }),
  });

  const cookie = `twiggie_browser_session=${sessionToken}`;

  // Server instance #1: detect nut allergy in chat, then save via first-party endpoint.
  await withServer({ authService: makeAuthService(), checkDatabase: async () => {}, genieAgent: makeAgent() }, async (baseUrl) => {
    const chatRes = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: {
        origin: baseUrl,
        cookie,
        "x-csrf-token": csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "I have a nut allergy." }),
    });
    assert.equal(chatRes.status, 200);
    const stream = await chatRes.text();
    assert.match(stream, /event: allergen_detected/);
    assert.match(stream, /"newly_detected":\["peanut","tree_nut"\]/);

    // Missing CSRF must be rejected.
    const csrfDenied = await fetch(`${baseUrl}/api/genie/profile/allergens`, {
      method: "POST",
      headers: { origin: baseUrl, cookie, "content-type": "application/json" },
      body: JSON.stringify({ allergens: ["peanut", "tree_nut"] }),
    });
    assert.equal(csrfDenied.status, 403);

    // Invalid allergen list must be rejected.
    const badAllergen = await fetch(`${baseUrl}/api/genie/profile/allergens`, {
      method: "POST",
      headers: { origin: baseUrl, cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ allergens: ["not_an_allergen"] }),
    });
    assert.equal(badAllergen.status, 400);

    // Valid save merges with existing profile allergen ("dairy").
    const saved = await fetch(`${baseUrl}/api/genie/profile/allergens`, {
      method: "POST",
      headers: { origin: baseUrl, cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ allergens: ["nuts"] }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { allergens: ["dairy", "peanut", "tree_nut"] });
  });

  // Server instance #2 (simulating full server restart) + brand new conversation id.
  const restartedAgent = makeAgent();
  await withServer({ authService: makeAuthService(), checkDatabase: async () => {}, genieAgent: restartedAgent }, async (baseUrl) => {
    const newConversationId = restartedAgent.getConversationId("user-persist");
    assert.ok(newConversationId);
    const profileAfterRestart = await makeAuthService().getProfile("user-persist");
    assert.deepEqual(profileAfterRestart.allergens, ["dairy", "peanut", "tree_nut"]);

    const res = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: { origin: baseUrl, cookie, "x-csrf-token": csrfToken, "content-type": "application/json" },
      body: JSON.stringify({ conversation_id: newConversationId, message: "Show me dinner options." }),
    });
    assert.equal(res.status, 200);
    const stream = await res.text();
    // Because it's already saved in the profile, no duplicate save prompt is emitted for this turn.
    assert.doesNotMatch(stream, /event: allergen_detected/);
  });
});
