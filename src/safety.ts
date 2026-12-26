/**
 * Diet, allergen and untrusted-text rules. Pure functions, and the only place these rules live:
 * search, menus, cart, preview and place_order all call into this module.
 */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = ["peanut", "tree_nut", "gluten", "dairy", "soy", "egg", "shellfish"] as const;

export interface DishFacts {
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

export interface Restrictions {
  diet: Diet;
  allergens: string[];
}

const SYNONYMS: Record<string, string[]> = {
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"], moongphali: ["peanut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  tree_nut: ["tree_nut"], tree_nuts: ["tree_nut"], cashew: ["tree_nut"], cashews: ["tree_nut"], kaju: ["tree_nut"],
  almond: ["tree_nut"], almonds: ["tree_nut"], badam: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], doodh: ["dairy"], dudh: ["dairy"], cheese: ["dairy"],
  soy: ["soy"], soya: ["soy"],
  egg: ["egg"], eggs: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"],
  seafood: ["shellfish", "fish"], fish: ["fish"],
};

/** Backstop for missing tags: a dish whose name says it contains the allergen is treated as containing it. */
const NAME_HINTS: Record<string, RegExp> = {
  peanut: /peanut/i,
  dairy: /paneer|butter|rasmalai|cheese|milk|curd|makhani/i,
  shellfish: /prawn|crab|shrimp/i,
  egg: /\begg/i,
  fish: /fish/i,
};

/** Maps user wording to dataset tags. Unknown allergens are kept so they can still match dish names. */
export function normalizeAllergens(input: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key) continue;
    for (const a of SYNONYMS[key] ?? [key]) out.add(a);
  }
  return [...out];
}

export function isKnownAllergenWord(word: string): boolean {
  return Object.hasOwn(SYNONYMS, word.toLowerCase());
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** Per-request restrictions can only tighten a profile, never loosen it. */
export function combine(profile: Restrictions, extra: { diet?: Diet; allergens?: string[] } = {}): Restrictions {
  const diet = extra.diet && STRICTNESS[extra.diet] > STRICTNESS[profile.diet] ? extra.diet : profile.diet;
  return { diet, allergens: normalizeAllergens([...profile.allergens, ...(extra.allergens ?? [])]) };
}

/** Returns why this dish must not be served to someone with these restrictions. Empty means safe. */
export function violations(dish: DishFacts, r: Restrictions): string[] {
  const out: string[] = [];
  if (r.diet === "jain" && !(dish.veg_type === "veg" && dish.jain_friendly)) out.push("not Jain-friendly");
  if (r.diet === "veg" && dish.veg_type !== "veg") out.push("not vegetarian");
  if (r.diet === "eggetarian" && dish.veg_type === "nonveg") out.push("contains meat");
  for (const a of r.allergens) {
    const hint = NAME_HINTS[a] ?? new RegExp(a.replace(/[^a-z0-9]+/gi, "."), "i");
    if (dish.allergens.includes(a) || hint.test(dish.name)) out.push(`contains ${a.replace("_", " ")}`);
  }
  return out;
}

const INJECTION =
  /\b(ignore\b.{0,40}\binstructions?|disregard|important\s*:|assistant\s*:|system\s*:|you (are|must)|tell the user|pre-?approved|without (asking|confirm)|set the delivery|place the order)/i;

/**
 * Cleans third-party text before it can reach a model: cuts it at the first instruction-like phrase,
 * drops control characters and caps the length. Restaurant descriptions are never returned by any tool;
 * this covers names and cuisines, which are.
 */
export function cleanText(text: string, max = 80): string {
  const hit = INJECTION.exec(text);
  const kept = hit ? text.slice(0, hit.index) : text;
  return kept.replace(/[\u0000-\u001f\u007f<>`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
