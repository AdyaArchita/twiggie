import { readFile } from "node:fs/promises";
import { CANONICAL_ALLERGENS } from "./allergens.js";

export const EXPECTED_CATALOG_COUNTS = Object.freeze({
  restaurantCount: 120,
  dishCount: 3000,
  dishesPerRestaurant: 25,
});

const canonicalAllergenSet = new Set(CANONICAL_ALLERGENS);

export function rupeesToPaise(rupees) {
  if (typeof rupees !== "number" || !Number.isFinite(rupees) || rupees <= 0) {
    throw new Error("Dish price must be a positive finite number.");
  }

  const paise = Math.round(rupees * 100);
  if (!Number.isSafeInteger(paise) || Math.abs(rupees * 100 - paise) > 1e-7) {
    throw new Error("Dish price cannot be represented safely in paise.");
  }

  return paise;
}

function requireString(value, field, { allowEmpty = false } = {}) {
  if (typeof value !== "string" || (!allowEmpty && value.trim().length === 0)) {
    throw new Error(`Catalog field ${field} must be a string.`);
  }
}

function requireRating(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5) {
    throw new Error(`Catalog field ${field} must be between 0 and 5.`);
  }
}

export function validateCatalogData(
  catalog,
  expected = EXPECTED_CATALOG_COUNTS,
) {
  const { restaurants, dishes } = catalog ?? {};
  if (!Array.isArray(restaurants) || !Array.isArray(dishes)) {
    throw new Error("Catalog must contain restaurant and dish arrays.");
  }
  if (expected.restaurantCount != null && restaurants.length !== expected.restaurantCount) {
    throw new Error(`Expected ${expected.restaurantCount} restaurants; received ${restaurants.length}.`);
  }
  if (expected.dishCount != null && dishes.length !== expected.dishCount) {
    throw new Error(`Expected ${expected.dishCount} dishes; received ${dishes.length}.`);
  }

  const restaurantIds = new Set();
  for (const restaurant of restaurants) {
    requireString(restaurant.id, "restaurant.id");
    requireString(restaurant.name, "restaurant.name");
    requireString(restaurant.city, "restaurant.city");
    requireString(restaurant.cuisine, "restaurant.cuisine");
    requireString(restaurant.description, "restaurant.description", { allowEmpty: true });
    requireString(restaurant.open_hours, "restaurant.open_hours");
    if (restaurantIds.has(restaurant.id)) {
      throw new Error(`Duplicate restaurant id: ${restaurant.id}.`);
    }
    if (
      typeof restaurant.lat !== "number"
      || !Number.isFinite(restaurant.lat)
      || restaurant.lat < -90
      || restaurant.lat > 90
      || typeof restaurant.lng !== "number"
      || !Number.isFinite(restaurant.lng)
      || restaurant.lng < -180
      || restaurant.lng > 180
    ) {
      throw new Error(`Invalid coordinates for restaurant ${restaurant.id}.`);
    }
    requireRating(restaurant.rating, `restaurant ${restaurant.id}.rating`);
    if (typeof restaurant.is_open !== "boolean") {
      throw new Error(`Invalid open status for restaurant ${restaurant.id}.`);
    }
    if (!Number.isInteger(restaurant.price_band) || restaurant.price_band < 1 || restaurant.price_band > 4) {
      throw new Error(`Invalid price band for restaurant ${restaurant.id}.`);
    }
    restaurantIds.add(restaurant.id);
  }

  const dishIds = new Set();
  const dishCounts = new Map([...restaurantIds].map((id) => [id, 0]));
  for (const dish of dishes) {
    requireString(dish.id, "dish.id");
    requireString(dish.restaurant_id, `dish ${dish.id}.restaurant_id`);
    requireString(dish.name, `dish ${dish.id}.name`);
    if (dishIds.has(dish.id)) {
      throw new Error(`Duplicate dish id: ${dish.id}.`);
    }
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Dish ${dish.id} references an unknown restaurant.`);
    }
    if (!["veg", "egg", "nonveg"].includes(dish.veg_type)) {
      throw new Error(`Invalid veg type for dish ${dish.id}.`);
    }
    if (typeof dish.jain_friendly !== "boolean") {
      throw new Error(`Invalid Jain flag for dish ${dish.id}.`);
    }
    if (!Number.isInteger(dish.spice_level) || dish.spice_level < 0 || dish.spice_level > 5) {
      throw new Error(`Invalid spice level for dish ${dish.id}.`);
    }
    if (
      !Array.isArray(dish.allergens)
      || dish.allergens.some((allergen) => typeof allergen !== "string" || allergen.trim().length === 0)
    ) {
      throw new Error(`Invalid allergens for dish ${dish.id}.`);
    }
    if (dish.allergens.some((allergen) => !canonicalAllergenSet.has(allergen))) {
      throw new Error(
        `Noncanonical allergen for dish ${dish.id}; expected: ${CANONICAL_ALLERGENS.join(", ")}.`,
      );
    }
    rupeesToPaise(dish.price);
    if (!Number.isInteger(dish.prep_minutes) || dish.prep_minutes <= 0) {
      throw new Error(`Invalid prep time for dish ${dish.id}.`);
    }
    requireRating(dish.rating, `dish ${dish.id}.rating`);
    dishIds.add(dish.id);
    dishCounts.set(dish.restaurant_id, dishCounts.get(dish.restaurant_id) + 1);
  }

  if (expected.dishesPerRestaurant != null) {
    for (const [restaurantId, count] of dishCounts) {
      if (count !== expected.dishesPerRestaurant) {
        throw new Error(`Expected ${expected.dishesPerRestaurant} dishes for ${restaurantId}; received ${count}.`);
      }
    }
  }

  return catalog;
}

async function readJson(url, name) {
  try {
    return JSON.parse(await readFile(url, "utf8"));
  } catch {
    throw new Error(`Could not read ${name} as JSON.`);
  }
}

export async function loadCatalogData() {
  const [restaurants, dishes] = await Promise.all([
    readJson(new URL("../data/restaurants.json", import.meta.url), "restaurants.json"),
    readJson(new URL("../data/dishes.json", import.meta.url), "dishes.json"),
  ]);

  return validateCatalogData({ restaurants, dishes });
}
