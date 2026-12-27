const sessionLoading = document.querySelector("#session-loading");
const loginPanel = document.querySelector("#login-panel");
const loginForm = document.querySelector("#login-form");
const signupForm = document.querySelector("#signup-form");
const loginError = document.querySelector("#login-error");
const signupError = document.querySelector("#signup-error");
const localMockEntry = document.querySelector("#local-mock-entry");
const appPanel = document.querySelector("#genie-app");
const sessionBadge = document.querySelector("#session-badge");
const mockBanner = document.querySelector("#mock-banner");
const chatForm = document.querySelector("#chat-form");
const messageInput = document.querySelector("#message-input");
const charCount = document.querySelector("#char-count");
const messages = document.querySelector("#messages");
const chatStatus = document.querySelector("#chat-status");
const sendButton = document.querySelector("#send-message");
const stopButton = document.querySelector("#cancel-response");
const cartPanel = document.querySelector("#cart-panel");
const cartItems = document.querySelector("#cart-items");
const cartStatus = document.querySelector("#cart-status");
const cartSkeleton = document.querySelector("#cart-skeleton");
const retryCartButton = document.querySelector("#retry-cart");
const cartCount = document.querySelector("#cart-count");
const cartTotal = document.querySelector("#cart-total");
const cartBudgetBlock = document.querySelector("#cart-budget-block");
const cartBudgetLabel = document.querySelector("#cart-budget-label");
const cartBudgetValue = document.querySelector("#cart-budget-value");
const cartBudgetProgress = document.querySelector("#cart-budget-progress");
const cartWarning = document.querySelector("#cart-warning");
const cartPreviewButton = document.querySelector("#cart-preview");
const mobileCartButton = document.querySelector("#mobile-cart-button");
const mobileCartCount = document.querySelector("#mobile-cart-count");
const mobileCartTotal = document.querySelector("#mobile-cart-total");
const cartScrim = document.querySelector("#cart-scrim");

const ORDER_STEPS = [
  ["PLACED", "Placed"],
  ["ACCEPTED", "Accepted"],
  ["PREPARING", "Preparing"],
  ["OUT_FOR_DELIVERY", "On the way"],
  ["DELIVERED", "Delivered"],
];

const TOOL_VERBS = {
  search_restaurants: "Searched restaurants",
  get_menu: "Read the menu",
  add_to_cart: "Added to cart",
  view_cart: "Checked your cart",
  preview_order: "Previewed the order",
  place_order: "Placed the order",
  track_order: "Checked order status",
  cancel_order: "Cancelled the order",
};

const ALLERGEN_ALIASES = new Map([
  ["dairy", ["dairy"]],
  ["egg", ["egg"]],
  ["eggs", ["egg"]],
  ["gluten", ["gluten"]],
  ["ground_nut", ["peanut"]],
  ["ground_nuts", ["peanut"]],
  ["groundnut", ["peanut"]],
  ["groundnuts", ["peanut"]],
  ["milk", ["dairy"]],
  ["nut", ["peanut", "tree_nut"]],
  ["nuts", ["peanut", "tree_nut"]],
  ["peanut", ["peanut"]],
  ["peanuts", ["peanut"]],
  ["shellfish", ["shellfish"]],
  ["soy", ["soy"]],
  ["soya", ["soy"]],
  ["tree_nut", ["tree_nut"]],
  ["tree_nuts", ["tree_nut"]],
  ["wheat", ["gluten"]],
]);

const ALLERGY_PHRASE_ALIASES = [
  [/\b(?:tree[\s_-]*nuts?|cashews?|almonds?|walnuts?|pistachios?)\b/i, "tree_nut"],
  [/\b(?:ground[\s_-]*nuts?|peanuts?)\b/i, "peanut"],
  [/\b(?:nuts?)\b/i, "nuts"],
  [/\b(?:dairy|milk)\b/i, "dairy"],
  [/\b(?:gluten|wheat)\b/i, "gluten"],
  [/\b(?:soy|soya)\b/i, "soy"],
  [/\b(?:shellfish|prawns?|shrimps?|crabs?)\b/i, "shellfish"],
  [/\b(?:eggs?)\b/i, "egg"],
];

const ALLERGY_INTENT_PATTERN =
  /\b(?:allerg(?:y|ic|ies)|intoleran(?:t|ce)|avoid|exclude|without|free|no)\b/i;

function canonicalizeAllergens(values) {
  const normalized = new Set();
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }
    const alias = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const canonical = ALLERGEN_ALIASES.get(alias);
    if (!canonical) {
      continue;
    }
    for (const allergen of canonical) {
      normalized.add(allergen);
    }
  }
  return [...normalized].sort();
}

function detectAllergensInMessage(text) {
  if (typeof text !== "string" || !ALLERGY_INTENT_PATTERN.test(text)) {
    return [];
  }
  const raw = [];
  for (const [pattern, alias] of ALLERGY_PHRASE_ALIASES) {
    if (pattern.test(text)) {
      raw.push(alias);
    }
  }
  return canonicalizeAllergens(raw);
}

const MOCK_BUDGET_PAISE = 50_000;
const MOCK_RESTAURANTS = [
  {
    id: "demo-restaurant-1",
    name: "Green Chilli Kitchen",
    city: "Bengaluru",
    cuisine: "South Indian",
    rating: 4.6,
    is_open_now: true,
    starting_price_paise: 18000,
    eta_minutes: 24,
    distance_km: 2.1,
  },
  {
    id: "demo-restaurant-2",
    name: "Spice Courtyard",
    city: "Bengaluru",
    cuisine: "North Indian",
    rating: 4.4,
    is_open_now: true,
    starting_price_paise: 21000,
    eta_minutes: 31,
    distance_km: 3.4,
  },
  {
    id: "demo-restaurant-3",
    name: "Midnight Tiffin Co.",
    city: "Bengaluru",
    cuisine: "Street Food",
    rating: 4.2,
    is_open_now: false,
    starting_price_paise: 14000,
    eta_minutes: null,
    distance_km: 4.0,
  },
];

const MOCK_DISHES = [
  {
    id: "demo-dish-1",
    restaurant_id: "demo-restaurant-1",
    name: "Paneer Pepper Dosa",
    veg_type: "veg",
    jain_friendly: false,
    allergens: ["dairy"],
    price_paise: 24000,
    spice_level: 3,
    prep_time_minutes: 12,
  },
  {
    id: "demo-dish-2",
    restaurant_id: "demo-restaurant-1",
    name: "Ghee Roast Masala Dosa",
    veg_type: "veg",
    jain_friendly: true,
    allergens: ["dairy"],
    price_paise: 19500,
    spice_level: 1,
    prep_time_minutes: 10,
  },
  {
    id: "demo-dish-3",
    restaurant_id: "demo-restaurant-1",
    name: "Chilli Egg Uttapam",
    veg_type: "egg",
    jain_friendly: false,
    allergens: ["egg"],
    price_paise: 22500,
    spice_level: 4,
    prep_time_minutes: 14,
  },
  {
    id: "demo-dish-cashew",
    restaurant_id: "demo-restaurant-1",
    name: "Cashew Kurma Parotta",
    veg_type: "veg",
    jain_friendly: false,
    allergens: ["tree_nut", "dairy"],
    price_paise: 26500,
    spice_level: 2,
    prep_time_minutes: 15,
  },
  {
    id: "demo-dish-unverified",
    restaurant_id: "demo-restaurant-1",
    name: "Chef Special Masala Thali",
    veg_type: "veg",
    jain_friendly: false,
    allergens: [],
    price_paise: 28000,
    spice_level: 2,
    prep_time_minutes: 16,
  },
  {
    id: "demo-dish-4",
    restaurant_id: "demo-restaurant-2",
    name: "Smoked Dal Tadka Bowl",
    veg_type: "veg",
    jain_friendly: true,
    allergens: ["dairy"],
    price_paise: 26000,
    spice_level: 3,
    prep_time_minutes: 16,
  },
  {
    id: "demo-dish-5",
    restaurant_id: "demo-restaurant-2",
    name: "Malabar Pepper Chicken",
    veg_type: "nonveg",
    jain_friendly: false,
    allergens: ["dairy"],
    price_paise: 32000,
    spice_level: 4,
    prep_time_minutes: 18,
  },
];

let csrfToken = null;
let conversationId = null;
let activeController = null;
let assistantMessage = null;
let typingMessage = null;
let currentTraceGroup = null;
let activeToolSteps = new Map();
let activePreviewCard = null;
let busy = false;
let localMockAvailable = false;
let mockMode = false;
let mockTurn = 0;
let mockCart = null;
let mockPendingPreview = null;
let mockOrder = null;
let mockOrderSequence = 0;
let mockProfileAllergens = [];
let userBudgetPaise = null;

function money(paise) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  }).format(Number(paise ?? 0) / 100);
}

function createFoodMark(vegType) {
  const mark = document.createElement("span");
  const normalized = vegType === "veg" || vegType === "egg" || vegType === "nonveg"
    ? vegType
    : "unknown";
  mark.className = `food-mark food-mark-${normalized}`;
  mark.title = normalized === "veg"
    ? "Vegetarian"
    : normalized === "egg"
      ? "Contains egg"
      : normalized === "nonveg"
        ? "Non-vegetarian"
        : "Diet unspecified";
  mark.setAttribute("aria-label", mark.title);
  return mark;
}

function scrollMessagesToBottom() {
  messages.scrollTop = messages.scrollHeight;
}

function appendMessage(role, text, extraClass = "") {
  const message = document.createElement("div");
  message.className = `message ${role}${extraClass ? ` ${extraClass}` : ""}`;
  message.textContent = text;
  messages.append(message);
  scrollMessagesToBottom();
  return message;
}

function appendErrorCard({ title, body, note, retryText, isModelBusy = false }) {
  const card = document.createElement("div");
  card.className = `message error${isModelBusy ? " model-busy" : ""}`;
  card.setAttribute("role", "alert");

  const heading = document.createElement("strong");
  heading.className = "error-card-title";
  heading.textContent = title;
  card.append(heading);

  const detail = document.createElement("span");
  detail.className = "error-card-body";
  detail.textContent = body;
  card.append(detail);

  if (note) {
    const sub = document.createElement("span");
    sub.className = "error-card-note";
    sub.textContent = note;
    card.append(sub);
  }

  if (retryText) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "retry-button";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => {
      if (!busy) {
        void sendMessage(retryText);
      }
    });
    card.append(retry);
  }

  messages.append(card);
  scrollMessagesToBottom();
  return card;
}

function showTypingIndicator() {
  if (typingMessage || assistantMessage) {
    return;
  }
  const bubble = document.createElement("div");
  bubble.className = "message assistant";
  bubble.setAttribute("aria-label", "Genie is responding");
  const dots = document.createElement("div");
  dots.className = "typing-indicator";
  for (let i = 0; i < 3; i += 1) {
    const dot = document.createElement("span");
    dot.className = "typing-dot";
    dots.append(dot);
  }
  bubble.append(dots);
  typingMessage = bubble;
  messages.append(bubble);
  scrollMessagesToBottom();
}

function clearTypingIndicator() {
  if (typingMessage) {
    typingMessage.remove();
    typingMessage = null;
  }
}

function addSuggestion(container, label, detail, message) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "suggestion-chip";
  const title = document.createElement("span");
  title.textContent = label;
  const sub = document.createElement("small");
  sub.textContent = detail;
  button.append(title, sub);
  button.addEventListener("click", () => void sendMessage(message));
  container.append(button);
}

function appendWelcome() {
  messages.replaceChildren();
  activePreviewCard = null;
  currentTraceGroup = null;
  activeToolSteps.clear();

  const welcome = document.createElement("div");
  welcome.className = "welcome-message";
  const icon = document.createElement("div");
  icon.className = "welcome-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "✦";
  const title = document.createElement("h2");
  title.textContent = mockMode
    ? "Local demo ready to explore."
    : "Your next good meal starts here.";
  const copy = document.createElement("p");
  copy.textContent = mockMode
    ? "Try searching sample kitchens, adding dishes, reviewing a preview, or triggering a 429 busy state."
    : "Describe what you’re craving. Genie checks what’s open and filters against your saved diet and allergens.";
  welcome.append(icon, title, copy);

  const suggestions = document.createElement("div");
  suggestions.className = "suggestion-row";
  addSuggestion(suggestions, "Spicy under ₹300", "Open now, filtered safely", "Find something spicy under ₹300 that arrives soon.");
  addSuggestion(suggestions, "Vegetarian kitchens", "Browse open spots near you", "Find vegetarian food that is open now.");
  addSuggestion(suggestions, "Review my order", "Preview total before saying yes", "Review my order.");
  addSuggestion(suggestions, "Help me choose", "Quick lunch ideas", "I want something tasty for lunch.");

  messages.append(welcome, suggestions);
  messages.scrollTop = 0;
}

function appendAssistantText(delta) {
  clearTypingIndicator();
  if (!assistantMessage) {
    assistantMessage = appendMessage("assistant", "");
  }
  assistantMessage.textContent += delta;
  scrollMessagesToBottom();
}

function setBusy(value) {
  busy = value;
  sendButton.disabled = value;
  messageInput.disabled = value;
  stopButton.hidden = !value;
  document.querySelector("#new-chat").disabled = value;
  cartPreviewButton.disabled = value || !Number(cartCount.textContent);
  for (const el of messages.querySelectorAll("[data-busy-lock]")) {
    el.disabled = value;
  }
  if (!value) {
    clearTypingIndicator();
    activeController = null;
    if (currentTraceGroup) {
      updateTraceGroupSummary(currentTraceGroup);
    }
  }
}

function setAuthError(form, message) {
  const target = form === "signup" ? signupError : loginError;
  target.textContent = message ?? "";
}

function updateCharCount() {
  charCount.textContent = `${messageInput.value.length} / 2000`;
}

async function responseError(response) {
  let message = `Request failed (${response.status}).`;
  try {
    const body = await response.json();
    message = body?.error?.message ?? body?.message ?? message;
  } catch {
    return message;
  }
  return message;
}

function showAuthMode(mode) {
  const showSignup = mode === "signup";
  loginForm.hidden = showSignup;
  signupForm.hidden = !showSignup;
  document.querySelector("#show-login").classList.toggle("is-active", !showSignup);
  document.querySelector("#show-login").setAttribute("aria-selected", String(!showSignup));
  document.querySelector("#show-signup").classList.toggle("is-active", showSignup);
  document.querySelector("#show-signup").setAttribute("aria-selected", String(showSignup));
  setAuthError("login", "");
  setAuthError("signup", "");
}

function updateMobileCartVisibility() {
  const isDesktop = window.matchMedia("(min-width: 761px)").matches;
  mobileCartButton.hidden = isDesktop || appPanel.hidden;
}

function showLoggedIn() {
  mockMode = false;
  sessionLoading.hidden = true;
  mockBanner.hidden = true;
  sessionBadge.hidden = false;
  sessionBadge.classList.remove("mock");
  sessionBadge.textContent = "Signed in";
  loginPanel.hidden = true;
  appPanel.hidden = false;
  appendWelcome();
  updateMobileCartVisibility();
  void loadCart();
  messageInput.focus();
}

function emptyMockCart() {
  return {
    cart: null,
    items: [],
    subtotal_paise: 0,
    budget_warning: null,
  };
}

function showLocalMock() {
  if (!localMockAvailable) {
    return;
  }
  mockMode = true;
  csrfToken = null;
  conversationId = "local-demo";
  userBudgetPaise = MOCK_BUDGET_PAISE;
  mockTurn = 0;
  mockCart = emptyMockCart();
  mockPendingPreview = null;
  mockOrder = null;
  mockOrderSequence = 0;
  mockProfileAllergens = [];
  sessionLoading.hidden = true;
  loginPanel.hidden = true;
  appPanel.hidden = false;
  mockBanner.hidden = false;
  sessionBadge.hidden = false;
  sessionBadge.classList.add("mock");
  sessionBadge.textContent = "Local mock";
  appendWelcome();
  renderCart(mockCart);
  appendMessage(
    "assistant",
    "You’re in LOCAL MOCK mode. Sample SSE responses, restaurants, cart totals and order updates run inside this browser only — no Gemini call or real order is ever made.",
  );
  updateMobileCartVisibility();
  messageInput.focus();
}

function showSignedOut() {
  mockMode = false;
  csrfToken = null;
  conversationId = null;
  userBudgetPaise = null;
  mockPendingPreview = null;
  mockOrder = null;
  mockProfileAllergens = [];
  sessionLoading.hidden = true;
  appPanel.hidden = true;
  loginPanel.hidden = false;
  mockBanner.hidden = true;
  setMobileCartOpen(false, { restoreFocus: false });
  mobileCartButton.hidden = true;
  localMockEntry.hidden = !localMockAvailable;
  showAuthMode("login");
  loginForm.reset();
  signupForm.reset();
}

function renderCart(cart) {
  cartSkeleton.hidden = true;
  retryCartButton.hidden = true;
  const items = Array.isArray(cart?.items) ? cart.items : [];
  cartItems.replaceChildren();

  if (items.length === 0) {
    const empty = document.createElement("li");
    empty.className = "cart-empty";
    empty.textContent = "Your cart is empty. Ask Genie for a dish or tap “Add to cart” on any menu card.";
    cartItems.append(empty);
  }

  for (const item of items) {
    const row = document.createElement("li");
    const main = document.createElement("div");
    main.className = "cart-item-main";
    main.append(createFoodMark(item.veg_type));

    const copy = document.createElement("div");
    copy.className = "cart-item-copy";
    const name = document.createElement("span");
    name.className = "item-name";
    name.textContent = item.name ?? "Dish";
    const meta = document.createElement("span");
    meta.className = "item-meta";
    meta.textContent = `Qty ${item.quantity} × ${money(item.unit_price_paise ?? Math.round((item.line_total_paise ?? 0) / Math.max(1, item.quantity ?? 1)))}`;
    copy.append(name, meta);

    if (item.price_changed) {
      const changed = document.createElement("span");
      changed.className = "price-changed-note";
      changed.textContent = "Price changed; check your preview.";
      copy.append(changed);
    }
    main.append(copy);

    const price = document.createElement("strong");
    price.className = "cart-item-price";
    price.textContent = money(item.line_total_paise);
    row.append(main, price);
    cartItems.append(row);
  }

  const count = items.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
  const subtotalPaise = Number(cart?.subtotal_paise ?? 0);
  cartCount.textContent = String(count);
  mobileCartCount.textContent = String(count);
  cartTotal.textContent = money(subtotalPaise);
  mobileCartTotal.textContent = money(subtotalPaise);

  if (items.length === 0) {
    cartStatus.textContent = "Ready when you are";
  } else {
    const restaurantName = cart?.cart?.restaurant_name ?? cart?.restaurant_name ?? "Items in your cart";
    const version = cart?.cart?.version;
    cartStatus.textContent = version !== undefined
      ? `${restaurantName} · v${version}`
      : restaurantName;
  }

  const effectiveBudgetPaise = Number.isFinite(userBudgetPaise) && userBudgetPaise > 0
    ? userBudgetPaise
    : null;
  if (effectiveBudgetPaise && items.length > 0) {
    const pct = Math.min(100, Math.round((subtotalPaise / effectiveBudgetPaise) * 100));
    const over = subtotalPaise > effectiveBudgetPaise;
    cartBudgetBlock.hidden = false;
    cartBudgetProgress.value = pct;
    cartBudgetProgress.classList.toggle("is-over", over);
    cartBudgetLabel.textContent = over ? "Over default budget" : "Default budget";
    cartBudgetValue.textContent = `${money(subtotalPaise)} / ${money(effectiveBudgetPaise)}`;
  } else {
    cartBudgetBlock.hidden = true;
  }

  const warning = cart?.budget_warning
    ?? cart?.cart?.budget_warning
    ?? (cart?.over_budget ? "This cart is above your default budget. Review the total carefully." : "");
  cartWarning.textContent = warning;
  cartWarning.hidden = !warning;
  cartPreviewButton.disabled = busy || items.length === 0;
  updateMobileCartVisibility();
}

async function loadCart() {
  if (mockMode) {
    renderCart(mockCart);
    return;
  }
  cartStatus.textContent = "Loading your cart…";
  cartSkeleton.hidden = false;
  retryCartButton.hidden = true;
  cartItems.replaceChildren();
  try {
    const response = await fetch("/api/genie/cart", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(await responseError(response));
    }
    renderCart(await response.json());
  } catch (error) {
    cartSkeleton.hidden = true;
    cartStatus.textContent = error instanceof Error
      ? error.message
      : "Could not load your cart.";
    retryCartButton.hidden = false;
  }
}

function summarizeArgs(args) {
  if (!args || typeof args !== "object") {
    return "";
  }
  const hidden = new Set(["confirmation_id", "idempotency_key", "restaurant_id", "dish_id", "order_id"]);
  const parts = [];
  for (const [key, value] of Object.entries(args)) {
    if (hidden.has(key) || value === undefined || value === null || value === "") {
      continue;
    }
    if (key === "max_price_paise") {
      parts.push(`up to ${money(value)}`);
    } else if (Array.isArray(value)) {
      parts.push(`${key}: ${value.join(", ")}`);
    } else {
      parts.push(`${key.replaceAll("_", " ")}: ${String(value)}`);
    }
  }
  return parts.join(", ");
}

function ensureTraceGroup() {
  if (currentTraceGroup) {
    return currentTraceGroup;
  }
  const details = document.createElement("details");
  details.className = "tool-trace-group";
  details.open = true;
  const summary = document.createElement("summary");
  const label = document.createElement("span");
  label.className = "trace-summary-label";
  label.textContent = "Working with Twiggy tools…";
  const count = document.createElement("span");
  count.className = "trace-summary-count";
  summary.append(label, count);
  const list = document.createElement("ol");
  list.className = "tool-trace-list";
  details.append(summary, list);
  messages.append(details);
  currentTraceGroup = details;
  scrollMessagesToBottom();
  return details;
}

function updateTraceGroupSummary(group) {
  const steps = group.querySelectorAll(".tool-step");
  const running = group.querySelectorAll(".tool-step.is-running").length;
  const errors = group.querySelectorAll(".tool-step.is-error").length;
  const label = group.querySelector(".trace-summary-label");
  const count = group.querySelector(".trace-summary-count");
  if (!label || !count) {
    return;
  }
  if (running > 0) {
    label.textContent = "Working with Twiggy tools…";
  } else if (errors > 0) {
    label.textContent = `Completed with ${errors} ${errors === 1 ? "refusal" : "refusals"}`;
  } else {
    label.textContent = "Tool activity";
  }
  count.textContent = `${steps.length} MCP ${steps.length === 1 ? "call" : "calls"}`;
}

function addToolCallStep(id, name, args) {
  const group = ensureTraceGroup();
  const list = group.querySelector(".tool-trace-list");
  const li = document.createElement("li");
  li.className = "tool-step is-running";
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const badge = document.createElement("span");
  badge.className = "step-badge";
  badge.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "step-text";
  const verb = document.createElement("span");
  verb.className = "step-verb";
  verb.textContent = TOOL_VERBS[name] ?? name;
  text.append(verb);
  const argSummary = summarizeArgs(args);
  if (argSummary) {
    const argSpan = document.createElement("span");
    argSpan.className = "step-args";
    argSpan.textContent = ` · ${argSummary}`;
    text.append(argSpan);
  }
  const state = document.createElement("span");
  state.className = "step-state";
  state.textContent = "Running";
  summary.append(badge, text, state);
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify({ arguments: args ?? {} }, null, 2);
  details.append(summary, pre);
  li.append(details);
  list.append(li);
  activeToolSteps.set(id, { li, state, pre, args });
  updateTraceGroupSummary(group);
  scrollMessagesToBottom();
}

function finishToolCallStep(id, name, result, isError) {
  let step = activeToolSteps.get(id);
  if (!step) {
    addToolCallStep(id, name, {});
    step = activeToolSteps.get(id);
  }
  step.li.classList.remove("is-running");
  step.li.classList.add(isError ? "is-error" : "is-ok");
  step.state.textContent = isError ? "Refused" : "Done";
  step.pre.textContent = JSON.stringify({
    arguments: step.args ?? {},
    result,
  }, null, 2).slice(0, 6000);
  activeToolSteps.delete(id);
  if (currentTraceGroup) {
    updateTraceGroupSummary(currentTraceGroup);
  }
}

function appendResultCard(title, extraClass = "", pillText = "") {
  const card = document.createElement("section");
  card.className = `result-card${extraClass ? ` ${extraClass}` : ""}`;
  const head = document.createElement("div");
  head.className = "result-card-head";
  const heading = document.createElement("h3");
  heading.textContent = title;
  head.append(heading);
  if (pillText) {
    const pill = document.createElement("span");
    pill.className = "result-count-pill";
    pill.textContent = pillText;
    head.append(pill);
  }
  card.append(head);
  messages.append(card);
  scrollMessagesToBottom();
  return card;
}

function addTag(container, text, className = "") {
  const tag = document.createElement("span");
  tag.className = `tag${className ? ` ${className}` : ""}`;
  tag.textContent = text;
  container.append(tag);
}

function renderEmptyResults(card, label) {
  const empty = document.createElement("p");
  empty.className = "empty-state";
  empty.textContent = `No ${label} matched this search. Kitchens may be closed or your filters may be tight. Try widening the budget or asking for another cuisine.`;
  card.append(empty);
}

function renderRestaurantCards(items) {
  const count = Array.isArray(items) ? items.length : 0;
  const card = appendResultCard("Restaurants", "", `${count} ${count === 1 ? "spot" : "spots"}`);
  if (count === 0) {
    renderEmptyResults(card, "restaurants");
    return;
  }
  const grid = document.createElement("div");
  grid.className = "result-grid";
  for (const restaurant of items) {
    const article = document.createElement("article");
    article.className = "restaurant-card";

    const name = document.createElement("h4");
    name.textContent = restaurant.name ?? "Restaurant";

    const meta = document.createElement("p");
    meta.className = "card-meta";
    const details = [
      restaurant.cuisine,
      restaurant.rating ? `★ ${restaurant.rating}` : null,
      restaurant.eta_minutes == null ? null : `~${restaurant.eta_minutes} min`,
      restaurant.starting_price_paise == null ? null : `from ${money(restaurant.starting_price_paise)}`,
    ].filter(Boolean);
    meta.textContent = details.join(" · ");

    const tags = document.createElement("div");
    tags.className = "card-tags";
    addTag(tags, restaurant.is_open_now === false ? "Closed" : "Open now", restaurant.is_open_now === false ? "closed" : "");
    if (restaurant.distance_km != null) {
      addTag(tags, `${restaurant.distance_km} km`, "neutral");
    }

    const viewMenu = document.createElement("button");
    viewMenu.type = "button";
    viewMenu.textContent = restaurant.is_open_now === false ? "Currently closed" : "View menu";
    if (restaurant.is_open_now !== false) {
      viewMenu.dataset.busyLock = "";
    }
    viewMenu.disabled = restaurant.is_open_now === false || busy;
    viewMenu.addEventListener("click", () => {
      void sendMessage(`Show me the menu at ${restaurant.name}.`);
    });

    article.append(name, meta, tags, viewMenu);
    grid.append(article);
  }
  card.append(grid);
}

function renderDishCards(result) {
  const restaurantName = result.restaurant?.name;
  const items = Array.isArray(result.items) ? result.items : [];
  const card = appendResultCard(
    restaurantName ? `Menu · ${restaurantName}` : "Menu",
    "",
    `${items.length} ${items.length === 1 ? "dish" : "dishes"}`,
  );
  if (items.length === 0) {
    renderEmptyResults(card, "dishes");
    return;
  }
  const grid = document.createElement("div");
  grid.className = "result-grid";
  for (const dish of items) {
    const article = document.createElement("article");
    article.className = "dish-card";

    const titleRow = document.createElement("div");
    titleRow.className = "card-title-row";
    const titleWrap = document.createElement("div");
    titleWrap.className = "card-title-with-mark";
    titleWrap.append(createFoodMark(dish.veg_type));
    const name = document.createElement("h4");
    name.textContent = dish.name ?? "Dish";
    titleWrap.append(name);
    const price = document.createElement("span");
    price.className = "dish-price";
    price.textContent = money(dish.price_paise);
    titleRow.append(titleWrap, price);

    const meta = document.createElement("p");
    meta.className = "card-meta";
    meta.textContent = [
      dish.spice_level == null ? null : `Spice ${dish.spice_level}/5`,
      dish.prep_time_minutes == null ? null : `${dish.prep_time_minutes} min prep`,
    ].filter(Boolean).join(" · ");

    const tags = document.createElement("div");
    tags.className = "card-tags";
    if (dish.jain_friendly) {
      addTag(tags, "Jain-friendly");
    }
    if (dish.spice_level >= 4) {
      addTag(tags, "Spicy", "spice");
    }
    if (Array.isArray(dish.allergens) && dish.allergens.length > 0) {
      addTag(tags, `Contains ${dish.allergens.join(", ")}`, "unsafe");
    } else {
      addTag(tags, "Allergens unverified", "unverified");
    }

    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "Add to cart";
    add.dataset.busyLock = "";
    add.disabled = busy;
    add.addEventListener("click", () => {
      void sendMessage(`Add ${dish.name} from ${restaurantName ?? "the menu"} to my cart.`);
    });

    article.append(titleRow);
    if (meta.textContent) {
      article.append(meta);
    }
    article.append(tags, add);
    grid.append(article);
  }
  card.append(grid);
}

function supersedeActivePreview(reasonText = "Replaced by a newer update.") {
  if (!activePreviewCard) {
    return;
  }
  activePreviewCard.classList.add("is-superseded");
  const pill = activePreviewCard.querySelector(".preview-state-pill");
  if (pill) {
    pill.textContent = "Replaced";
  }
  const confirmButton = activePreviewCard.querySelector(".confirm-order");
  if (confirmButton) {
    confirmButton.removeAttribute("data-busy-lock");
    confirmButton.disabled = true;
  }
  const note = activePreviewCard.querySelector(".preview-note");
  if (note) {
    note.textContent = reasonText;
  }
  activePreviewCard = null;
}

function markActivePreviewOrdered() {
  if (!activePreviewCard) {
    return;
  }
  activePreviewCard.classList.remove("is-superseded");
  activePreviewCard.classList.add("is-ordered");
  const pill = activePreviewCard.querySelector(".preview-state-pill");
  if (pill) {
    pill.textContent = "Ordered";
  }
  const confirmButton = activePreviewCard.querySelector(".confirm-order");
  if (confirmButton) {
    confirmButton.removeAttribute("data-busy-lock");
    confirmButton.disabled = true;
    confirmButton.textContent = "Order placed";
  }
  const note = activePreviewCard.querySelector(".preview-note");
  if (note) {
    note.textContent = "This preview was used to place your order.";
  }
  activePreviewCard = null;
}

function renderPreview(preview) {
  supersedeActivePreview("Superseded by a newer order preview.");
  const card = appendResultCard("Order preview", "order-preview-card");
  const pill = document.createElement("span");
  pill.className = "preview-state-pill";
  pill.textContent = preview.browser_approval_required ? "Approval required" : "Awaiting yes";
  card.querySelector(".result-card-head").append(pill);

  const restaurant = document.createElement("p");
  restaurant.className = "card-meta";
  restaurant.textContent = preview.restaurant?.name ?? preview.restaurant_name ?? "Restaurant";
  card.append(restaurant);

  if (Array.isArray(preview.items) && preview.items.length > 0) {
    const list = document.createElement("ul");
    list.className = "preview-items";
    for (const item of preview.items) {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.className = "preview-item-label";
      label.append(createFoodMark(item.veg_type));
      const copy = document.createElement("span");
      copy.textContent = `${item.quantity} × ${item.name}`;
      label.append(copy);
      const price = document.createElement("strong");
      price.textContent = money(item.line_total_paise);
      row.append(label, price);
      list.append(row);
    }
    card.append(list);
  }

  const totalRow = document.createElement("p");
  totalRow.className = "order-total";
  const totalLabel = document.createElement("span");
  totalLabel.textContent = "Total";
  const total = document.createElement("strong");
  total.textContent = money(preview.total_paise);
  totalRow.append(totalLabel, total);
  card.append(totalRow);

  const address = document.createElement("p");
  address.className = "address-line";
  address.textContent = `Deliver to: ${preview.address?.line1 ?? "Address unavailable"}${preview.address?.city ? `, ${preview.address.city}` : ""}`;
  card.append(address);

  if (preview.confirmation_id) {
    const meta = document.createElement("p");
    meta.className = "confirmation-meta";
    const expiry = preview.expires_at
      ? ` · expires ${new Date(preview.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
      : "";
    meta.textContent = `Confirmation ID: ${preview.confirmation_id}${expiry}`;
    card.append(meta);
  }

  if (preview.budget_warning) {
    const warning = document.createElement("p");
    warning.className = "warning-box";
    warning.textContent = preview.budget_warning;
    card.append(warning);
  }

  if (preview.browser_approval_required) {
    const approval = document.createElement("div");
    approval.className = "approval-state";
    const heading = document.createElement("strong");
    heading.textContent = mockMode
      ? "Browser approval required · local demo"
      : "First-party browser approval required";
    const message = document.createElement("span");
    message.textContent = mockMode
      ? "This simulated total exceeds ₹2,000. Local mock mode cannot approve or place a real order."
      : "Orders above ₹2,000 require signing in and approving the exact total in Twiggy’s browser approval page. Chat consent alone cannot approve it.";
    approval.append(heading, message);
    card.append(approval);

    const href = preview.browser_approval_url;
    if (!mockMode && typeof href === "string") {
      try {
        const approvalUrl = new URL(href, window.location.origin);
        if (
          approvalUrl.origin === window.location.origin
          && approvalUrl.pathname === "/checkout/approval"
        ) {
          const link = document.createElement("a");
          link.className = "approval-link";
          link.href = approvalUrl.href;
          link.textContent = "Review and approve in Twiggy";
          card.append(link);
        } else {
          appendMessage("error", "The browser approval link did not match Twiggy’s origin. No order was placed.");
        }
      } catch {
        appendMessage("error", "The browser approval link is invalid. No order was placed.");
      }
    }
    const hint = document.createElement("p");
    hint.className = "preview-note";
    hint.textContent = mockMode
      ? "Try asking “no” to dismiss, or add a lower-value dish to test the regular flow."
      : "After approving in the browser, return here and send “yes” in a new message. The server rechecks approval.";
    card.append(hint);
    activePreviewCard = card;
    return;
  }

  const actions = document.createElement("div");
  actions.className = "preview-actions";
  const confirm = document.createElement("button");
  confirm.className = "confirm-order";
  confirm.type = "button";
  confirm.textContent = `Yes, place this order · ${money(preview.total_paise)}`;
  confirm.dataset.busyLock = "";
  confirm.disabled = busy;
  confirm.addEventListener("click", () => {
    if (confirm.disabled || busy) {
      return;
    }
    void sendMessage("yes");
  });
  const decline = document.createElement("button");
  decline.type = "button";
  decline.className = "quiet-button";
  decline.textContent = "Make a change instead";
  decline.addEventListener("click", () => {
    if (!busy) {
      void sendMessage("no");
    }
  });
  actions.append(confirm, decline);
  card.append(actions);

  const hint = document.createElement("p");
  hint.className = "preview-note";
  hint.textContent = "Confirming sends “yes” in a separate chat turn. Editing the cart or declining cancels this preview.";
  card.append(hint);
  activePreviewCard = card;
}

function renderOrderResult(name, order) {
  const title = name === "cancel_order"
    ? "Cancellation status"
    : name === "track_order"
      ? "Order status"
      : "Order placed";
  const card = appendResultCard(title);
  const statusText = String(order.status ?? "UNKNOWN").replaceAll("_", " ");
  const pill = document.createElement("span");
  pill.className = `order-status-pill${order.status === "CANCELLED" ? " is-cancelled" : ""}`;
  pill.textContent = statusText;
  card.querySelector(".result-card-head").append(pill);

  if (order.id) {
    const id = document.createElement("p");
    id.className = "card-meta";
    id.textContent = `${mockMode ? "Demo order" : "Order"} ${order.id}`;
    card.append(id);
  }

  if (Array.isArray(order.items) && order.items.length > 0) {
    const list = document.createElement("ul");
    list.className = "preview-items";
    for (const item of order.items) {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = `${item.quantity} × ${item.name}`;
      row.append(label);
      if (item.line_total_paise !== undefined) {
        const price = document.createElement("strong");
        price.textContent = money(item.line_total_paise);
        row.append(price);
      }
      list.append(row);
    }
    card.append(list);
  }

  if (order.total_paise !== undefined) {
    const total = document.createElement("p");
    total.className = "order-total";
    const totalLabel = document.createElement("span");
    totalLabel.textContent = "Total";
    const totalAmount = document.createElement("strong");
    totalAmount.textContent = money(order.total_paise);
    total.append(totalLabel, totalAmount);
    card.append(total);
  }

  const currentIndex = ORDER_STEPS.findIndex(([step]) => step === order.status);
  if (order.status === "CANCELLED") {
    const cancelled = document.createElement("p");
    cancelled.className = "cancelled-banner";
    cancelled.textContent = mockMode
      ? "This simulated order was cancelled locally."
      : "This order has been cancelled.";
    card.append(cancelled);
  } else {
    const timeline = document.createElement("ol");
    timeline.className = "order-timeline";
    ORDER_STEPS.forEach(([step, label], index) => {
      const item = document.createElement("li");
      item.textContent = label;
      if (currentIndex >= 0 && index < currentIndex) {
        item.classList.add("is-complete");
      } else if (index === currentIndex) {
        item.classList.add("is-current");
        item.setAttribute("aria-current", "step");
      }
      timeline.append(item);
    });
    card.append(timeline);
  }

  if (mockMode && mockOrder?.id === order.id && currentIndex >= 0) {
    const actions = document.createElement("div");
    actions.className = "order-actions";
    if (currentIndex < ORDER_STEPS.length - 1) {
      const advance = document.createElement("button");
      advance.type = "button";
      advance.className = "quiet-button";
      advance.textContent = "Simulate next delivery update";
      advance.addEventListener("click", () => {
        mockOrder.status = ORDER_STEPS[currentIndex + 1][0];
        appendMessage(
          "assistant",
          `Local demo update: order ${mockOrder.id} is now ${mockOrder.status.replaceAll("_", " ").toLowerCase()}.`,
        );
        renderOrderResult("track_order", mockOrder);
      });
      actions.append(advance);
    }
    if (mockOrder.status === "PLACED") {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "stop-button";
      cancelBtn.textContent = "Cancel demo order";
      cancelBtn.addEventListener("click", () => {
        if (!busy) {
          void sendMessage("Cancel my order.");
        }
      });
      actions.append(cancelBtn);
    }
    if (actions.childElementCount > 0) {
      card.append(actions);
    }
  }
}

function renderToolResult(name, result) {
  if (!result || typeof result !== "object") {
    return;
  }
  if (mockMode && (name === "place_order" || name === "cancel_order")) {
    mockOrder = result;
    mockPendingPreview = null;
  }
  if (name === "search_restaurants") {
    renderRestaurantCards(result.items);
  } else if (name === "get_menu") {
    renderDishCards(result);
  } else if (name === "view_cart" || name === "add_to_cart") {
    renderCart(result);
    if (name === "add_to_cart") {
      supersedeActivePreview("Cart changed; preview again before ordering.");
    }
  } else if (name === "preview_order") {
    renderPreview(result);
    if (mockMode) {
      mockPendingPreview = {
        confirmationId: result.confirmation_id,
        turn: mockTurn,
        approvalRequired: Boolean(result.browser_approval_required),
      };
    }
  } else if (["place_order", "track_order", "cancel_order"].includes(name)) {
    if (name === "place_order") {
      markActivePreviewOrdered();
    }
    renderOrderResult(name, result);
    if (name === "place_order") {
      if (mockMode) {
        mockCart = emptyMockCart();
        renderCart(mockCart);
      } else {
        void loadCart();
      }
    } else if (name === "cancel_order" && !mockMode) {
      void loadCart();
    }
  }
}

function renderAllergenSavePrompt(data) {
  const allergens = Array.isArray(data?.allergens) ? data.allergens : [];
  if (allergens.length === 0) {
    return;
  }
  const card = appendResultCard("Save allergies to your profile?");
  card.classList.add("allergen-save-card");
  const copy = document.createElement("p");
  copy.className = "card-meta";
  copy.textContent = mockMode
    ? "Local demo mode: these exclusions apply only to this browser demo session and are not saved to a real account."
    : "You mentioned an allergy in chat. Saving it to your profile keeps it active across new chats, page reloads, and server restarts.";
  card.append(copy);

  const tags = document.createElement("div");
  tags.className = "card-tags";
  for (const allergen of allergens) {
    addTag(tags, allergen, "unsafe");
  }
  card.append(tags);

  if (mockMode) {
    return;
  }

  const status = document.createElement("p");
  status.className = "card-meta";
  status.setAttribute("role", "status");

  const actions = document.createElement("div");
  actions.className = "order-actions";
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.className = "btn-primary";
  saveButton.textContent = "Save to my profile";
  const dismissButton = document.createElement("button");
  dismissButton.type = "button";
  dismissButton.className = "quiet-button";
  dismissButton.textContent = "Just this chat";

  saveButton.addEventListener("click", async () => {
    saveButton.disabled = true;
    dismissButton.disabled = true;
    saveButton.textContent = "Saving…";
    status.textContent = "";
    try {
      const response = await fetch("/api/genie/profile/allergens", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ allergens }),
      });
      if (!response.ok) {
        throw new Error(await responseError(response));
      }
      const saved = await response.json();
      saveButton.textContent = "Saved to profile";
      status.textContent = `Saved (${(saved.allergens ?? allergens).join(", ")}). These will apply to future chats and after reloads.`;
      dismissButton.hidden = true;
    } catch (error) {
      saveButton.disabled = false;
      dismissButton.disabled = false;
      saveButton.textContent = "Save to my profile";
      status.textContent = error instanceof Error
        ? error.message
        : "Could not save allergens to your profile. Try again.";
    }
  });

  dismissButton.addEventListener("click", () => {
    card.remove();
  });

  actions.append(saveButton, dismissButton);
  card.append(actions, status);
}

function handleServerEvent(name, data, toolArguments, userText) {
  if (name === "conversation") {
    conversationId = data.conversation_id;
    return;
  }
  if (name === "allergen_detected") {
    renderAllergenSavePrompt(data);
    return;
  }
  if (name === "text") {
    appendAssistantText(data.delta ?? "");
    return;
  }
  if (name === "tool_call") {
    chatStatus.textContent = `Checking ${String(data.name).replaceAll("_", " ")}…`;
    addToolCallStep(data.id, data.name, data.arguments);
    toolArguments.set(data.id, data.arguments);
    return;
  }
  if (name === "tool_result") {
    const args = toolArguments.get(data.id);
    toolArguments.delete(data.id);
    finishToolCallStep(data.id, data.name, data.result, Boolean(data.is_error));
    if (!data.is_error) {
      renderToolResult(data.name, data.result);
    } else {
      const errorText = typeof data.result === "string"
        ? data.result
        : JSON.stringify(data.result);
      appendErrorCard({
        title: "Tool could not complete",
        body: errorText || "That tool refused or failed the request.",
      });
    }
    return;
  }
  if (name === "error") {
    clearTypingIndicator();
    const rateLimited = data.code === "model_rate_limited";
    const message = data.message
      ?? (rateLimited
        ? "Gemini is busy right now. Please try again shortly."
        : "Genie could not complete this request. Try again.");
    appendErrorCard({
      title: rateLimited ? "Model busy — try again shortly" : "Something went wrong",
      body: message,
      note: rateLimited
        ? "No automatic retry was made so duplicate order actions cannot occur."
        : "Check your connection or try sending your message again.",
      retryText: userText,
      isModelBusy: rateLimited,
    });
    chatStatus.textContent = rateLimited
      ? "Model busy. No automatic retry was made."
      : "";
    return;
  }
  if (name === "done") {
    clearTypingIndicator();
    chatStatus.textContent = "";
    if (currentTraceGroup) {
      updateTraceGroupSummary(currentTraceGroup);
    }
  }
}

async function readEventStream(response, userText) {
  if (!response.body) {
    throw new Error("Genie returned an empty response. Please try again.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const toolArguments = new Map();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const lines = frame.split(/\r?\n/);
        const eventName = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (eventName && data) {
          handleServerEvent(eventName, JSON.parse(data), toolArguments, userText);
        }
        boundary = buffer.indexOf("\n\n");
      }
      if (done) {
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function sseFrame(name, data) {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function mockCartSnapshot() {
  return {
    cart: mockCart.items.length
      ? {
          id: "demo-cart",
          restaurant_id: mockCart.restaurant_id ?? MOCK_RESTAURANTS[0].id,
          restaurant_name: mockCart.restaurant_name ?? MOCK_RESTAURANTS[0].name,
          version: mockCart.version ?? 1,
        }
      : null,
    items: mockCart.items.map((item) => ({ ...item })),
    subtotal_paise: mockCart.subtotal_paise,
    budget_warning: mockCart.budget_warning,
  };
}

function mockPreview(approvalRequired = false) {
  const total = approvalRequired ? 225000 : mockCart.subtotal_paise;
  const items = approvalRequired && mockCart.items.length === 0
    ? [{
        name: "Family Dosa & Curry Feast (demo)",
        veg_type: "veg",
        quantity: 3,
        line_total_paise: 225000,
      }]
    : mockCart.items.map((item) => ({
        name: item.name,
        veg_type: item.veg_type,
        quantity: item.quantity,
        line_total_paise: item.line_total_paise,
      }));
  return {
    confirmation_id: `demo-confirmation-${++mockOrderSequence}`,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    restaurant: {
      id: mockCart.restaurant_id ?? MOCK_RESTAURANTS[0].id,
      name: mockCart.restaurant_name ?? MOCK_RESTAURANTS[0].name,
    },
    items,
    subtotal_paise: total,
    total_paise: total,
    address: { line1: "12 Sample Road, Indiranagar", city: "Bengaluru" },
    budget_warning: total > MOCK_BUDGET_PAISE
      ? `This total is above your ${money(MOCK_BUDGET_PAISE)} default budget.`
      : null,
    browser_approval_required: approvalRequired,
    browser_approval_url: null,
  };
}

function mockToolEvents(name, args, result, events, isError = false) {
  const id = `demo-tool-${events.length + 1}`;
  events.push(["tool_call", { id, name, arguments: args }]);
  events.push(["tool_result", { id, name, result, is_error: isError }]);
}

function findMockDishFromText(normalized) {
  return MOCK_DISHES.find((dish) => normalized.includes(dish.name.toLowerCase()))
    ?? MOCK_DISHES[0];
}

function validateMockDishForAllergens(dish) {
  if (!Array.isArray(dish.allergens) || dish.allergens.length === 0) {
    return {
      code: "unknown_allergens",
      message: "This dish has no allergen information and cannot be added safely.",
    };
  }
  const conflict = mockProfileAllergens.filter((allergen) => dish.allergens.includes(allergen));
  if (conflict.length > 0) {
    return {
      code: "allergen_conflict",
      message: `This dish contains ${conflict.join(", ")}, which conflicts with your excluded allergens (${mockProfileAllergens.join(", ")}).`,
    };
  }
  return null;
}

function validateMockCartForAllergens() {
  for (const item of mockCart.items) {
    const dish = MOCK_DISHES.find((candidate) => candidate.id === item.dish_id) ?? item;
    const issue = validateMockDishForAllergens(dish);
    if (issue) {
      return { item, issue };
    }
  }
  return null;
}

function filterMockDishes(dishes) {
  if (mockProfileAllergens.length === 0) {
    return { visible: dishes, hiddenConflict: 0, hiddenUnverified: 0 };
  }
  const visible = [];
  let hiddenConflict = 0;
  let hiddenUnverified = 0;
  for (const dish of dishes) {
    if (!Array.isArray(dish.allergens) || dish.allergens.length === 0) {
      hiddenUnverified += 1;
      continue;
    }
    if (mockProfileAllergens.some((allergen) => dish.allergens.includes(allergen))) {
      hiddenConflict += 1;
      continue;
    }
    visible.push(dish);
  }
  return { visible, hiddenConflict, hiddenUnverified };
}

function formatAllergenAck(newlyAdded, hiddenConflict, hiddenUnverified) {
  const parts = [];
  if (newlyAdded.length > 0) {
    parts.push(`Noted — I’ll exclude ${mockProfileAllergens.join(", ")} from your demo results, cart and checkout.`);
  }
  const hiddenParts = [];
  if (hiddenConflict > 0) {
    hiddenParts.push(`${hiddenConflict} matching ${hiddenConflict === 1 ? "dish" : "dishes"}`);
  }
  if (hiddenUnverified > 0) {
    hiddenParts.push(`${hiddenUnverified} ${hiddenUnverified === 1 ? "dish" : "dishes"} with unverified allergen data`);
  }
  if (hiddenParts.length > 0) {
    parts.push(`Hid ${hiddenParts.join(" and ")}.`);
  }
  return parts.join(" ");
}

function mockEventsForMessage(text) {
  const normalized = text.trim().toLowerCase();
  const events = [["conversation", { conversation_id: "local-demo" }]];
  const say = (delta) => events.push(["text", { delta }]);

  const detectedAllergens = detectAllergensInMessage(text);
  const newlyAddedAllergens = detectedAllergens.filter(
    (allergen) => !mockProfileAllergens.includes(allergen),
  );
  if (newlyAddedAllergens.length > 0) {
    mockProfileAllergens = canonicalizeAllergens([
      ...mockProfileAllergens,
      ...newlyAddedAllergens,
    ]);
    // Mirror backend safety: changing allergen profile invalidates any pending preview.
    mockPendingPreview = null;
    events.push(["allergen_detected", {
      allergens: [...mockProfileAllergens],
      newly_detected: [...newlyAddedAllergens],
    }]);
  }

  if (/simulate.*(busy|429)|model busy/.test(normalized)) {
    events.push(["error", {
      code: "model_rate_limited",
      message: "Gemini is busy right now. Please try again shortly.",
    }]);
    events.push(["done", {}]);
    return events;
  }

  if (/simulate.*tool error|tool error/.test(normalized)) {
    mockToolEvents(
      "add_to_cart",
      { dish_id: "demo-dish-restricted" },
      "diet_restriction: This sample dish does not match your saved dietary profile.",
      events,
      true,
    );
    say("I couldn’t add that sample dish because it violates the saved dietary profile.");
    events.push(["done", {}]);
    return events;
  }

  if (/empty search|no results|nothing matches/.test(normalized)) {
    const args = { cuisine: "Arctic Fusion", open_now: true };
    if (mockProfileAllergens.length > 0) {
      args.exclude_allergens = [...mockProfileAllergens];
    }
    mockToolEvents("search_restaurants", args, { items: [], total: 0 }, events);
    say("No open sample restaurants matched that filter. Try relaxing your cuisine or budget.");
    events.push(["done", {}]);
    return events;
  }

  if (/approval example|approval preview|high.value/.test(normalized)) {
    const preview = mockPreview(true);
    mockToolEvents("preview_order", {}, preview, events);
    say("Here is a simulated preview over ₹2,000. Real browser approval is unavailable in local mock mode.");
    events.push(["done", {}]);
    return events;
  }

  if (/^(yes|yeah|yep|confirm|place it|place the order)[.! ]*$/.test(normalized)) {
    if (!mockPendingPreview || mockPendingPreview.turn >= mockTurn) {
      mockToolEvents("place_order", {}, "user_confirmation_required: Show a preview and wait for yes in a later turn.", events, true);
      say("I need to show you an order preview first and wait for your “yes” in a later turn.");
    } else if (mockPendingPreview.approvalRequired) {
      say("This demo preview needs browser approval, which local mock mode cannot grant. No order was placed.");
    } else {
      const cartIssue = validateMockCartForAllergens();
      if (cartIssue) {
        const confirmationId = mockPendingPreview.confirmationId;
        mockPendingPreview = null;
        mockToolEvents(
          "place_order",
          { confirmation_id: confirmationId },
          `${cartIssue.issue.code}: ${cartIssue.item.name} — ${cartIssue.issue.message}`,
          events,
          true,
        );
        say(`Blocked checkout: ${cartIssue.item.name} cannot be ordered (${cartIssue.issue.message})`);
        events.push(["done", {}]);
        return events;
      }
      const order = {
        id: `demo-order-${++mockOrderSequence}`,
        status: "PLACED",
        total_paise: mockCart.subtotal_paise,
        items: mockCart.items.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          line_total_paise: item.line_total_paise,
        })),
      };
      mockToolEvents("place_order", {
        confirmation_id: mockPendingPreview.confirmationId,
        idempotency_key: `demo-key-${mockOrderSequence}`,
      }, order, events);
      say("Demo order placed locally. This was simulated and not sent to any restaurant.");
    }
    events.push(["done", {}]);
    return events;
  }

  if (/^(no|nope|cancel preview|don't order|make a change)[.! ]*$/.test(normalized) && mockPendingPreview) {
    mockPendingPreview = null;
    supersedeActivePreview("Declined by you. Items remain in your cart.");
    say("No problem. I left the items in your cart and cleared the pending preview.");
    events.push(["done", {}]);
    return events;
  }

  if (/track|status|where is/.test(normalized) && mockOrder) {
    mockToolEvents("track_order", { order_id: mockOrder.id }, mockOrder, events);
    say(`Your demo order is ${mockOrder.status.replaceAll("_", " ").toLowerCase()}.`);
    events.push(["done", {}]);
    return events;
  }

  if (/cancel/.test(normalized) && mockOrder) {
    if (mockOrder.status !== "PLACED") {
      mockToolEvents("cancel_order", { order_id: mockOrder.id }, "Only orders with status PLACED can be cancelled.", events, true);
      say("This simulated order can no longer be cancelled.");
    } else {
      mockOrder = { ...mockOrder, status: "CANCELLED" };
      mockToolEvents("cancel_order", { order_id: mockOrder.id }, mockOrder, events);
      say("The demo order has been cancelled locally.");
    }
    events.push(["done", {}]);
    return events;
  }

  if (/preview|review.*order|checkout|place an order/.test(normalized)) {
    if (mockCart.items.length === 0) {
      mockToolEvents("view_cart", {}, mockCartSnapshot(), events);
      say("Your demo cart is empty. Add a dish before reviewing an order.");
    } else {
      const cartIssue = validateMockCartForAllergens();
      if (cartIssue) {
        mockPendingPreview = null;
        mockToolEvents(
          "preview_order",
          mockProfileAllergens.length > 0 ? { exclude_allergens: [...mockProfileAllergens] } : {},
          `${cartIssue.issue.code}: ${cartIssue.item.name} — ${cartIssue.issue.message}`,
          events,
          true,
        );
        say(`Cannot preview order: ${cartIssue.item.name} was blocked (${cartIssue.issue.message})`);
      } else {
        const preview = mockPreview(mockCart.subtotal_paise > 200_000);
        mockToolEvents("preview_order", {}, preview, events);
        say("Please review the items, total and sample delivery address. Reply “yes” in a later message to place this demo order.");
      }
    }
    events.push(["done", {}]);
    return events;
  }

  if (/add|cart|make it two|another one/.test(normalized)) {
    const dish = findMockDishFromText(normalized);
    const restaurant = MOCK_RESTAURANTS.find((r) => r.id === dish.restaurant_id) ?? MOCK_RESTAURANTS[0];
    const quantityMatch = normalized.match(/\b(\d+)\b/);
    const delta = Math.min(5, Math.max(1, Number(quantityMatch?.[1] ?? 1)));
    const allergenIssue = validateMockDishForAllergens(dish);
    if (allergenIssue) {
      const args = { dish_id: dish.id, quantity: delta };
      if (mockProfileAllergens.length > 0) {
        args.exclude_allergens = [...mockProfileAllergens];
      }
      mockToolEvents(
        "add_to_cart",
        args,
        `${allergenIssue.code}: ${allergenIssue.message}`,
        events,
        true,
      );
      say(`Couldn’t add ${dish.name}: ${allergenIssue.message}`);
      events.push(["done", {}]);
      return events;
    }
    const existing = mockCart.items.find((item) => item.dish_id === dish.id);
    if (mockCart.items.length > 0 && mockCart.restaurant_id && mockCart.restaurant_id !== restaurant.id) {
      mockToolEvents(
        "add_to_cart",
        { dish_id: dish.id, quantity: delta },
        "mixed_restaurants: Your cart can contain dishes from only one restaurant at a time.",
        events,
        true,
      );
      say(`Your demo cart already has items from ${mockCart.restaurant_name}. Keep adding from there or start a new order.`);
      events.push(["done", {}]);
      return events;
    }
    if (existing) {
      existing.quantity = Math.min(10, existing.quantity + delta);
      existing.line_total_paise = existing.unit_price_paise * existing.quantity;
    } else {
      mockCart.items.push({
        dish_id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type,
        quantity: delta,
        unit_price_paise: dish.price_paise,
        line_total_paise: dish.price_paise * delta,
        allergens: dish.allergens,
      });
    }
    mockCart.restaurant_id = restaurant.id;
    mockCart.restaurant_name = restaurant.name;
    mockCart.version = (mockCart.version ?? 0) + 1;
    mockCart.subtotal_paise = mockCart.items.reduce((sum, item) => sum + item.line_total_paise, 0);
    mockCart.budget_warning = mockCart.subtotal_paise > MOCK_BUDGET_PAISE
      ? `This cart is above your ${money(MOCK_BUDGET_PAISE)} default budget.`
      : null;
    mockPendingPreview = null;
    mockToolEvents("add_to_cart", { dish_id: dish.id, quantity: delta }, mockCartSnapshot(), events);
    say(`Added ${delta} × ${dish.name} from ${restaurant.name} to your demo cart.`);
    events.push(["done", {}]);
    return events;
  }

  if (/menu/.test(normalized)) {
    const matched = MOCK_RESTAURANTS.find((r) => normalized.includes(r.name.toLowerCase()))
      ?? MOCK_RESTAURANTS[0];
    const allDishes = MOCK_DISHES.filter((d) => d.restaurant_id === matched.id);
    const { visible, hiddenConflict, hiddenUnverified } = filterMockDishes(allDishes);
    const menuArgs = { restaurant_id: matched.id };
    if (mockProfileAllergens.length > 0) {
      menuArgs.exclude_allergens = [...mockProfileAllergens];
    }
    mockToolEvents("get_menu", menuArgs, {
      restaurant: matched,
      items: visible,
      total: visible.length,
      excluded_allergens: [...mockProfileAllergens],
      hidden_count: hiddenConflict + hiddenUnverified,
    }, events);
    const ack = formatAllergenAck(newlyAddedAllergens, hiddenConflict, hiddenUnverified);
    say(ack
      ? `${ack} Here is the filtered sample menu for ${matched.name}.`
      : `Here is the sample menu for ${matched.name}. Diet marks, spice level and allergens are shown on each dish. Dishes with missing allergen data are marked “unverified”.`);
    events.push(["done", {}]);
    return events;
  }

  const searchArgs = {
    city: "Bengaluru",
    max_price_paise: 30000,
    open_now: true,
  };
  const menuArgs = {
    restaurant_id: MOCK_RESTAURANTS[0].id,
  };
  if (mockProfileAllergens.length > 0) {
    searchArgs.exclude_allergens = [...mockProfileAllergens];
    menuArgs.exclude_allergens = [...mockProfileAllergens];
  }
  const allDishes = MOCK_DISHES.filter((d) => d.restaurant_id === MOCK_RESTAURANTS[0].id);
  const { visible, hiddenConflict, hiddenUnverified } = filterMockDishes(allDishes);
  mockToolEvents("search_restaurants", searchArgs, {
    items: MOCK_RESTAURANTS,
    total: MOCK_RESTAURANTS.length,
    excluded_allergens: [...mockProfileAllergens],
  }, events);
  mockToolEvents("get_menu", menuArgs, {
    restaurant: MOCK_RESTAURANTS[0],
    items: visible,
    total: visible.length,
    excluded_allergens: [...mockProfileAllergens],
    hidden_count: hiddenConflict + hiddenUnverified,
  }, events);
  const ack = formatAllergenAck(newlyAddedAllergens, hiddenConflict, hiddenUnverified);
  say(ack
    ? `${ack} Here are sample Bengaluru kitchens and the filtered menu from Green Chilli Kitchen.`
    : "Here are sample Bengaluru kitchens (two open, one closed so you can check both states) plus dishes from Green Chilli Kitchen. Dishes with missing allergen data are labelled “unverified”.");
  events.push(["done", {}]);
  return events;
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    }, { once: true });
  });
}

function mockSseResponse(text, signal) {
  mockTurn += 1;
  const events = mockEventsForMessage(text);
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      try {
        for (const [name, data] of events) {
          await delay(95, signal);
          controller.enqueue(encoder.encode(sseFrame(name, data)));
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

async function sendMessage(text) {
  if (busy) {
    return;
  }
  appendMessage("user", text);
  assistantMessage = null;
  currentTraceGroup = null;
  activeToolSteps.clear();
  showTypingIndicator();
  chatStatus.textContent = mockMode
    ? "Streaming local sample SSE…"
    : "Genie is checking what’s available…";
  setBusy(true);
  activeController = new AbortController();
  try {
    const response = mockMode
      ? mockSseResponse(text, activeController.signal)
      : await fetch("/api/genie/chat", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
            "x-csrf-token": csrfToken,
          },
          body: JSON.stringify({
            conversation_id: conversationId,
            message: text,
          }),
          signal: activeController.signal,
        });
    if (!response.ok) {
      throw new Error(await responseError(response));
    }
    await readEventStream(response, text);
  } catch (error) {
    clearTypingIndicator();
    if (error?.name === "AbortError") {
      chatStatus.textContent = "Response stopped. Any completed order action is not undone.";
    } else {
      appendErrorCard({
        title: "Connection interrupted",
        body: error instanceof Error ? error.message : "Genie could not connect. Try again.",
        note: "If an order tool already ran, check order status before retrying.",
        retryText: text,
      });
      chatStatus.textContent = "";
    }
  } finally {
    setBusy(false);
  }
}

async function startBrowserSession(email, password) {
  const response = await fetch("/api/browser/session", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    throw new Error(await responseError(response));
  }
  const session = await response.json();
  csrfToken = session.csrf_token;
  showLoggedIn();
}

async function loadBrowserSession() {
  try {
    const response = await fetch("/api/browser/session", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (response.ok) {
      const session = await response.json();
      csrfToken = session.csrf_token;
      showLoggedIn();
      return;
    }
    if (response.status !== 401) {
      throw new Error(await responseError(response));
    }
  } catch (error) {
    setAuthError(
      "login",
      error instanceof Error
        ? error.message
        : "Could not connect to Twiggy. You can still use the local demo if enabled.",
    );
  }
  sessionLoading.hidden = true;
  loginPanel.hidden = false;
  localMockEntry.hidden = !localMockAvailable;
}

async function initialize() {
  try {
    const response = await fetch("/api/genie/ui-config", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(await responseError(response));
    }
    const config = await response.json();
    localMockAvailable = config.local_mock_enabled === true;
    localMockEntry.hidden = !localMockAvailable;
  } catch {
    localMockAvailable = false;
    localMockEntry.hidden = true;
  }
  await loadBrowserSession();
}

document.querySelector("#show-login").addEventListener("click", () => showAuthMode("login"));
document.querySelector("#show-signup").addEventListener("click", () => showAuthMode("signup"));

for (const toggle of document.querySelectorAll(".toggle-password")) {
  toggle.addEventListener("click", () => {
    const input = document.getElementById(toggle.dataset.target);
    if (!input) {
      return;
    }
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    toggle.textContent = showing ? "Show" : "Hide";
    toggle.setAttribute("aria-pressed", String(!showing));
    toggle.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  });
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setAuthError("login", "");
  const formData = new FormData(loginForm);
  const button = document.querySelector("#login-submit");
  button.disabled = true;
  button.textContent = "Signing in…";
  try {
    await startBrowserSession(formData.get("email"), formData.get("password"));
    loginForm.reset();
  } catch (error) {
    setAuthError("login", error instanceof Error ? error.message : "Sign in failed. Try again.");
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
});

signupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setAuthError("signup", "");
  const button = document.querySelector("#signup-submit");
  const formData = new FormData(signupForm);
  const city = String(formData.get("city") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const defaultBudgetRupees = Number(formData.get("default_budget"));
  button.disabled = true;
  button.textContent = "Creating account…";
  try {
    const response = await fetch("/api/auth/signup", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: formData.get("email"),
        password,
        profile: {
          diet: formData.get("diet"),
          allergens: formData.getAll("allergens"),
          city,
          default_budget: defaultBudgetRupees,
          address: {
            line1: String(formData.get("address") ?? "").trim(),
            city,
          },
        },
      }),
    });
    if (!response.ok) {
      throw new Error(await responseError(response));
    }
    await response.json();
    userBudgetPaise = Number.isFinite(defaultBudgetRupees) && defaultBudgetRupees > 0
      ? Math.round(defaultBudgetRupees * 100)
      : null;
    await startBrowserSession(formData.get("email"), password);
    signupForm.reset();
  } catch (error) {
    setAuthError("signup", error instanceof Error ? error.message : "Account creation failed. Try again.");
  } finally {
    button.disabled = false;
    button.textContent = "Create account";
  }
});

document.querySelector("#start-local-mock").addEventListener("click", showLocalMock);

messageInput.addEventListener("input", updateCharCount);
messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = messageInput.value.trim();
  if (!text) {
    return;
  }
  messageInput.value = "";
  updateCharCount();
  void sendMessage(text);
});

stopButton.addEventListener("click", () => {
  activeController?.abort();
});

document.querySelector("#new-chat").addEventListener("click", () => {
  if (busy) {
    return;
  }
  conversationId = mockMode ? "local-demo" : null;
  mockPendingPreview = null;
  appendWelcome();
  chatStatus.textContent = "";
  messageInput.focus();
});

document.querySelector("#sign-out").addEventListener("click", async () => {
  if (mockMode) {
    showSignedOut();
    return;
  }
  try {
    const response = await fetch("/api/browser/session/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "x-csrf-token": csrfToken },
    });
    if (!response.ok) {
      throw new Error(await responseError(response));
    }
    showSignedOut();
  } catch (error) {
    chatStatus.textContent = error instanceof Error
      ? error.message
      : "Could not sign out. Please try again.";
  }
});

retryCartButton.addEventListener("click", () => void loadCart());

cartPreviewButton.addEventListener("click", () => {
  if (cartPreviewButton.disabled) {
    return;
  }
  setMobileCartOpen(false, { restoreFocus: false });
  void sendMessage("Review my order.");
});

document.querySelector("#mock-nut-allergy").addEventListener("click", () => {
  void sendMessage("I have a nut allergy, show me what's safe.");
});
document.querySelector("#mock-approval").addEventListener("click", () => {
  void sendMessage("Show the approval example.");
});
document.querySelector("#mock-busy").addEventListener("click", () => {
  void sendMessage("Simulate model busy.");
});
document.querySelector("#mock-error").addEventListener("click", () => {
  void sendMessage("Simulate tool error.");
});
document.querySelector("#mock-empty").addEventListener("click", () => {
  void sendMessage("Show empty search.");
});

function setMobileCartOpen(open, { restoreFocus = true } = {}) {
  cartPanel.classList.toggle("cart-open", open);
  cartScrim.hidden = !open;
  mobileCartButton.setAttribute("aria-expanded", String(open));
  if (open) {
    document.querySelector("#close-mobile-cart").focus();
  } else if (restoreFocus && !mobileCartButton.hidden) {
    mobileCartButton.focus();
  }
}

mobileCartButton.addEventListener("click", () => setMobileCartOpen(true));
document.querySelector("#close-mobile-cart").addEventListener("click", () => setMobileCartOpen(false));
cartScrim.addEventListener("click", () => setMobileCartOpen(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && cartPanel.classList.contains("cart-open")) {
    setMobileCartOpen(false);
  }
});
window.addEventListener("resize", () => {
  if (window.matchMedia("(min-width: 761px)").matches) {
    cartPanel.classList.remove("cart-open");
    cartScrim.hidden = true;
    mobileCartButton.setAttribute("aria-expanded", "false");
    mobileCartButton.hidden = true;
  } else {
    updateMobileCartVisibility();
  }
});

updateCharCount();
void initialize();
