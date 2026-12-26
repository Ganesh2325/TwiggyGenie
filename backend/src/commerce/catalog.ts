import type { DB } from "../db.ts";
import type { User } from "../auth.ts";
import { config } from "../config.ts";
import { AppError } from "../errors.ts";
import { distanceKm, travelMinutes } from "../geo.ts";
import { cleanText, combine, violations, type Diet, type Restrictions } from "../safety.ts";

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean;
}

export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

/** Per-request limits an agent can add on top of the profile. They only ever narrow the results. */
export interface Constraints {
  diet?: Diet;
  exclude_allergens?: string[];
  max_total?: number;
  max_eta_minutes?: number;
}

export interface SearchFilters extends Constraints {
  query?: string; restaurant?: string; cuisine?: string; exclude_cuisine?: string; veg_only?: boolean;
  max_price?: number; min_rating?: number; min_spice?: number; max_spice?: number;
  sort_by?: "rating" | "price" | "eta"; limit?: number; dishes_per_restaurant?: number;
}

export function restrictionsFor(user: User, c: Constraints = {}): Restrictions {
  return combine({ diet: user.diet, allergens: user.allergens }, { diet: c.diet, allergens: c.exclude_allergens });
}

const includesAll = (text: string, terms: string[]) => {
  const t = text.toLowerCase();
  return terms.every((term) => t.includes(term) || t.includes(term.replace(/s$/, "")));
};

const toRestaurant = (row: any): Restaurant => ({
  id: row.id, name: cleanText(row.name), city: row.city, cuisine: cleanText(row.cuisine, 40),
  lat: row.lat, lng: row.lng, rating: row.rating, open_hours: row.open_hours, is_open: Boolean(row.is_open),
});

const toDish = (row: any): Dish => ({
  ...row, name: cleanText(row.name), jain_friendly: Boolean(row.jain_friendly), allergens: JSON.parse(row.allergens),
});

export function getRestaurant(db: DB, id: string): Restaurant {
  const row = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(id);
  if (!row) throw new AppError("NOT_FOUND", `no restaurant ${id}`, 404);
  return toRestaurant(row);
}

export function getDish(db: DB, id: string): Dish {
  const row = db.prepare("SELECT * FROM dishes WHERE id = ?").get(id);
  if (!row) throw new AppError("NOT_FOUND", `no dish ${id}`, 404);
  return toDish(row);
}

export function dishesOf(db: DB, restaurantId: string): Dish[] {
  return db.prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id").all(restaurantId).map(toDish);
}

export function isAcceptingOrders(r: Restaurant, now = new Date()): boolean {
  if (!r.is_open) return false;
  if (!config.enforceOpenHours) return true;
  const ist = new Date(now.getTime() + 330 * 60_000);
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [from, to] = r.open_hours.split("-").map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
}

export function delivery(user: User, r: Restaurant): { distance_km: number; travel_minutes: number } {
  const km = distanceKm(user.lat, user.lng, r.lat, r.lng);
  return { distance_km: Math.round(km * 10) / 10, travel_minutes: travelMinutes(km) };
}

/** Restaurants in the user's city with the dishes that match the filters and are safe for this user. */
export function search(db: DB, user: User, f: SearchFilters = {}) {
  const rules = restrictionsFor(user, f);
  const terms = (f.query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const maxPrice = Math.min(f.max_price ?? Infinity, f.max_total ?? Infinity);
  const perRestaurant = f.dishes_per_restaurant ?? 3;
  let blockedForSafety = 0;
  const results = [];

  for (const row of db.prepare("SELECT * FROM restaurants WHERE city = ?").all(user.city)) {
    const r = toRestaurant(row);
    if (!isAcceptingOrders(r)) continue;
    if (f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) continue;
    if (f.exclude_cuisine && r.cuisine.toLowerCase() === f.exclude_cuisine.toLowerCase()) continue;
    if (f.min_rating && r.rating < f.min_rating) continue;
    if (f.restaurant && !r.name.toLowerCase().includes(f.restaurant.toLowerCase().trim())) continue;
    // A query names either a dish or a place. Words are never split across the two, otherwise
    // "chicken biryani" would match a chicken roll sold by "Biryani Express".
    const placeMatches = includesAll(`${r.name} ${r.cuisine}`, terms);
    const d = delivery(user, r);
    const matches = [];
    for (const dish of dishesOf(db, r.id)) {
      if (!placeMatches && !includesAll(dish.name, terms)) continue;
      if (f.veg_only && dish.veg_type !== "veg") continue;
      if (dish.price > maxPrice) continue;
      if (f.min_spice !== undefined && dish.spice_level < f.min_spice) continue;
      if (f.max_spice !== undefined && dish.spice_level > f.max_spice) continue;
      const eta = dish.prep_minutes + d.travel_minutes;
      if (f.max_eta_minutes !== undefined && eta > f.max_eta_minutes) continue;
      if (violations(dish, rules).length) { blockedForSafety++; continue; }
      matches.push({ ...dish, eta_minutes: eta });
    }
    if (!matches.length) continue;
    matches.sort((a, b) =>
      f.sort_by === "price" ? a.price - b.price : f.sort_by === "eta" ? a.eta_minutes - b.eta_minutes : b.rating - a.rating);
    results.push({
      id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, ...d,
      matching_dishes: matches.length,
      dishes: matches.slice(0, perRestaurant).map(({ restaurant_id, prep_minutes, ...dish }) => dish),
    });
  }

  results.sort((a, b) =>
    f.sort_by === "price" ? a.dishes[0].price - b.dishes[0].price
    : f.sort_by === "eta" ? a.dishes[0].eta_minutes - b.dishes[0].eta_minutes
    : b.dishes[0].rating + b.rating - (a.dishes[0].rating + a.rating));

  return {
    city: user.city,
    applied: { diet: rules.diet, excluded_allergens: rules.allergens },
    total_restaurants: results.length,
    dishes_hidden_for_safety: blockedForSafety,
    restaurants: results.slice(0, f.limit ?? 5),
  };
}

export function menu(db: DB, user: User, restaurantId: string, c: Constraints & { include_blocked?: boolean } = {}) {
  const r = getRestaurant(db, restaurantId);
  const rules = restrictionsFor(user, c);
  const d = delivery(user, r);
  const all = dishesOf(db, r.id).map(({ restaurant_id, ...dish }) => {
    const blocked = violations(dish, rules);
    return { ...dish, eta_minutes: dish.prep_minutes + d.travel_minutes, orderable: !blocked.length, blocked_reasons: blocked };
  });
  return {
    restaurant: {
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating,
      accepting_orders: isAcceptingOrders(r), delivers_to_you: r.city === user.city, ...d,
    },
    hidden_for_safety: all.filter((x) => !x.orderable).length,
    dishes: c.include_blocked ? all : all.filter((x) => x.orderable),
  };
}
