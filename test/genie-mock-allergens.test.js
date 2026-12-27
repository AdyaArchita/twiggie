import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

function createFakeElement(tagName = "div") {
  const classes = new Set();
  const attributes = new Map();
  const listeners = new Map();
  return {
    tagName: tagName.toUpperCase(),
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    open: false,
    children: [],
    scrollTop: 0,
    scrollHeight: 0,
    dataset: {},
    get className() {
      return [...classes].join(" ");
    },
    set className(value) {
      classes.clear();
      String(value ?? "").split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
    },
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return Boolean(force);
      },
      contains: (name) => classes.has(name),
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    removeAttribute(name) {
      attributes.delete(name);
      if (name.startsWith("data-")) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[camel];
      }
    },
    getAttribute(name) {
      if (attributes.has(name)) {
        return attributes.get(name);
      }
      if (name.startsWith("data-")) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (Object.hasOwn(this.dataset, camel)) {
          return String(this.dataset[camel]);
        }
      }
      return null;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    remove() {},
    focus() {},
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? createFakeElement();
    },
    querySelectorAll(selector) {
      const results = [];
      const matches = (el) => {
        if (selector === "[data-busy-lock]") {
          return el.getAttribute("data-busy-lock") !== null;
        }
        if (selector.startsWith(".")) {
          return el.classList.contains(selector.slice(1));
        }
        return false;
      };
      const walk = (el) => {
        for (const child of el.children ?? []) {
          if (matches(child)) {
            results.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    addEventListener(event, handler) {
      if (!listeners.has(event)) {
        listeners.set(event, []);
      }
      listeners.get(event).push(handler);
    },
    get childElementCount() {
      return this.children.length;
    },
  };
}

function collectText(node) {
  if (!node) {
    return "";
  }
  const own = typeof node.textContent === "string" ? node.textContent : "";
  const children = Array.isArray(node.children)
    ? node.children.map((child) => collectText(child)).join(" ")
    : "";
  return `${own} ${children}`.trim();
}

async function loadGenieMockHarness() {
  const source = await readFile(new URL("../public/genie.js", import.meta.url), "utf8");
  const elements = new Map();
  const getEl = (key) => {
    if (!elements.has(key)) {
      elements.set(key, createFakeElement());
    }
    return elements.get(key);
  };
  const document = {
    querySelector: (selector) => getEl(selector),
    querySelectorAll: () => [],
    getElementById: (id) => getEl(`#${id}`),
    createElement: (tag) => createFakeElement(tag),
    addEventListener() {},
  };
  const window = {
    location: { origin: "http://localhost:3000" },
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
  };
  const context = vm.createContext({
    document,
    window,
    URL,
    Intl,
    Map,
    Set,
    Date,
    Math,
    Number,
    String,
    Array,
    JSON,
    Object,
    RegExp,
    TextEncoder,
    TextDecoder,
    ReadableStream,
    Response,
    DOMException,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async () => new Response(JSON.stringify({ local_mock_enabled: false }), { status: 200 }),
    console,
  });
  // Disable auto-initialize fetch noise by running source in context and exposing mock helpers.
  const instrumented = `${source.replace("void initialize();", "")}
    globalThis.__mock = {
      reset() {
        localMockAvailable = true;
        mockMode = true;
        mockTurn = 0;
        mockCart = emptyMockCart();
        mockPendingPreview = null;
        mockOrder = null;
        mockOrderSequence = 0;
        mockProfileAllergens = [];
      },
      send(text) {
        mockTurn += 1;
        const events = mockEventsForMessage(text);
        for (const [name, data] of events) {
          if (name === "tool_result" && !data.is_error && data.name === "preview_order") {
            mockPendingPreview = {
              confirmationId: data.result.confirmation_id,
              turn: mockTurn,
              approvalRequired: Boolean(data.result.browser_approval_required),
            };
          }
        }
        return events;
      },
      renderDishCards(result) {
        messages.replaceChildren();
        renderDishCards(result);
        return messages.children;
      },
      renderRestaurantCards(items) {
        renderRestaurantCards(items);
        return messages.children;
      },
      renderPreview(preview) {
        renderPreview(preview);
        return messages.children;
      },
      supersedeActivePreview,
      markActivePreviewOrdered,
      setBusy,
      getMessages: () => messages,
      getAllergens: () => [...mockProfileAllergens],
      getPendingPreview: () => mockPendingPreview,
      getDishes: () => MOCK_DISHES.map((d) => ({ ...d, allergens: [...d.allergens] })),
    };`;
  vm.runInContext(instrumented, context);
  context.__mock.reset();
  return context.__mock;
}

function findEvent(events, name, toolName) {
  return events.find(
    ([ev, data]) => ev === name && (toolName === undefined || data.name === toolName),
  )?.[1];
}

test("mock includes a cashew dish and an unverified dish with no allergen data", async () => {
  const mock = await loadGenieMockHarness();
  const dishes = mock.getDishes();
  const cashew = dishes.find((d) => /cashew/i.test(d.name));
  const unverified = dishes.find((d) => d.allergens.length === 0);

  assert.ok(cashew, "Expected a mock dish containing cashew");
  assert.ok(cashew.allergens.includes("tree_nut"), "Cashew dish must carry canonical tree_nut allergen");

  assert.ok(unverified, "Expected a mock dish with missing allergen data");
  const rendered = mock.renderDishCards({
    restaurant: { name: "Green Chilli Kitchen" },
    items: [unverified],
  });
  const text = collectText(rendered[0]);
  assert.match(text, /unverified/i);
  assert.doesNotMatch(text, /\bsafe\b/i);
});

test("nut allergy canonicalizes, acknowledges, shows Tool activity exclusion, and hides cashew + unverified dishes", async () => {
  const mock = await loadGenieMockHarness();
  const events = mock.send("I have a nut allergy, show me what's safe.");

  assert.deepEqual(Array.from(mock.getAllergens()), ["peanut", "tree_nut"]);

  const searchCall = findEvent(events, "tool_call", "search_restaurants");
  assert.deepEqual(Array.from(searchCall.arguments.exclude_allergens), ["peanut", "tree_nut"]);

  const menuCall = findEvent(events, "tool_call", "get_menu");
  assert.deepEqual(Array.from(menuCall.arguments.exclude_allergens), ["peanut", "tree_nut"]);

  const menuResult = findEvent(events, "tool_result", "get_menu");
  assert.equal(menuResult.is_error, false);
  assert.deepEqual(Array.from(menuResult.result.excluded_allergens), ["peanut", "tree_nut"]);
  assert.ok(menuResult.result.hidden_count >= 2);
  assert.ok(
    !menuResult.result.items.some((d) => /cashew/i.test(d.name)),
    "Cashew dish must be hidden when nut allergy is active",
  );
  assert.ok(
    !menuResult.result.items.some((d) => d.allergens.length === 0),
    "Dish with missing allergen data must be hidden when an allergy is active",
  );

  const replyText = events
    .filter(([ev]) => ev === "text")
    .map(([, data]) => data.delta)
    .join(" ");
  assert.match(replyText, /peanut/i);
  assert.match(replyText, /tree_nut/i);
  assert.match(replyText, /unverified/i);
});

test("mock add_to_cart rejects missing-allergen dish even without declared allergies", async () => {
  const mock = await loadGenieMockHarness();
  const events = mock.send("Add Chef Special Masala Thali to my cart.");
  const result = findEvent(events, "tool_result", "add_to_cart");

  assert.equal(result.is_error, true);
  assert.match(String(result.result), /unknown_allergens/);
});

test("mock add_to_cart rejects cashew dish when nut allergy is declared", async () => {
  const mock = await loadGenieMockHarness();
  mock.send("I have a nut allergy.");
  const events = mock.send("Add Cashew Kurma Parotta to my cart.");
  const result = findEvent(events, "tool_result", "add_to_cart");

  assert.equal(result.is_error, true);
  assert.match(String(result.result), /allergen_conflict/);
  assert.match(String(result.result), /tree_nut/);
});

test("mock preview_order and checkout enforce allergy declared after adding cashew dish", async () => {
  const mock = await loadGenieMockHarness();
  const added = mock.send("Add Cashew Kurma Parotta to my cart.");
  assert.equal(findEvent(added, "tool_result", "add_to_cart").is_error, false);

  const previewed = mock.send("Review my order.");
  assert.equal(findEvent(previewed, "tool_result", "preview_order").is_error, false);
  assert.ok(mock.getPendingPreview(), "Pending preview should exist before allergy update");

  // User now declares a nut allergy after adding and previewing the cashew dish.
  mock.send("Actually I have a nut allergy.");
  assert.equal(mock.getPendingPreview(), null, "Allergy change must invalidate pending preview");

  const blockedYes = mock.send("yes");
  assert.equal(findEvent(blockedYes, "tool_result", "place_order").is_error, true);

  const blockedPreview = mock.send("Review my order.");
  const previewResult = findEvent(blockedPreview, "tool_result", "preview_order");
  assert.equal(previewResult.is_error, true);
  assert.match(String(previewResult.result), /allergen_conflict/);
  assert.match(String(previewResult.result), /Cashew Kurma Parotta/);
});

test("setBusy re-enables open View menu, Add to cart, and active confirm buttons while keeping closed and old previews disabled", async () => {
  const mock = await loadGenieMockHarness();
  const findButtons = (node, list = []) => {
    if (node.tagName === "BUTTON") {
      list.push(node);
    }
    for (const child of node.children ?? []) {
      findButtons(child, list);
    }
    return list;
  };

  mock.setBusy(true);
  mock.renderDishCards({
    restaurant: { name: "Open Kitchen" },
    items: [{ id: "d1", name: "Plain Dosa", veg_type: "veg", allergens: ["dairy"], price_paise: 15000 }],
  });
  mock.renderRestaurantCards([
    { id: "r-open", name: "Open Kitchen", is_open_now: true },
    { id: "r-closed", name: "Closed Kitchen", is_open_now: false },
  ]);
  mock.renderPreview({
    confirmation_id: "conf-1",
    total_paise: 15000,
    items: [{ name: "Plain Dosa", veg_type: "veg", quantity: 1, line_total_paise: 15000 }],
    address: { line1: "12 Sample Road", city: "Bengaluru" },
    browser_approval_required: false,
  });
  // Second preview supersedes the first.
  mock.renderPreview({
    confirmation_id: "conf-2",
    total_paise: 30000,
    items: [{ name: "Plain Dosa", veg_type: "veg", quantity: 2, line_total_paise: 30000 }],
    address: { line1: "12 Sample Road", city: "Bengaluru" },
    browser_approval_required: false,
  });

  // While busy, all buttons are disabled.
  let buttons = findButtons(mock.getMessages());
  const openBtn = buttons.find((b) => b.textContent === "View menu");
  const closedBtn = buttons.find((b) => b.textContent === "Currently closed");
  const addBtn = buttons.find((b) => b.textContent === "Add to cart");
  const confirmBtns = buttons.filter((b) => b.classList.contains("confirm-order"));
  assert.equal(confirmBtns.length, 2);
  const [oldConfirm, activeConfirm] = confirmBtns;

  assert.equal(openBtn.disabled, true);
  assert.equal(closedBtn.disabled, true);
  assert.equal(addBtn.disabled, true);
  assert.equal(oldConfirm.disabled, true);
  assert.equal(activeConfirm.disabled, true);
  assert.equal(oldConfirm.getAttribute("data-busy-lock"), null);
  assert.equal(activeConfirm.getAttribute("data-busy-lock"), "");

  // When reply finishes, only data-busy-lock buttons re-enable.
  mock.setBusy(false);
  assert.equal(openBtn.disabled, false);
  assert.equal(addBtn.disabled, false);
  assert.equal(activeConfirm.disabled, false);
  assert.equal(closedBtn.disabled, true);
  assert.equal(oldConfirm.disabled, true);

  // After order is placed, the active confirm button is permanently disabled even across future setBusy cycles.
  mock.markActivePreviewOrdered();
  assert.equal(activeConfirm.textContent, "Order placed");
  assert.equal(activeConfirm.getAttribute("data-busy-lock"), null);
  assert.equal(activeConfirm.disabled, true);
  mock.setBusy(true);
  mock.setBusy(false);
  assert.equal(activeConfirm.disabled, true);
  assert.equal(oldConfirm.disabled, true);
  assert.equal(closedBtn.disabled, true);
  assert.equal(openBtn.disabled, false);
  assert.equal(addBtn.disabled, false);
});
