import type { DB } from "../db.ts";
import type { User } from "../auth.ts";
import { DIETS } from "../safety.ts";
import { menu, search } from "../commerce/catalog.ts";
import { addToCart, MAX_QUANTITY, viewCart } from "../commerce/cart.ts";
import { cancelOrder, getOrder, listOrders, placeOrder, previewOrder, STATUSES } from "../commerce/orders.ts";
import type { Schema } from "./schema.ts";

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  outputSchema: Schema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: false };
  run(db: DB, user: User, args: any): unknown;
}

const str = (description: string): Schema => ({ type: "string", maxLength: 120, description });
const int = (description: string, minimum = 0, maximum = 100_000): Schema => ({ type: "integer", minimum, maximum, description });
const num = (description: string, minimum = 0, maximum = 100_000): Schema => ({ type: "number", minimum, maximum, description });
const bool = (description: string): Schema => ({ type: "boolean", description });
const input = (properties: Record<string, Schema>, required: string[] = []): Schema =>
  ({ type: "object", properties, required, additionalProperties: false });

// Output schemas. `any*` types stay open so adding a response field is not a breaking change.
const S: Schema = { type: "string" };
const N: Schema = { type: "number" };
const B: Schema = { type: "boolean" };
const obj = (properties: Record<string, Schema>): Schema => ({ type: "object", properties, required: Object.keys(properties) });
const list = (items: Schema): Schema => ({ type: "array", items });
const strings = list(S);

const dishOut = obj({
  id: S, name: S, veg_type: S, jain_friendly: B, spice_level: N, allergens: strings, price: N, rating: N, eta_minutes: N,
});
const lineOut = obj({ dish_id: S, name: S, quantity: N, unit_price: N, line_total: N, allergens: strings });
const restaurantRef = obj({ id: S, name: S });
const cartOut = obj({
  restaurant: { type: ["object", "null"] }, items: list(lineOut), total: N,
  eta_minutes: { type: ["number", "null"] }, warnings: strings, budget: { type: ["number", "null"] },
});
const orderOut = obj({
  order_id: S, restaurant: restaurantRef, items: list(lineOut), total: N, delivery_address: S,
  status: { type: "string", enum: STATUSES }, eta_minutes: N, placed_at: S, can_cancel: B,
});

/** Constraints the user stated in conversation. Enforced by the server; they can only narrow the profile. */
const constraints = {
  diet: { type: "string", enum: DIETS, description: "Stricter diet the user asked for" } as Schema,
  exclude_allergens: { type: "array", maxItems: 20, items: str("allergen"), description: "Extra allergens to exclude, e.g. peanut, dairy, soy" } as Schema,
};
const limits = {
  max_total: num("Largest cart total in rupees the user allows"),
  max_eta_minutes: int("Latest acceptable delivery time in minutes"),
};

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false as const };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false as const };
const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false as const };

export const TOOLS: Tool[] = [
  {
    name: "search_restaurants",
    title: "Search restaurants",
    description: "Open restaurants in the user's city with matching dishes. Results already exclude dishes that break the user's diet or allergies.",
    inputSchema: input({
      query: str("A dish name such as 'paneer biryani', or a restaurant or cuisine name"),
      restaurant: str("Only restaurants whose name contains this"),
      cuisine: str("e.g. South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts, Seafood"),
      exclude_cuisine: str("Cuisine to leave out, e.g. Desserts for a main meal"),
      veg_only: bool("Vegetarian dishes only"),
      max_price: num("Highest price of one dish in rupees"),
      min_rating: num("Lowest restaurant rating", 0, 5),
      min_spice: int("Lowest spice level", 0, 5),
      max_spice: int("Highest spice level", 0, 5),
      sort_by: { type: "string", enum: ["rating", "price", "eta"] },
      limit: int("Restaurants to return", 1, 20),
      dishes_per_restaurant: int("Dishes to show per restaurant", 1, 10),
      ...constraints, ...limits,
    }),
    outputSchema: obj({
      city: S, applied: obj({ diet: S, excluded_allergens: strings }), total_restaurants: N, dishes_hidden_for_safety: N,
      restaurants: list(obj({
        id: S, name: S, cuisine: S, rating: N, distance_km: N, travel_minutes: N, matching_dishes: N, dishes: list(dishOut),
      })),
    }),
    annotations: read,
    run: (db, user, args) => search(db, user, args),
  },
  {
    name: "get_menu",
    title: "Get menu",
    description: "Menu of one restaurant. Shows dishes safe for this user; set include_blocked to see why others are not allowed.",
    inputSchema: input({ restaurant_id: str("e.g. R001"), include_blocked: bool("Also list unsafe dishes, marked not orderable"), ...constraints }, ["restaurant_id"]),
    outputSchema: obj({
      restaurant: obj({
        id: S, name: S, city: S, cuisine: S, rating: N, accepting_orders: B, delivers_to_you: B, distance_km: N, travel_minutes: N,
      }),
      hidden_for_safety: N,
      dishes: list(obj({ ...dishOut.properties!, orderable: B, blocked_reasons: strings })),
    }),
    annotations: read,
    run: (db, user, args) => menu(db, user, args.restaurant_id, args),
  },
  {
    name: "add_to_cart",
    title: "Add to cart",
    description: "Add a dish, or with mode 'set' change its quantity (0 removes it). A cart holds one restaurant. Rejects unsafe dishes and closed restaurants.",
    inputSchema: input({
      dish_id: str("e.g. D0001"),
      quantity: int("Default 1", 0, MAX_QUANTITY),
      mode: { type: "string", enum: ["add", "set"], description: "Default add" },
      replace_cart: bool("Empty a cart from another restaurant first"),
      ...constraints, max_total: limits.max_total,
    }, ["dish_id"]),
    outputSchema: cartOut,
    annotations: write,
    run: (db, user, args) => addToCart(db, user, args),
  },
  {
    name: "view_cart",
    title: "View cart",
    description: "Current cart with total, delivery ETA and warnings.",
    inputSchema: input({}),
    outputSchema: cartOut,
    annotations: read,
    run: (db, user) => viewCart(db, user),
  },
  {
    name: "preview_order",
    title: "Preview order",
    description: "Validate the cart and get a confirmation_id (valid 5 minutes). Show the preview to the user and wait for an explicit yes.",
    inputSchema: input({ ...constraints, ...limits }),
    outputSchema: obj({
      confirmation_id: S, expires_at: S, restaurant: restaurantRef, items: list(lineOut), total: N, eta_minutes: N,
      delivery_address: S, requires_second_confirmation: B, second_confirmation_reasons: strings, next_step: S,
    }),
    annotations: write,
    run: (db, user, args) => previewOrder(db, user, args),
  },
  {
    name: "place_order",
    title: "Place order",
    description: "Place the previewed order. Call only after the user explicitly agreed to that preview. Orders above ₹2000 or above the user's budget return SECOND_CONFIRMATION_REQUIRED with a new id: ask the user again before using it.",
    inputSchema: input({ confirmation_id: str("From preview_order") }, ["confirmation_id"]),
    outputSchema: orderOut,
    annotations: destructive,
    run: (db, user, args) => placeOrder(db, user, args.confirmation_id),
  },
  {
    name: "track_order",
    title: "Track order",
    description: "Status of one order, or the user's recent orders when order_id is omitted.",
    inputSchema: input({ order_id: str("From place_order") }),
    outputSchema: obj({ orders: list(orderOut) }),
    annotations: read,
    run: (db, user, args) => ({ orders: args.order_id ? [getOrder(db, user, args.order_id)] : listOrders(db, user, 5) }),
  },
  {
    name: "cancel_order",
    title: "Cancel order",
    description: "Cancel an order that is still PLACED or ACCEPTED. Only when the user asks.",
    inputSchema: input({ order_id: str("Order to cancel") }, ["order_id"]),
    outputSchema: orderOut,
    annotations: destructive,
    run: (db, user, args) => cancelOrder(db, user, args.order_id),
  },
];
