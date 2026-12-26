import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { transaction, type DB } from "../db.ts";
import type { User } from "../auth.ts";
import { config } from "../config.ts";
import { AppError } from "../errors.ts";
import { getRestaurant, isAcceptingOrders, type Constraints } from "./catalog.ts";
import { clearCart, viewCart } from "./cart.ts";

export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
const FLOW = STATUSES.slice(0, 5);
const CANCELLABLE = ["PLACED", "ACCEPTED"];

/** Emits "status" with { userId, order } whenever an order changes. Drives the live tracking stream. */
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0);

const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;

/** Fingerprint of exactly what the user was shown. Any change to it voids the confirmation. */
function cartHash(user: User, cart: ReturnType<typeof viewCart>): string {
  const lines = cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]);
  return createHash("sha256").update(JSON.stringify([lines, user.address, user.lat, user.lng])).digest("hex");
}

/** Every rule that must hold both when previewing and again when placing. */
function checkedCart(db: DB, user: User, c: Constraints) {
  const cart = viewCart(db, user, c);
  if (!cart.restaurant) throw new AppError("EMPTY_CART", "your cart is empty", 409);
  const r = getRestaurant(db, cart.restaurant.id);
  if (!isAcceptingOrders(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders`, 409);
  if (r.city !== user.city) throw new AppError("NOT_DELIVERABLE", `${r.name} does not deliver to ${user.city}`, 409);
  const unsafe = cart.warnings.filter((w) => !w.startsWith("total "));
  if (unsafe.length) throw new AppError("UNSAFE_DISH", unsafe.join("; "), 409);
  if (c.max_total !== undefined && cart.total > c.max_total)
    throw new AppError("OVER_LIMIT", `total ₹${cart.total} is above the limit of ₹${c.max_total}`, 409);
  if (c.max_eta_minutes !== undefined && cart.eta_minutes! > c.max_eta_minutes)
    throw new AppError("TOO_SLOW", `delivery takes about ${cart.eta_minutes} min, over the ${c.max_eta_minutes} min limit`, 409);
  return cart;
}

function secondConfirmationReasons(user: User, total: number): string[] {
  const reasons = [];
  if (total > config.highValueInr) reasons.push(`₹${total} is above ₹${config.highValueInr}`);
  if (user.budget && total > user.budget) reasons.push(`₹${total} is above your default budget of ₹${user.budget}`);
  return reasons;
}

function createConfirmation(db: DB, userId: string, hash: string, constraints: string, acknowledged: boolean) {
  const id = newId("cnf");
  const expiresAt = Date.now() + config.confirmationTtlMs;
  db.prepare("UPDATE confirmations SET used_at = ? WHERE user_id = ? AND used_at IS NULL").run(Date.now(), userId);
  db.prepare("INSERT INTO confirmations VALUES (?,?,?,?,?,?,NULL)").run(id, userId, hash, constraints, Number(acknowledged), expiresAt);
  return { id, expiresAt };
}

export function previewOrder(db: DB, user: User, c: Constraints = {}) {
  return transaction(db, () => {
    const cart = checkedCart(db, user, c);
    const constraints = JSON.stringify({
      diet: c.diet, exclude_allergens: c.exclude_allergens, max_total: c.max_total, max_eta_minutes: c.max_eta_minutes,
    });
    const confirmation = createConfirmation(db, user.id, cartHash(user, cart), constraints, false);
    const reasons = secondConfirmationReasons(user, cart.total);
    return {
      confirmation_id: confirmation.id,
      expires_at: new Date(confirmation.expiresAt).toISOString(),
      restaurant: cart.restaurant!,
      items: cart.items,
      total: cart.total,
      eta_minutes: cart.eta_minutes!,
      delivery_address: `${user.address}, ${user.city}`,
      requires_second_confirmation: reasons.length > 0,
      second_confirmation_reasons: reasons,
      next_step: "Show this to the user. Call place_order with confirmation_id only after they explicitly say yes.",
    };
  });
}

/**
 * The only way an order is created. Requires a live confirmation id issued to this user for this exact cart.
 * Large or over-budget orders consume the first id and hand back a second one, so the user is asked twice.
 */
export function placeOrder(db: DB, user: User, confirmationId: string) {
  const outcome = transaction(db, () => {
    const row = db.prepare("SELECT * FROM confirmations WHERE id = ? AND user_id = ?").get(String(confirmationId), user.id) as any;
    if (!row) throw new AppError("INVALID_CONFIRMATION", "unknown confirmation id; call preview_order first", 409);
    if (row.used_at) throw new AppError("INVALID_CONFIRMATION", "this confirmation id was already used or replaced", 409);
    if (row.expires_at < Date.now()) throw new AppError("CONFIRMATION_EXPIRED", "confirmation expired; call preview_order again", 409);

    const cart = checkedCart(db, user, JSON.parse(row.constraints));
    if (cartHash(user, cart) !== row.cart_hash)
      throw new AppError("CART_CHANGED", "the cart or address changed after the preview; call preview_order again", 409);

    const reasons = secondConfirmationReasons(user, cart.total);
    if (reasons.length && !row.acknowledged) {
      return { second: createConfirmation(db, user.id, row.cart_hash, row.constraints, true), reasons };
    }

    db.prepare("UPDATE confirmations SET used_at = ? WHERE id = ?").run(Date.now(), row.id);
    const id = newId("ord");
    const now = Date.now();
    db.prepare("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(
      id, user.id, cart.restaurant!.id, cart.restaurant!.name, JSON.stringify(cart.items), cart.total,
      `${user.address}, ${user.city}`, "PLACED", cart.eta_minutes, now, now + config.simStepMs);
    clearCart(db, user);
    return { orderId: id };
  });

  if ("second" in outcome) {
    // Thrown after commit so the replacement id survives.
    throw new AppError("SECOND_CONFIRMATION_REQUIRED",
      `Not placed yet. ${outcome.reasons!.join(" and ")}. Ask the user to confirm again, then call place_order with the new confirmation_id.`,
      409, { confirmation_id: outcome.second!.id, reasons: outcome.reasons });
  }
  const order = getOrder(db, user, outcome.orderId!);
  orderEvents.emit("status", { userId: user.id, order });
  return order;
}

const toOrder = (row: any) => ({
  order_id: row.id as string,
  restaurant: { id: row.restaurant_id as string, name: row.restaurant_name as string },
  items: JSON.parse(row.items) as ReturnType<typeof viewCart>["items"],
  total: row.total as number,
  delivery_address: row.address as string,
  status: row.status as (typeof STATUSES)[number],
  eta_minutes: row.eta_minutes as number,
  placed_at: new Date(row.created_at).toISOString(),
  can_cancel: CANCELLABLE.includes(row.status),
});

export function getOrder(db: DB, user: User, orderId: string) {
  const row = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").get(orderId, user.id);
  if (!row) throw new AppError("NOT_FOUND", `no order ${orderId}`, 404);
  return toOrder(row);
}

export function listOrders(db: DB, user: User, limit = 10) {
  return db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?").all(user.id, limit).map(toOrder);
}

export function cancelOrder(db: DB, user: User, orderId: string) {
  const order = transaction(db, () => {
    const current = getOrder(db, user, orderId);
    if (!current.can_cancel) throw new AppError("NOT_CANCELLABLE", `order is ${current.status} and can no longer be cancelled`, 409);
    db.prepare("UPDATE orders SET status = 'CANCELLED', next_step_at = NULL WHERE id = ?").run(orderId);
    return getOrder(db, user, orderId);
  });
  orderEvents.emit("status", { userId: user.id, order });
  return order;
}

/** Order-status simulator: moves every due order one step along the lifecycle. State lives in the database. */
export function advanceOrders(db: DB, now = Date.now()): void {
  const due = db.prepare("SELECT * FROM orders WHERE next_step_at IS NOT NULL AND next_step_at <= ?").all(now) as any[];
  for (const row of due) {
    const status = FLOW[FLOW.indexOf(row.status) + 1];
    db.prepare("UPDATE orders SET status = ?, next_step_at = ? WHERE id = ?")
      .run(status, status === "DELIVERED" ? null : now + config.simStepMs, row.id);
    orderEvents.emit("status", { userId: row.user_id, order: toOrder({ ...row, status }) });
  }
}

export function startSimulator(db: DB): () => void {
  const timer = setInterval(() => advanceOrders(db), Math.min(1000, config.simStepMs));
  (timer as any).unref();
  return () => clearInterval(timer);
}
