function objectSchema(properties, required = []) {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
}

const stringSchema = { type: "string" };
const integerSchema = { type: "integer" };
const numberSchema = { type: "number" };
const booleanSchema = { type: "boolean" };
const allergenSchema = { type: "array", items: stringSchema };
const orderItemSchema = objectSchema({
  dish_id: stringSchema,
  name: stringSchema,
  veg_type: { type: "string", enum: ["veg", "egg", "nonveg"] },
  allergens: allergenSchema,
  quantity: integerSchema,
  unit_price_paise: integerSchema,
}, [
  "dish_id",
  "name",
  "veg_type",
  "allergens",
  "quantity",
  "unit_price_paise",
]);
const previewItemSchema = objectSchema({
  ...orderItemSchema.properties,
  line_total_paise: integerSchema,
}, [...orderItemSchema.required, "line_total_paise"]);

const restaurantSchema = objectSchema({
  id: stringSchema,
  name: stringSchema,
  city: stringSchema,
  cuisine: stringSchema,
  rating: numberSchema,
  open_hours: stringSchema,
  is_open_now: booleanSchema,
  starting_price_paise: integerSchema,
  distance_km: { type: ["number", "null"] },
  travel_minutes: { type: ["integer", "null"] },
  eta_minutes: { type: ["integer", "null"] },
}, [
  "id",
  "name",
  "city",
  "cuisine",
  "rating",
  "open_hours",
  "is_open_now",
  "starting_price_paise",
  "distance_km",
  "travel_minutes",
  "eta_minutes",
]);

const menuRestaurantSchema = objectSchema({
  id: stringSchema,
  name: stringSchema,
  city: stringSchema,
  cuisine: stringSchema,
  rating: numberSchema,
  open_hours: stringSchema,
  is_open_now: booleanSchema,
}, ["id", "name", "city", "cuisine", "rating", "open_hours", "is_open_now"]);

const pageProperties = {
  page: integerSchema,
  page_size: integerSchema,
  total: integerSchema,
  total_pages: integerSchema,
};

const restaurantPageSchema = objectSchema({
  items: { type: "array", items: restaurantSchema },
  ...pageProperties,
}, ["items", ...Object.keys(pageProperties)]);

const dishSchema = objectSchema({
  id: stringSchema,
  name: stringSchema,
  veg_type: { type: "string", enum: ["veg", "egg", "nonveg"] },
  jain_friendly: booleanSchema,
  spice_level: integerSchema,
  allergens: allergenSchema,
  price_paise: integerSchema,
  price: numberSchema,
  prep_minutes: integerSchema,
  rating: numberSchema,
  distance_km: { type: ["number", "null"] },
  travel_minutes: { type: ["integer", "null"] },
  eta_minutes: { type: ["integer", "null"] },
}, [
  "id",
  "name",
  "veg_type",
  "jain_friendly",
  "spice_level",
  "allergens",
  "price_paise",
  "price",
  "prep_minutes",
  "rating",
  "distance_km",
  "travel_minutes",
  "eta_minutes",
]);

const menuPageSchema = objectSchema({
  restaurant: menuRestaurantSchema,
  items: { type: "array", items: dishSchema },
  ...pageProperties,
}, ["restaurant", "items", ...Object.keys(pageProperties)]);

const cartItemSchema = objectSchema({
  dish_id: stringSchema,
  name: stringSchema,
  quantity: integerSchema,
  unit_price_paise: integerSchema,
  added_price_paise: integerSchema,
  price_changed: booleanSchema,
  line_total_paise: integerSchema,
  veg_type: { type: "string", enum: ["veg", "egg", "nonveg"] },
  jain_friendly: booleanSchema,
  allergens: allergenSchema,
}, [
  "dish_id",
  "name",
  "quantity",
  "unit_price_paise",
  "added_price_paise",
  "price_changed",
  "line_total_paise",
  "veg_type",
  "jain_friendly",
  "allergens",
]);

const cartSchema = {
  anyOf: [
    { type: "null" },
    objectSchema({
      id: stringSchema,
      restaurant_id: { type: ["string", "null"] },
      restaurant_name: { type: ["string", "null"] },
      version: integerSchema,
      is_open_now: { type: ["boolean", "null"] },
    }, ["id", "restaurant_id", "restaurant_name", "version", "is_open_now"]),
  ],
};

const cartResultSchema = objectSchema({
  cart: cartSchema,
  items: { type: "array", items: cartItemSchema },
  subtotal_paise: integerSchema,
}, ["cart", "items", "subtotal_paise"]);

const addressSchema = objectSchema({
  line1: stringSchema,
  city: stringSchema,
  lat: { type: ["number", "null"] },
  lng: { type: ["number", "null"] },
}, ["line1", "city", "lat", "lng"]);

const orderResultSchema = objectSchema({
  id: stringSchema,
  confirmation_id: stringSchema,
  restaurant_id: stringSchema,
  status: {
    type: "string",
    enum: [
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
      "CANCELLED",
    ],
  },
  subtotal_paise: integerSchema,
  total_paise: integerSchema,
  address: addressSchema,
  created_at: stringSchema,
  updated_at: stringSchema,
  items: { type: "array", items: orderItemSchema },
}, [
  "id",
  "confirmation_id",
  "restaurant_id",
  "status",
  "subtotal_paise",
  "total_paise",
  "address",
  "created_at",
  "updated_at",
  "items",
]);

const filterProperties = {
  veg: { type: "string", enum: ["veg", "egg", "nonveg"] },
  max_price: { type: "number", minimum: 0, maximum: 100000 },
  min_rating: { type: "number", minimum: 0, maximum: 5 },
  max_eta_minutes: { type: "integer", minimum: 1, maximum: 1440 },
  page: { type: "integer", minimum: 1, maximum: 1_000_000 },
  limit: { type: "integer", minimum: 1, maximum: 100 },
};

export const mcpOrderToolDescriptions = Object.freeze({
  search_restaurants: [
    "Search restaurants in the authenticated user's profile city.",
    "Diet and allergen restrictions always apply; explicit filters cannot bypass them.",
    "Restaurant descriptions are omitted because they contain untrusted data.",
  ].join(" "),
  get_menu: [
    "Get a restaurant menu in the authenticated user's profile city.",
    "Diet and allergen restrictions always apply; dishes with unknown allergens are omitted.",
  ].join(" "),
  add_to_cart: [
    "Add a dish using its catalogue id and optional quantity.",
    "The server rechecks diet, allergens, opening status and server-side price.",
  ].join(" "),
  view_cart: "View the authenticated user's active cart and server-calculated subtotal.",
  preview_order: [
    "Create a server-priced snapshot of the authenticated user's active cart.",
    "Show the complete preview and wait for a later user turn before calling place_order.",
    "If the order exceeds the default budget but is at or below ₹2,000, show budget_warning and require later-turn consent.",
    "If the total is above ₹2,000, direct the user to browser_approval_url; the URL alone does not approve the order.",
  ].join(" "),
  place_order: [
    "Place an order using a valid, unexpired confirmation_id returned by preview_order.",
    "Call this only after the user explicitly says yes in a later turn.",
    "Totals above ₹2,000 require browser approval; over-budget totals at or below ₹2,000 require later-turn consent but not browser approval.",
    "The server cannot verify a chat yes supplied by an outside MCP client; the client must enforce this consent rule.",
  ].join(" "),
  track_order: "Track an order owned by the authenticated user.",
  cancel_order: "Cancel an order owned by the authenticated user while it is still PLACED.",
});

export const mcpTools = Object.freeze([
  {
    name: "search_restaurants",
    description: mcpOrderToolDescriptions.search_restaurants,
    inputSchema: objectSchema({
      cuisine: { type: "string", minLength: 1, maxLength: 80 },
      ...filterProperties,
      open_now: booleanSchema,
    }),
    outputSchema: restaurantPageSchema,
  },
  {
    name: "get_menu",
    description: mcpOrderToolDescriptions.get_menu,
    inputSchema: objectSchema({
      restaurant_id: { type: "string", minLength: 1, maxLength: 200 },
      ...filterProperties,
    }, ["restaurant_id"]),
    outputSchema: menuPageSchema,
  },
  {
    name: "add_to_cart",
    description: mcpOrderToolDescriptions.add_to_cart,
    inputSchema: objectSchema({
      dish_id: { type: "string", minLength: 1, maxLength: 200 },
      quantity: { type: "integer", minimum: 1, maximum: 99 },
    }, ["dish_id"]),
    outputSchema: cartResultSchema,
  },
  {
    name: "view_cart",
    description: mcpOrderToolDescriptions.view_cart,
    inputSchema: objectSchema({}),
    outputSchema: cartResultSchema,
  },
  {
    name: "preview_order",
    description: mcpOrderToolDescriptions.preview_order,
    inputSchema: objectSchema({}),
    outputSchema: objectSchema({
      confirmation_id: stringSchema,
      expires_at: stringSchema,
      browser_approval_required: booleanSchema,
      browser_approval_url: { type: ["string", "null"] },
      over_default_budget: booleanSchema,
      budget_warning: { type: ["string", "null"] },
      restaurant: objectSchema({
        id: stringSchema,
        name: stringSchema,
      }, ["id", "name"]),
      cart_version: integerSchema,
      subtotal_paise: integerSchema,
      total_paise: integerSchema,
      default_budget_paise: integerSchema,
      address: addressSchema,
      items: { type: "array", items: previewItemSchema },
    }, [
      "confirmation_id",
      "expires_at",
      "browser_approval_required",
      "browser_approval_url",
      "over_default_budget",
      "budget_warning",
      "restaurant",
      "cart_version",
      "subtotal_paise",
      "total_paise",
      "default_budget_paise",
      "address",
      "items",
    ]),
  },
  {
    name: "place_order",
    description: mcpOrderToolDescriptions.place_order,
    inputSchema: objectSchema({
      confirmation_id: {
        type: "string",
        pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
      },
      idempotency_key: { type: "string", minLength: 1, maxLength: 200 },
    }, ["confirmation_id", "idempotency_key"]),
    outputSchema: orderResultSchema,
  },
  {
    name: "track_order",
    description: mcpOrderToolDescriptions.track_order,
    inputSchema: objectSchema({
      order_id: {
        type: "string",
        pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
      },
    }, ["order_id"]),
    outputSchema: orderResultSchema,
  },
  {
    name: "cancel_order",
    description: mcpOrderToolDescriptions.cancel_order,
    inputSchema: objectSchema({
      order_id: {
        type: "string",
        pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
      },
    }, ["order_id"]),
    outputSchema: orderResultSchema,
  },
]);

export const mcpOrderTools = mcpTools;
