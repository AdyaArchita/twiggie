export const mcpOrderToolDescriptions = Object.freeze({
  preview_order: [
    "Create a server-priced snapshot of the authenticated user's active cart.",
    "Show the complete preview and wait for a later user turn before calling place_order.",
    "When browser approval is required, return and direct the user to browser_approval_url; the URL alone does not approve the order.",
  ].join(" "),
  place_order: [
    "Place an order using a valid, unexpired confirmation_id returned by preview_order.",
    "Call this only after the user explicitly says yes in a later turn than the preview.",
    "For totals above the user's default budget or ₹2,000, browser approval is also required.",
    "The server cannot verify a chat yes supplied by an outside MCP client; the client must enforce this consent rule.",
  ].join(" "),
});

export const mcpOrderTools = Object.freeze([
  Object.freeze({
    name: "preview_order",
    description: mcpOrderToolDescriptions.preview_order,
    inputSchema: Object.freeze({
      type: "object",
      properties: Object.freeze({}),
      additionalProperties: false,
    }),
  }),
  Object.freeze({
    name: "place_order",
    description: mcpOrderToolDescriptions.place_order,
    inputSchema: Object.freeze({
      type: "object",
      properties: Object.freeze({
        confirmation_id: Object.freeze({
          type: "string",
          format: "uuid",
        }),
        idempotency_key: Object.freeze({
          type: "string",
          minLength: 1,
          maxLength: 200,
        }),
      }),
      required: Object.freeze(["confirmation_id", "idempotency_key"]),
      additionalProperties: false,
    }),
  }),
]);
