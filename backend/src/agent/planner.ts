/**
 * Deterministic planner: handles ordering requests with no model, at zero cost. Used when no LLM key is
 * configured and as the fallback when the LLM fails. It acts only through MCP tools.
 *
 * Ask or act: act when the request names a dish, cuisine, restaurant, meal or a concrete limit (the preview
 * and "yes" step protect the user). Ask one question when it names none of these.
 */
import type { DishOption, Turn } from "./session.ts";

const DISHES = [
  "paneer biryani", "chicken biryani", "egg biryani", "mutton biryani", "veg biryani", "biryani", "paneer butter masala",
  "butter chicken", "chilli paneer", "kadai paneer", "paneer tikka", "paneer", "egg fried rice", "fried rice", "jeera rice",
  "lemon rice", "masala dosa", "dosa", "idli", "vada pav", "medu vada", "vada", "pav bhaji", "pani puri", "bhel puri",
  "dabeli", "kathi roll", "noodles", "manchurian", "kung pao", "prawn curry", "prawn", "crab", "fish fry", "fish", "thali",
  "dal makhani", "chole bhature", "aloo paratha", "paratha", "rogan josh", "khichdi", "sprouts", "quinoa", "salad",
  "chicken bowl", "gulab jamun", "rasmalai", "brownie", "custard", "chikki", "upma", "chicken curry", "chettinad chicken",
  "chicken", "mutton", "egg", "rice",
];
const DISH_ALIASES: Record<string, string> = { "veg biryani": "veg dum biryani" };

const CUISINES: [RegExp, string][] = [
  [/south indian/, "South Indian"], [/north indian|punjabi/, "North Indian"], [/chinese/, "Chinese"],
  [/street food|chaat|snacks?\b/, "Street Food"], [/healthy|diet food/, "Healthy"],
  [/dessert|sweets?\b|meetha|mithai/, "Desserts"], [/sea ?food|coastal/, "Seafood"],
];

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, ek: 1, do: 2, teen: 3, char: 4, paanch: 5,
};
const NUM = `(\\d{1,2}|${Object.keys(NUMBERS).join("|")})`;
const toNumber = (s: string) => NUMBERS[s] ?? Number(s);

export interface Request {
  dish?: string; cuisine?: string; restaurant?: string; meal?: "lunch" | "dinner" | "breakfast";
  spicy: boolean; mild: boolean; light: boolean; cheap: boolean; recommend: boolean; quantity: number;
}

export function parseRequest(message: string): Request {
  const t = message.toLowerCase();
  const dish = DISHES.find((d) => new RegExp(`\\b${d}(s|es)?\\b`).test(t) && !new RegExp(`(no|without|bina|allergic to)\\s+${d}`).test(t));
  const quantity =
    new RegExp(`\\bfor\\s+${NUM}\\b(?!\\s*(?:min|rupees))`).exec(t) ??
    new RegExp(`\\b${NUM}\\s*(?:x\\s*)?(?:plates?|portions?|servings?|people|of\\b)`).exec(t) ??
    (dish ? new RegExp(`(?:^|\\s)${NUM}\\s+(?:${dish})`).exec(t) : null);
  const restaurant = /\bfrom\s+(?:the\s+)?([a-z][a-z' ]*?\s\d{1,3})\b/.exec(t)?.[1] ?? /\bfrom\s+([a-z' ]{4,40}?)(?:[,.!?]|$)/.exec(t)?.[1];
  const mild = /less spicy|not (too )?spicy|mild|kam (teekha|tikha|spicy|mirch)/.test(t);
  return {
    dish,
    cuisine: CUISINES.find(([re]) => re.test(t))?.[1],
    restaurant: restaurant?.trim(),
    meal: /lunch/.test(t) ? "lunch" : /dinner/.test(t) ? "dinner" : /breakfast|nashta/.test(t) ? "breakfast" : undefined,
    mild,
    spicy: !mild && /spicy|teekha|tikha|chatpata|fiery/.test(t),
    light: /\blight\b|halka/.test(t),
    cheap: /cheap|sasta|budget/.test(t),
    recommend: /recommend|surprise me|anything|whatever|best/.test(t),
    quantity: quantity ? Math.max(1, toNumber(quantity[1])) : 1,
  };
}

const rupees = (n: number) => `₹${n}`;

function optionsFrom(result: any): (DishOption & { rating: number; eta: number })[] {
  return result.restaurants.flatMap((r: any) =>
    r.dishes.map((d: any) => ({ dish_id: d.id, name: d.name, restaurant: r.name, price: d.price, rating: d.rating, eta: d.eta_minutes })));
}

function describe(options: (DishOption & { eta?: number })[]): string {
  return options.map((o, i) => `${i + 1}. ${o.name} from ${o.restaurant}, ${rupees(o.price)}${o.eta ? `, ~${o.eta} min` : ""}`).join("\n");
}

async function add(turn: Turn, option: DishOption, quantity: number, mode: "add" | "set" = "set") {
  const res = await turn.call("add_to_cart", { dish_id: option.dish_id, quantity, mode, replace_cart: true });
  if (res.ok) turn.session.lastDishId = option.dish_id;
  else turn.say(`I couldn't add that: ${res.data.message}.`);
  return res.ok;
}

/** Offers choices without adding anything, for when the exact request cannot be met. */
async function offerAlternatives(turn: Turn, reason: string, filters: Record<string, unknown>, quantity = 1) {
  const search = async (f: Record<string, unknown>) => {
    const res = await turn.call("search_restaurants", { ...f, limit: 3, dishes_per_restaurant: 1 });
    return res.ok ? optionsFrom(res.data) : [];
  };
  let found = await search(filters);
  if (!found.length && filters.query) found = await search({ ...filters, query: undefined });
  const options = found.map((o) => ({ ...o, quantity }));
  turn.session.options = options;
  turn.say(options.length
    ? `${reason} These are safe for you instead:\n${describe(options)}\nWould you like one of these? Reply with its number.`
    : `${reason} I also found nothing else that fits all your limits. Could you relax the price or delivery time?`);
}

async function placeRequest(turn: Turn, req: Request) {
  const stated = turn.session.stated;
  const base: Record<string, unknown> = { limit: 20, dishes_per_restaurant: 5 };
  if (req.spicy) base.min_spice = 3;
  if (req.mild) base.max_spice = 2;
  if (req.light) base.max_spice = 2;
  if (req.cuisine) base.cuisine = req.cuisine;
  else if (req.meal) base.exclude_cuisine = "Desserts";
  if (req.meal === "breakfast" && !req.cuisine && !req.dish) base.cuisine = "South Indian";

  let query = req.dish ? DISH_ALIASES[req.dish] ?? req.dish : undefined;
  if (req.restaurant) {
    const found = await turn.call("search_restaurants", { restaurant: req.restaurant, limit: 1 });
    if (!found.ok || !found.data.restaurants.length) {
      return offerAlternatives(turn, `I couldn't find an open restaurant called "${req.restaurant}" with safe dishes near you.`,
        { exclude_cuisine: "Desserts" }, req.quantity);
    }
    base.restaurant = found.data.restaurants[0].name;
  }
  const res = await turn.call("search_restaurants", { ...base, ...(query ? { query } : {}) });
  if (!res.ok) return turn.say(`Search failed: ${res.data.message}`);

  const affordable = (o: DishOption) => !stated.maxTotal || o.price * req.quantity <= stated.maxTotal;
  let options = optionsFrom(res.data).filter(affordable);
  // Spice level is a preference, not a limit: relax it (and say so) rather than refuse.
  let relaxed = "";
  if (!options.length && (req.mild || req.light) && query) {
    const again = await turn.call("search_restaurants", { ...base, query, max_spice: undefined });
    options = again.ok ? optionsFrom(again.data).filter(affordable) : [];
    if (options.length) relaxed = " I found no mild version, so this one may be spicy.";
  }
  if (!options.length) {
    const wanted = req.dish ?? (req.cuisine ? `${req.cuisine} food` : "a match");
    const why = res.data.dishes_hidden_for_safety
      ? `I can't safely order ${wanted}: the matching dishes conflict with your diet or allergies.`
      : `I couldn't find ${wanted} within your limits in ${res.data.city}.`;
    // Keep the meal and the hard limits, drop the specific dish or cuisine.
    const scope = req.cuisine === "Desserts" ? { cuisine: "Desserts" } : { exclude_cuisine: "Desserts" };
    // "paneer biryani" unavailable: offer other paneer dishes before anything else.
    const ingredient = req.dish?.split(" ").length === 2 ? req.dish.split(" ")[0] : undefined;
    return offerAlternatives(turn, why, { ...scope, query: ingredient }, req.quantity);
  }

  const cheapFirst = req.cheap || req.light;
  options.sort((a, b) => (cheapFirst ? a.price - b.price : 0) || b.rating - a.rating || a.eta - b.eta);
  turn.session.options = options.slice(0, 3);
  const pick = options[0];
  if (await add(turn, pick, req.quantity)) {
    if (relaxed) turn.say(relaxed.trim() + "\n");
    const others = turn.session.options.slice(1);
    turn.say(`I picked ${req.quantity} × ${pick.name} from ${pick.restaurant}.` +
      (others.length ? `\nOther options:\n${describe(others)}` : ""));
  }
}

function findLine(cart: any, words: string, fallback?: string) {
  const w = words.toLowerCase();
  return cart.items.find((i: any) => w.split(/\s+/).some((x) => x.length > 3 && i.name.toLowerCase().includes(x)))
    ?? cart.items.find((i: any) => i.dish_id === fallback)
    ?? (cart.items.length === 1 ? cart.items[0] : undefined);
}

async function swap(turn: Turn, message: string, cart: any) {
  const line = findLine(cart, /(?:swap|replace|change)\s+(?:the\s+)?([a-z ]+?)(?:\s+(?:for|with)\b|$)/i.exec(message)?.[1] ?? message,
    turn.session.lastDishId);
  if (!line) return turn.say("Which item should I swap?");
  const milder = /less spicy|milder|mild|kam/i.test(message);
  const spicier = /spicier|more spicy|extra spicy/i.test(message);
  const cheaper = /cheaper|sasta/i.test(message);
  const wanted = parseRequest(message.split(/\b(?:for|with)\b/i)[1] ?? "").dish;
  const menu = await turn.call("get_menu", { restaurant_id: cart.restaurant.id });
  if (!menu.ok) return turn.say(menu.data.message);
  const candidates = menu.data.dishes
    .filter((d: any) => d.id !== line.dish_id && d.name.replace(/ \(.*/, "") !== line.name.replace(/ \(.*/, ""))
    .filter((d: any) => !milder || d.spice_level < line.spice_level)
    .filter((d: any) => !spicier || d.spice_level > line.spice_level)
    .filter((d: any) => !cheaper || d.price < line.unit_price)
    .filter((d: any) => !wanted || d.name.toLowerCase().includes(wanted))
    .sort((a: any, b: any) => b.rating - a.rating);
  if (!candidates.length) return turn.say(`${cart.restaurant.name} has nothing safe that fits that swap. Want me to look elsewhere?`);
  const next = candidates[0];
  await turn.call("add_to_cart", { dish_id: line.dish_id, quantity: 0, mode: "set" });
  if (await add(turn, { dish_id: next.id, name: next.name, restaurant: cart.restaurant.name, price: next.price }, line.quantity))
    turn.say(`Swapped ${line.name} for ${next.name} (spice ${next.spice_level}/5, ${rupees(next.price)}).`);
}

async function usual(turn: Turn, message: string) {
  const res = await turn.call("track_order");
  if (!res.ok) return turn.say(res.data.message);
  const named = /(?:from|at)\s+([a-z' ]+?(?:\s\d+)?)\s*(?:'s)?[?.!]*$/i.exec(message)?.[1]?.toLowerCase().replace(/'s$/, "");
  const orders = res.data.orders.filter((o: any) =>
    o.status !== "CANCELLED" && (!named || o.restaurant.name.toLowerCase().includes(named.trim())));
  if (!orders.length) return turn.say("I don't have a past order to repeat yet. What would you like?");
  const counts = new Map<string, number>();
  for (const o of orders) {
    const key = JSON.stringify(o.items.map((i: any) => [i.dish_id, i.quantity]));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const best = JSON.parse([...counts].sort((a, b) => b[1] - a[1])[0][0]) as [string, number][];
  let added = 0;
  for (const [dish_id, quantity] of best) {
    const r = await turn.call("add_to_cart", { dish_id, quantity, mode: "set", replace_cart: added === 0 });
    if (r.ok) added++;
    else turn.say(`Skipped one item: ${r.data.message}.`);
  }
  if (added) turn.say("I rebuilt your usual.");
}

export async function planWithRules(turn: Turn): Promise<void> {
  const { message, session, call, say } = turn;
  const t = message.toLowerCase().trim();

  if (/^(hi|hello|hey|namaste)\b[\s!.]*$/.test(t)) return say("Hi! What would you like to eat?");
  if (/\bcancel\b/.test(t)) {
    const res = await call("track_order");
    const order = res.data.orders?.find((o: any) => o.can_cancel);
    if (!order) return say("You have no order that can still be cancelled.");
    const done = await call("cancel_order", { order_id: order.order_id });
    return say(done.ok ? `Cancelled your order from ${order.restaurant.name}.` : done.data.message);
  }
  if (/\b(track|where('s| is)|status of|order status|kahan|kahaan)\b/.test(t)) {
    const res = await call("track_order");
    const order = res.data.orders?.[0];
    return say(order ? `Your order from ${order.restaurant.name} is ${order.status.replaceAll("_", " ")}.` : "You have no orders yet.");
  }
  if (/\b(my usual|usual order|same as (last|before)|repeat (my )?(last )?order|wahi wala)\b/.test(t)) return usual(turn, message);

  const choice = /^(?:option\s*|number\s*|the\s+)?([123]|first|second|third|pehla|doosra)(?:\s+one)?[\s.!]*$/.exec(t)?.[1];
  if (choice && session.options.length) {
    const index = ({ first: 0, pehla: 0, second: 1, doosra: 1, third: 2 } as Record<string, number>)[choice] ?? Number(choice) - 1;
    const option = session.options[index];
    if (option && await add(turn, option, option.quantity ?? 1)) say(`Added ${option.quantity ?? 1} × ${option.name} from ${option.restaurant}.`);
    return;
  }

  const req = parseRequest(message);
  const quantityChange = new RegExp(`\\b(?:make (?:it|that)|change (?:it|that|the quantity) to|quantity)\\s+${NUM}\\b|\\b${NUM}\\s+kar do\\b|\\b(double) (?:it|that)\\b`).exec(t);
  const editing = /\b(swap|replace|remove|delete|hatao|nikal|clear|empty|show)\b/.test(t) || quantityChange || /\b(cart|basket)\b/.test(t);
  if (editing) {
    const res = await call("view_cart");
    const cart = res.data;
    if (!cart.items.length) return say("Your cart is empty. Which dish would you like?");
    if (quantityChange) {
      const line = findLine(cart, t, session.lastDishId);
      if (!line) return say("Which item should I change?");
      const quantity = quantityChange[3] ? line.quantity * 2 : toNumber(quantityChange[1] ?? quantityChange[2]);
      const r = await call("add_to_cart", { dish_id: line.dish_id, quantity, mode: "set" });
      const hint = r.data.error === "OVER_LIMIT" ? ' To raise the limit, say for example "budget 800".' : "";
      return say(r.ok ? `Updated to ${quantity} × ${line.name}.` : `I couldn't change that: ${r.data.message}.${hint}`);
    }
    if (/\b(clear|empty)\b/.test(t)) {
      for (const i of cart.items) await call("add_to_cart", { dish_id: i.dish_id, quantity: 0, mode: "set" });
      return say("Your cart is now empty.");
    }
    if (/\b(swap|replace)\b/.test(t)) return swap(turn, message, cart);
    if (/\b(remove|delete|hatao|nikal)\b/.test(t)) {
      const line = findLine(cart, t, session.lastDishId);
      if (!line) return say("Which item should I remove?");
      await call("add_to_cart", { dish_id: line.dish_id, quantity: 0, mode: "set" });
      return say(`Removed ${line.name}.`);
    }
    return say(cart.items.map((i: any) => `${i.quantity} × ${i.name}, ${rupees(i.line_total)}`).join("\n") + `\nTotal ${rupees(cart.total)}.`);
  }

  const concrete = req.dish || req.cuisine || req.restaurant || req.meal || req.spicy || req.mild || req.light ||
    session.stated.maxTotal || session.stated.maxEta || /\b(jain|veg|vegetarian)\b.*\b(food|khana|meal)\b/.test(t);
  if (!concrete)
    return say("Happy to help. What are you in the mood for: a particular dish or cuisine (South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts), and is there a budget?");

  if (/^\s*(and |also )?add\b/.test(t)) {
    const cart = (await call("view_cart")).data;
    if (cart.restaurant && req.dish) {
      const menu = await call("get_menu", { restaurant_id: cart.restaurant.id });
      const dish = menu.data.dishes?.filter((d: any) => d.name.toLowerCase().includes(req.dish!)).sort((a: any, b: any) => b.rating - a.rating)[0];
      if (!dish) return say(`${cart.restaurant.name} has no safe ${req.dish}. A cart holds one restaurant, so I left it unchanged.`);
      if (await add(turn, { dish_id: dish.id, name: dish.name, restaurant: cart.restaurant.name, price: dish.price }, req.quantity, "add"))
        say(`Added ${req.quantity} × ${dish.name}.`);
      return;
    }
  }
  return placeRequest(turn, req);
}
