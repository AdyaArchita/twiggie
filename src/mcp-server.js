import Ajv from "ajv";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { mcpTools } from "./mcp-order-tool-descriptions.js";

const validators = new Map();
const ajv = new Ajv({ allErrors: true, strict: false });
for (const tool of mcpTools) {
  validators.set(tool.name, {
    input: ajv.compile(tool.inputSchema),
    output: ajv.compile(tool.outputSchema),
  });
}

function toolFailure(code, message) {
  return {
    isError: true,
    content: [{ type: "text", text: `${code}: ${message}` }],
  };
}

function validationMessage(validator) {
  return (validator.errors ?? [])
    .map((error) => `${error.instancePath || "/"} ${error.message}`)
    .join("; ");
}

function filtersUrl(filters) {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) {
      searchParams.set(key, String(value));
    }
  }
  return new URL(`http://twiggie.local/?${searchParams}`);
}

function serviceError(error, log) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
    return toolFailure(error.code ?? "request_failed", error.message);
  }
  const code = typeof error?.code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(error.code)
    ? error.code
    : "unknown";
  log?.(`mcp_tool_failed code=${code}`);
  return toolFailure("internal_error", "The tool request could not be completed.");
}

function createToolHandler({
  userId,
  authService,
  catalogService,
  cartService,
  orderService,
  log,
}) {
  return async function callTool(name, input) {
    const args = input ?? {};
    const tool = mcpTools.find((entry) => entry.name === name);
    const validator = validators.get(name);
    if (!tool || !validator) {
      return toolFailure("tool_not_found", "The requested tool is not available.");
    }
    if (!validator.input(args)) {
      return toolFailure("invalid_arguments", validationMessage(validator.input));
    }

    try {
      const result = await (async () => {
        switch (name) {
          case "search_restaurants": {
            const profile = await authService.getProfile(userId);
            return catalogService.searchRestaurants(profile, filtersUrl(args));
          }
          case "get_menu": {
            const { restaurant_id: restaurantId, ...filters } = args;
            const profile = await authService.getProfile(userId);
            return catalogService.getRestaurantMenu(
              profile,
              restaurantId,
              filtersUrl(filters),
            );
          }
          case "add_to_cart":
            return cartService.addItem(userId, args);
          case "view_cart":
            return cartService.getCart(userId);
          case "preview_order":
            return orderService.previewOrder(userId);
          case "place_order":
            return orderService.placeOrder(userId, args);
          case "track_order":
            return orderService.trackOrder(userId, args.order_id);
          case "cancel_order":
            return orderService.cancelOrder(userId, args.order_id);
          default:
            return toolFailure("tool_not_found", "The requested tool is not available.");
        }
      })();

      if (!validator.output(result)) {
        return toolFailure("invalid_tool_output", "The service returned an invalid tool response.");
      }
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      return serviceError(error, log);
    }
  };
}

export async function handleMcpRequest(
  request,
  response,
  services,
) {
  const server = new Server(
    { name: "twiggy-genie", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: mcpTools,
  }));
  const callTool = createToolHandler(services);
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => ({
    ...(await callTool(params.name, params.arguments)),
  }));

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  let connected = false;
  try {
    await server.connect(transport);
    connected = true;
    await transport.handleRequest(request, response);
  } finally {
    if (connected) {
      await server.close();
    } else {
      await transport.close();
    }
  }
}
