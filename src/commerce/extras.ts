/** Group ordering through a shared link, and time-of-day suggestions. */
import { randomBytes } from "node:crypto";
import type { DB } from "../db.ts";
import { getUser, type User } from "../auth.ts";
import { AppError } from "../errors.ts";
import { DIETS, type Diet } from "../safety.ts";
import { menu, search } from "./catalog.ts";
import { addToCart, viewCart } from "./cart.ts";

export function createGroupLink(db: DB, user: User): string {
  if (!viewCart(db, user).restaurant) throw new AppError("EMPTY_CART", "add one dish first so friends know the restaurant", 409);
  const code = randomBytes(9).toString("base64url");
  db.prepare("INSERT INTO group_links VALUES (?,?,?)").run(code, user.id, Date.now() + 60 * 60_000);
  return code;
}

function hostFor(db: DB, code: string): User {
  const row = db.prepare("SELECT user_id FROM group_links WHERE code = ? AND expires_at > ?").get(code, Date.now()) as any;
  if (!row) throw new AppError("NOT_FOUND", "this group order link has expired", 404);
  return getUser(db, row.user_id);
}

export interface GuestRules { diet?: Diet; allergens?: string[] }

const guestConstraints = (g: GuestRules) => ({
  diet: DIETS.includes(g.diet as Diet) ? g.diet : undefined,
  exclude_allergens: Array.isArray(g.allergens) ? g.allergens.slice(0, 20).map(String) : [],
});

/** What a guest sees: the menu filtered by the host's and the guest's restrictions. No host personal data. */
export function groupView(db: DB, code: string, guest: GuestRules) {
  const host = hostFor(db, code);
  const cart = viewCart(db, host);
  if (!cart.restaurant) throw new AppError("EMPTY_CART", "the host's cart is empty", 409);
  const { restaurant, dishes } = menu(db, host, cart.restaurant.id, guestConstraints(guest));
  return {
    host: host.name,
    restaurant: { id: restaurant.id, name: restaurant.name },
    dishes,
    cart: cart.items.map((i) => ({ name: i.name, quantity: i.quantity, added_by: i.added_by ?? host.name })),
    total: cart.total,
  };
}

/** Guests can only add to the host's current restaurant. They can never preview or place the order. */
export function groupAdd(db: DB, code: string, guestName: string, dishId: string, quantity: number, guest: GuestRules) {
  const view = groupView(db, code, guest);
  if (!view.dishes.some((d) => d.id === dishId))
    throw new AppError("UNSAFE_DISH", "that dish is not available for this group order", 409);
  addToCart(db, hostFor(db, code), { dish_id: dishId, quantity, ...guestConstraints(guest) }, guestName.slice(0, 30) || "Friend");
  return groupView(db, code, guest);
}

export function suggestions(db: DB, user: User, now = new Date()) {
  const hour = new Date(now.getTime() + 330 * 60_000).getUTCHours(); // IST
  const [meal, filters] =
    hour < 11 ? ["breakfast", { cuisine: "South Indian" }]
    : hour < 16 ? ["lunch", { exclude_cuisine: "Desserts" }]
    : hour < 19 ? ["an evening snack", { cuisine: "Street Food" }]
    : hour < 23 ? ["dinner", { exclude_cuisine: "Desserts" }]
    : ["something late-night", {}];
  const found = search(db, user, { ...(filters as object), limit: 3, dishes_per_restaurant: 1 });
  return { meal, picks: found.restaurants.map((r) => ({ restaurant: r.name, ...r.dishes[0] })) };
}
