import { transaction, type DB } from "../db.ts";
import type { User } from "../auth.ts";
import { config } from "../config.ts";
import { AppError } from "../errors.ts";
import { violations } from "../safety.ts";
import { delivery, getDish, getRestaurant, isAcceptingOrders, restrictionsFor, type Constraints } from "./catalog.ts";

export const MAX_QUANTITY = 50;

export function viewCart(db: DB, user: User, c: Constraints = {}) {
  const head = db.prepare("SELECT restaurant_id FROM carts WHERE user_id = ?").get(user.id) as { restaurant_id: string } | undefined;
  const rows = db.prepare("SELECT dish_id, quantity, added_by FROM cart_items WHERE user_id = ? ORDER BY dish_id").all(user.id) as
    { dish_id: string; quantity: number; added_by: string | null }[];
  if (!head || !rows.length)
    return { restaurant: null, items: [], total: 0, eta_minutes: null, warnings: [] as string[], budget: user.budget };

  const r = getRestaurant(db, head.restaurant_id);
  const rules = restrictionsFor(user, c);
  const warnings: string[] = [];
  let prep = 0;
  const items = rows.map((row) => {
    const dish = getDish(db, row.dish_id);
    prep = Math.max(prep, dish.prep_minutes);
    for (const v of violations(dish, rules)) warnings.push(`${dish.name} ${v}`);
    return {
      dish_id: dish.id, name: dish.name, quantity: row.quantity, unit_price: dish.price,
      line_total: dish.price * row.quantity, veg_type: dish.veg_type, spice_level: dish.spice_level,
      allergens: dish.allergens, ...(row.added_by ? { added_by: row.added_by } : {}),
    };
  });
  const total = items.reduce((sum, i) => sum + i.line_total, 0);
  if (user.budget && total > user.budget) warnings.push(`total ₹${total} is above your default budget of ₹${user.budget}`);
  if (total > config.highValueInr) warnings.push(`total is above ₹${config.highValueInr} and needs a second confirmation`);
  return {
    restaurant: { id: r.id, name: r.name },
    items,
    total,
    // Dishes cook in parallel, so the slowest one sets the preparation time.
    eta_minutes: prep + delivery(user, r).travel_minutes,
    warnings,
    budget: user.budget,
  };
}

export interface AddItem extends Constraints {
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  replace_cart?: boolean;
}

/** Adds or sets a line. Setting a quantity of 0 removes it. Unsafe dishes are rejected here, in code. */
export function addToCart(db: DB, user: User, input: AddItem, addedBy: string | null = null) {
  const mode = input.mode ?? "add";
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY || (mode === "add" && quantity === 0))
    throw new AppError("INVALID_QUANTITY", `quantity must be 1 to ${MAX_QUANTITY} (0 removes a line in set mode)`);

  return transaction(db, () => {
    const dish = getDish(db, input.dish_id);
    const existing = db.prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?").get(user.id, dish.id) as
      { quantity: number } | undefined;
    const next = mode === "set" ? quantity : (existing?.quantity ?? 0) + quantity;

    if (next === 0) {
      db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dish.id);
      if (!db.prepare("SELECT 1 FROM cart_items WHERE user_id = ?").get(user.id))
        db.prepare("DELETE FROM carts WHERE user_id = ?").run(user.id);
      return viewCart(db, user, input);
    }

    const r = getRestaurant(db, dish.restaurant_id);
    if (!isAcceptingOrders(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders`, 409);
    if (r.city !== user.city) throw new AppError("NOT_DELIVERABLE", `${r.name} is in ${r.city}; you are in ${user.city}`, 409);
    const blocked = violations(dish, restrictionsFor(user, input));
    if (blocked.length) throw new AppError("UNSAFE_DISH", `cannot add ${dish.name}: ${blocked.join(", ")}`, 409, { blocked });
    if (next > MAX_QUANTITY) throw new AppError("INVALID_QUANTITY", `at most ${MAX_QUANTITY} of one dish`);

    const head = db.prepare("SELECT restaurant_id FROM carts WHERE user_id = ?").get(user.id) as { restaurant_id: string } | undefined;
    if (head && head.restaurant_id !== r.id) {
      if (!input.replace_cart)
        throw new AppError("DIFFERENT_RESTAURANT",
          `your cart has items from ${getRestaurant(db, head.restaurant_id).name}; pass replace_cart=true to start a new cart`, 409);
      clearCart(db, user);
    }
    db.prepare("INSERT INTO carts VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET restaurant_id = excluded.restaurant_id")
      .run(user.id, r.id);
    db.prepare(
      "INSERT INTO cart_items VALUES (?,?,?,?) ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity",
    ).run(user.id, dish.id, next, addedBy);

    const cart = viewCart(db, user, input);
    if (input.max_total !== undefined && cart.total > input.max_total)
      throw new AppError("OVER_LIMIT", `that would make the total ₹${cart.total}, above the limit of ₹${input.max_total}`, 409);
    return cart;
  });
}

export function clearCart(db: DB, user: User): void {
  db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
  db.prepare("DELETE FROM carts WHERE user_id = ?").run(user.id);
}
