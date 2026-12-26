import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createGenieOrderGate,
  GenieOrderConsentError,
} from "../src/genie-order-gate.js";
import {
  mcpOrderToolDescriptions,
  mcpOrderTools,
} from "../src/mcp-order-tool-descriptions.js";

test("Genie rejects same-turn consent and clears an edited or declined preview", async () => {
  let placeOrderCalls = 0;
  const gate = createGenieOrderGate({
    async placeOrder(input) {
      placeOrderCalls += 1;
      return input;
    },
  });
  gate.recordPreview({
    conversationId: "conversation-1",
    confirmationId: "preview-1",
    assistantTurn: 4,
  });

  await assert.rejects(
    gate.placeOrder({
      conversationId: "conversation-1",
      confirmationId: "preview-1",
      idempotencyKey: "key-1",
      userMessage: "yes",
      userRole: "user",
      userTurn: 4,
    }),
    (error) => error instanceof GenieOrderConsentError
      && error.code === "user_confirmation_required",
  );
  assert.equal(gate.observeUserTurn({
    conversationId: "conversation-1",
    userMessage: "yes, make it two",
    userRole: "user",
    userTurn: 5,
  }), false);
  await assert.rejects(
    gate.placeOrder({
      conversationId: "conversation-1",
      confirmationId: "preview-1",
      idempotencyKey: "key-1",
      userMessage: "yes",
      userRole: "user",
      userTurn: 6,
    }),
    (error) => error instanceof GenieOrderConsentError
      && error.code === "preview_required",
  );
  assert.equal(placeOrderCalls, 0);
});

test("Genie calls place_order only after an explicit yes in a later turn", async () => {
  const calls = [];
  const gate = createGenieOrderGate({
    async placeOrder(input) {
      calls.push(input);
      return { order_id: "order-1" };
    },
  });
  gate.recordPreview({
    conversationId: "conversation-2",
    confirmationId: "preview-2",
    assistantTurn: 8,
  });
  assert.equal(gate.observeUserTurn({
    conversationId: "conversation-2",
    userMessage: "Yes, please",
    userRole: "user",
    userTurn: 9,
  }), true);

  await assert.rejects(
    gate.placeOrder({
      conversationId: "conversation-2",
      confirmationId: "someone-elses-preview",
      idempotencyKey: "key-2",
      userMessage: "yes",
      userRole: "user",
      userTurn: 9,
    }),
    (error) => error.code === "confirmation_mismatch",
  );
  const result = await gate.placeOrder({
    conversationId: "conversation-2",
    confirmationId: "preview-2",
    idempotencyKey: "key-2",
    userMessage: "Yes, please",
    userRole: "user",
    userTurn: 9,
  });
  assert.deepEqual(result, { order_id: "order-1" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].confirmation_id, "preview-2");
});

test("MCP checkout descriptions require later-turn consent and disclose server limits", () => {
  assert.match(mcpOrderToolDescriptions.place_order, /later turn/i);
  assert.match(mcpOrderToolDescriptions.place_order, /cannot verify/i);
  assert.match(mcpOrderToolDescriptions.preview_order, /default budget/i);
  assert.match(mcpOrderToolDescriptions.preview_order, /₹2,000/i);
  assert.match(mcpOrderToolDescriptions.place_order, /above ₹2,000/i);
  assert.deepEqual(mcpOrderTools.map((tool) => tool.name), [
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
  ]);
  assert.deepEqual(mcpOrderTools[5].inputSchema.required, [
    "confirmation_id",
    "idempotency_key",
  ]);
  for (const tool of mcpOrderTools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.outputSchema.type, "object");
  }
});
