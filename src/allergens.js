export const CANONICAL_ALLERGENS = Object.freeze([
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
]);

export const ALLERGEN_ALIASES = new Map([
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

const allergyPhraseAliases = [
  [/\b(?:tree[\s_-]*nuts?|cashews?|almonds?|walnuts?|pistachios?)\b/i, "tree_nut"],
  [/\b(?:ground[\s_-]*nuts?|peanuts?)\b/i, "peanut"],
  [/\b(?:nuts?)\b/i, "nuts"],
  [/\b(?:dairy|milk)\b/i, "dairy"],
  [/\b(?:gluten|wheat)\b/i, "gluten"],
  [/\b(?:soy|soya)\b/i, "soy"],
  [/\b(?:shellfish|prawns?|shrimps?|crabs?)\b/i, "shellfish"],
  [/\b(?:eggs?)\b/i, "egg"],
];

const allergyIntentPattern =
  /\b(?:allerg(?:y|ic|ies)|intoleran(?:t|ce)|avoid|exclude|without|free|no)\b/i;

export function canonicalizeAllergens(values) {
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

export function detectAllergensInMessage(text) {
  if (typeof text !== "string" || !allergyIntentPattern.test(text)) {
    return [];
  }
  const raw = [];
  for (const [pattern, alias] of allergyPhraseAliases) {
    if (pattern.test(text)) {
      raw.push(alias);
    }
  }
  return canonicalizeAllergens(raw);
}
