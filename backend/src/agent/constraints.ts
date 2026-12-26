/**
 * Reads hard limits out of what the user typed (English and Hinglish), in code. Genie attaches them to every
 * tool call, so they hold even if the model forgets them.
 */
import { isKnownAllergenWord, normalizeAllergens, type Diet } from "../safety.ts";

export interface Stated {
  diet?: Diet;
  allergens: string[];
  maxTotal?: number;
  maxEta?: number;
}

const AMOUNT = "(?:₹|rs\\.?\\s*|inr\\s*)?\\s*(\\d{2,6})(?!\\d|\\s*(?:min|mins|minute|minutes)\\b)";

export function extractAllergens(text: string): string[] {
  const t = text.toLowerCase().replace(/tree[\s-]nuts?/g, "tree_nut");
  const found: string[] = [];
  const word = "([a-z_]+)";
  const list = `${word}(?:\\s*(?:,|and|or|&|aur)\\s*${word})?(?:\\s*(?:,|and|or|&|aur)\\s*${word})?`;
  const patterns = [
    new RegExp(`(?:allergic to|allergy to|no|without|avoid|bina)\\s+(?:any\\s+)?${list}`, "g"),
    new RegExp(`${list}\\s*(?:-\\s*|\\s)(?:free|allergy|allergies|intolerant|intolerance|nahi|mat)\\b`, "g"),
    new RegExp(`${list}\\s+se\\s+allergy`, "g"),
  ];
  for (const pattern of patterns)
    for (const match of t.matchAll(pattern))
      for (const w of match.slice(1)) if (w && isKnownAllergenWord(w)) found.push(w);
  return normalizeAllergens(found);
}

export function extractStated(text: string): Stated {
  const t = text.toLowerCase().replace(/,(?=\d{3})/g, "");
  const out: Stated = { allergens: extractAllergens(t) };

  const total =
    new RegExp(`(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of| is)?|not more than)\\s*${AMOUNT}`).exec(t) ??
    new RegExp(`${AMOUNT}\\s*(?:rupees\\s*)?(?:ke andar|ke under|tak\\b|se kam|se neeche|or less)`).exec(t);
  if (total) out.maxTotal = Number(total[1]);

  const eta = /(\d{1,3})\s*(?:min|mins|minute|minutes)\b/.exec(t);
  if (eta) out.maxEta = Number(eta[1]);

  if (/\bjain\b/.test(t)) out.diet = "jain";
  else if (/\beggetarian\b/.test(t)) out.diet = "eggetarian";
  // A bare "veg" is left alone: "veg biryani" names a dish, not the person's diet.
  else if (/\b(vegetarian|shakahari)\b|\b(pure|shudh|only) veg\b|\bveg (only|food|khana)\b|\b(i am|i'm|im) veg\b/.test(t)) out.diet = "veg";
  return out;
}

export function mergeStated(into: Stated, next: Stated): Stated {
  return {
    diet: next.diet ?? into.diet,
    allergens: [...new Set([...into.allergens, ...next.allergens])],
    maxTotal: next.maxTotal ?? into.maxTotal,
    maxEta: next.maxEta ?? into.maxEta,
  };
}

/** Only a message that is nothing but agreement counts. "yes, but make it two" does not. */
export function isYes(text: string): boolean {
  return /^\s*((yes|yeah|yep|yup|sure|ok|okay|haan|haa|ha|ji)[\s,!.]*)*(yes|yeah|yep|yup|confirm|confirmed|confirm (the )?order|place (the |my )?order|place it|order it|go ahead|do it|haan|haa|ji|kar do|order kar do)([\s,]*(please|place (the |my )?order|place it|confirm|go ahead|kar do))*[\s!.]*$/i.test(text);
}

export function isNo(text: string): boolean {
  return /^\s*(no|nope|nah|cancel|stop|don'?t|do not|not now|nahi|nahin|mat karo|rehne do)([\s,]*(thanks|thank you|please|it|that|karo))*[\s!.]*$/i.test(text);
}
