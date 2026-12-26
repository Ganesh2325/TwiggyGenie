import { test } from "node:test";
import assert from "node:assert/strict";
import { db, newUser } from "./helpers.ts";
import { addToCart, viewCart } from "../src/commerce/cart.ts";
import { advanceOrders, cancelOrder, getOrder, placeOrder, previewOrder } from "../src/commerce/orders.ts";
import { search } from "../src/commerce/catalog.ts";
import { updateProfile } from "../src/auth.ts";
import { readFileSync } from "node:fs";

// R001 (Bengaluru, open): D0001 ₹343, D0010 has peanut. R013 (Bengaluru) is closed.
const code = (c: string) => (e: any) => e.code === c;

test("dataset is seeded with its ids", () => {
  assert.equal((db.prepare("SELECT COUNT(*) n FROM restaurants").get() as any).n, 120);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM dishes").get() as any).n, 3000);
});

test("the CSV and JSON copies of the official dataset agree", () => {
  const read = (file: string) => readFileSync(new URL(`../data/${file}`, import.meta.url), "utf8");
  const parseCsv = (text: string) => {
    const rows = text.trim().split(/\r?\n/).map((line) =>
      [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map((m) => m[1].replace(/^"|"$/g, "").replaceAll('""', '"')));
    return rows.slice(1).map((row) => Object.fromEntries(rows[0].map((key, i) => [key, row[i]])));
  };
  for (const name of ["restaurants", "dishes"]) {
    const json = JSON.parse(read(`${name}.json`));
    const csv = parseCsv(read(`${name}.csv`));
    assert.equal(csv.length, json.length);
    json.forEach((record: any, i: number) => {
      for (const [key, value] of Object.entries(record)) {
        const cell = csv[i][key];
        if (Array.isArray(value)) assert.equal(cell, value.join(";"), `${record.id} ${key}`);
        else if (typeof value === "boolean") assert.equal(cell.toLowerCase(), String(value), `${record.id} ${key}`);
        else if (typeof value === "number") assert.equal(Number(cell), value, `${record.id} ${key}`);
        else assert.equal(cell, value, `${record.id} ${key}`);
      }
    });
  }
});

test("search respects city, price, ETA, closed restaurants and safety", () => {
  const { user } = newUser({ diet: "veg", allergens: ["peanut"] });
  const result = search(db, user, { max_price: 200, max_eta_minutes: 40, limit: 20, dishes_per_restaurant: 10 });
  assert.ok(result.restaurants.length > 0);
  for (const r of result.restaurants) {
    assert.notEqual(r.id, "R013");
    for (const d of r.dishes) {
      assert.ok(d.price <= 200 && d.eta_minutes <= 40 && d.veg_type === "veg" && !d.allergens.includes("peanut"));
    }
  }
});

test("unsafe dishes, closed restaurants and other cities are rejected at add_to_cart", () => {
  const { user } = newUser({ diet: "veg", allergens: ["peanut"] });
  assert.throws(() => addToCart(db, user, { dish_id: "D0010" }), code("UNSAFE_DISH"));
  assert.throws(() => addToCart(db, user, { dish_id: "D0002" }), code("UNSAFE_DISH")); // chicken
  assert.throws(() => addToCart(db, user, { dish_id: "D0304" }), code("RESTAURANT_CLOSED"));
  assert.throws(() => addToCart(db, user, { dish_id: "D0026" }), code("NOT_DELIVERABLE")); // Mumbai
});

test("a cart holds one restaurant", () => {
  const { user } = newUser();
  addToCart(db, user, { dish_id: "D0001" });
  assert.throws(() => addToCart(db, user, { dish_id: "D0451" }), code("DIFFERENT_RESTAURANT"));
  assert.equal(addToCart(db, user, { dish_id: "D0451", replace_cart: true }).restaurant!.id, "R019");
});

test("place_order needs a valid, unused, unexpired confirmation for the unchanged cart", () => {
  const { user } = newUser();
  addToCart(db, user, { dish_id: "D0001" });
  assert.throws(() => placeOrder(db, user, "cnf_made_up"), code("INVALID_CONFIRMATION"));

  const stale = previewOrder(db, user);
  addToCart(db, user, { dish_id: "D0001" });
  assert.throws(() => placeOrder(db, user, stale.confirmation_id), code("CART_CHANGED"));

  const expired = previewOrder(db, user);
  db.prepare("UPDATE confirmations SET expires_at = 0 WHERE id = ?").run(expired.confirmation_id);
  assert.throws(() => placeOrder(db, user, expired.confirmation_id), code("CONFIRMATION_EXPIRED"));

  const good = previewOrder(db, user);
  assert.throws(() => placeOrder(db, newUser().user, good.confirmation_id), code("INVALID_CONFIRMATION"));
  assert.equal(placeOrder(db, user, good.confirmation_id).status, "PLACED");
  assert.throws(() => placeOrder(db, user, good.confirmation_id), code("INVALID_CONFIRMATION"));
  assert.equal(viewCart(db, user).items.length, 0);
});

test("a profile change after preview blocks the order", () => {
  const { user } = newUser();
  addToCart(db, user, { dish_id: "D0010" }); // peanut lemon rice
  const preview = previewOrder(db, user);
  const changed = updateProfile(db, user, { allergens: ["peanut"] });
  assert.throws(() => placeOrder(db, changed, preview.confirmation_id), code("UNSAFE_DISH"));
});

test("above ₹2000 or above budget needs a second confirmation id", () => {
  for (const [profile, quantity] of [[{}, 6], [{ budget: 300 }, 1]] as const) {
    const { user } = newUser(profile);
    addToCart(db, user, { dish_id: "D0001", quantity });
    const first = previewOrder(db, user);
    assert.equal(first.requires_second_confirmation, true);
    let second = "";
    assert.throws(() => placeOrder(db, user, first.confirmation_id), (e: any) => {
      second = e.details.confirmation_id;
      return e.code === "SECOND_CONFIRMATION_REQUIRED";
    });
    assert.throws(() => placeOrder(db, user, first.confirmation_id), code("INVALID_CONFIRMATION"));
    assert.equal(placeOrder(db, user, second).status, "PLACED");
  }
});

test("lifecycle, cancellation and per-user isolation", () => {
  const { user } = newUser();
  const order = () => {
    addToCart(db, user, { dish_id: "D0001" });
    return placeOrder(db, user, previewOrder(db, user).confirmation_id);
  };
  const cancelled = order();
  assert.equal(cancelOrder(db, user, cancelled.order_id).status, "CANCELLED");

  const placed = order();
  assert.throws(() => getOrder(db, newUser().user, placed.order_id), code("NOT_FOUND"));
  const seen = [placed.status as string];
  for (let i = 1; i <= 4; i++) {
    advanceOrders(db, Date.now() + i * 3_600_000);
    seen.push(getOrder(db, user, placed.order_id).status);
  }
  assert.deepEqual(seen, ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  assert.throws(() => cancelOrder(db, user, placed.order_id), code("NOT_CANCELLABLE"));
  assert.equal(getOrder(db, user, cancelled.order_id).status, "CANCELLED");
});
