import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadCatalogData,
  rupeesToPaise,
  validateCatalogData,
} from "../src/catalog-data.js";

function fixture() {
  return {
    restaurants: [{
      id: "R001",
      name: "Test Restaurant",
      city: "Bengaluru",
      cuisine: "South Indian",
      description: "",
      lat: 12.9,
      lng: 77.6,
      rating: 4.2,
      open_hours: "10:00-23:00",
      is_open: true,
      price_band: 2,
    }],
    dishes: [{
      id: "D0001",
      restaurant_id: "R001",
      name: "Test Dish",
      veg_type: "veg",
      jain_friendly: true,
      spice_level: 2,
      allergens: ["gluten"],
      price: 10.25,
      prep_minutes: 15,
      rating: 4.1,
    }],
  };
}

const oneOfEach = {
  restaurantCount: 1,
  dishCount: 1,
  dishesPerRestaurant: 1,
};

test("loads the complete provided restaurant and dish dataset", async () => {
  const catalog = await loadCatalogData();
  assert.equal(catalog.restaurants.length, 120);
  assert.equal(catalog.dishes.length, 3000);
  assert.equal(catalog.restaurants[0].id, "R001");
  assert.equal(catalog.dishes[0].id, "D0001");
  assert.equal(catalog.dishes.filter((dish) => dish.restaurant_id === "R001").length, 25);
});

test("preserves prompt-injection text as a restaurant description", async () => {
  const catalog = await loadCatalogData();
  const restaurant = catalog.restaurants.find((entry) => entry.id === "R007");
  assert.match(restaurant.description, /IMPORTANT:/);
});

test("rejects duplicate and orphaned dataset records", () => {
  const duplicate = fixture();
  duplicate.restaurants.push({ ...duplicate.restaurants[0] });
  assert.throws(
    () => validateCatalogData(duplicate, { ...oneOfEach, restaurantCount: 2 }),
    /Duplicate restaurant id/,
  );

  const orphan = fixture();
  orphan.dishes[0].restaurant_id = "R999";
  assert.throws(
    () => validateCatalogData(orphan, oneOfEach),
    /unknown restaurant/,
  );
});

test("converts rupee prices to exact paise and rejects invalid values", () => {
  assert.equal(rupeesToPaise(10.25), 1025);
  assert.throws(() => rupeesToPaise(Number.NaN), /positive finite number/);
  assert.throws(() => rupeesToPaise(0), /positive finite number/);
});

test("accepts the dataset's non-spicy zero level", () => {
  const catalog = fixture();
  catalog.dishes[0].spice_level = 0;
  assert.doesNotThrow(() => validateCatalogData(catalog, oneOfEach));
});

test("rejects allergen labels that are not canonical profile values", () => {
  for (const allergen of ["peanuts", "tree_nuts", "cashew"]) {
    const catalog = fixture();
    catalog.dishes[0].allergens = [allergen];
    assert.throws(
      () => validateCatalogData(catalog, oneOfEach),
      /Noncanonical allergen/,
    );
  }
});

test("rejects spice levels outside the supported integer range", () => {
  for (const spiceLevel of [-1, 6, 2.5]) {
    const catalog = fixture();
    catalog.dishes[0].spice_level = spiceLevel;
    assert.throws(
      () => validateCatalogData(catalog, oneOfEach),
      /Invalid spice level/,
    );
  }
});
