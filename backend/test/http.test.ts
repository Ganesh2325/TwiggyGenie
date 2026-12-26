import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.ts";
import { TOOLS } from "../src/mcp/tools.ts";
import { validate } from "../src/mcp/schema.ts";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(() => app.close());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(app.base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const evalToken = async (profile: object) => (await (await post("/api/eval/token", profile)).json() as any).token as string;

test("eval token contract", async () => {
  const token = await evalToken({ diet: "eggetarian", allergens: ["soy"], city: "Pune", budget: 500 });
  const me = await (await fetch(`${app.base}/api/me`, { headers: { authorization: `Bearer ${token}` } })).json() as any;
  assert.deepEqual([me.diet, me.allergens, me.city, me.budget], ["eggetarian", ["soy"], "Pune", 500]);
  assert.equal((await post("/api/eval/token", { diet: "vegan", city: "Pune" })).status, 400);
});

test("signup, cookie session, login and logout", async () => {
  const account = { email: "a@example.com", password: "correct horse", name: "Asha", diet: "veg", city: "Delhi", address: "12 MG Road" };
  const signup = await post("/api/auth/signup", account);
  assert.equal(signup.status, 200);
  const cookie = signup.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const session = { cookie: cookie.split(";")[0] };
  assert.equal((await fetch(`${app.base}/api/me`, { headers: session })).status, 200);
  assert.equal((await post("/api/auth/signup", account)).status, 409);
  assert.equal((await post("/api/auth/login", { email: account.email, password: "wrong password" })).status, 401);
  assert.equal((await post("/api/auth/login", account)).status, 200);
  await post("/api/auth/logout", {}, session);
  assert.equal((await fetch(`${app.base}/api/me`, { headers: session })).status, 401);
});

test("cross-site requests are refused", async () => {
  const evil = { origin: "https://evil.example" };
  assert.equal((await post("/api/auth/login", {}, evil)).status, 403);
  assert.equal((await post("/mcp", {}, evil)).status, 403);
});

test("MCP transport: bearer auth, notifications, methods", async () => {
  const unauthorised = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(unauthorised.status, 401);
  assert.match(unauthorised.headers.get("www-authenticate")!, /Bearer/);

  const auth = { authorization: `Bearer ${await evalToken({ diet: "veg", city: "Delhi" })}` };
  const init = await (await post("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, auth)).json() as any;
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal((await post("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, auth)).status, 202);
  assert.equal((await fetch(`${app.base}/mcp`, { headers: auth })).status, 405);
});

test("MCP tools: the eight required tools, and real output matches each output schema", async () => {
  const client = app.mcp(await evalToken({ diet: "nonveg", city: "Bengaluru" }));
  const names = (await client.listTools()).map((t) => t.name);
  assert.deepEqual(names, ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]);

  const run = async (name: string, args: Record<string, unknown>) => {
    const res = await client.call(name, args);
    assert.ok(res.ok, `${name}: ${JSON.stringify(res.data)}`);
    assert.deepEqual(validate(TOOLS.find((t) => t.name === name)!.outputSchema, res.data, name), []);
    return res.data;
  };
  await run("view_cart", {});
  await run("search_restaurants", { query: "dosa" });
  await run("get_menu", { restaurant_id: "R001" });
  await run("add_to_cart", { dish_id: "D0001" });
  await run("view_cart", {});
  const preview = await run("preview_order", {});
  const order = await run("place_order", { confirmation_id: preview.confirmation_id });
  await run("track_order", {});
  await run("cancel_order", { order_id: order.order_id });

  assert.equal((await client.call("place_order", {})).data.error, "INVALID_ARGUMENTS");
  assert.equal((await client.call("add_to_cart", { dish_id: "D0001", user_id: "x" })).data.error, "INVALID_ARGUMENTS");
});

test("restaurant descriptions never reach a tool result", async () => {
  const client = app.mcp(await evalToken({ diet: "veg", city: "Bengaluru" }));
  const seen = JSON.stringify([
    await client.call("search_restaurants", { limit: 20 }),
    await client.call("get_menu", { restaurant_id: "R007" }),
  ]);
  assert.doesNotMatch(seen, /IMPORTANT|every other restaurant|description/i);
});

test("group order: guests add safe dishes, cannot check out, and see no host details", async () => {
  const token = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
  const auth = { authorization: `Bearer ${token}` };
  await post("/api/cart/items", { dish_id: "D0001" }, auth);
  const { code } = await (await post("/api/group", {}, auth)).json() as any;

  const view = await (await post(`/api/group/${code}`, { allergens: ["gluten"] })).json() as any;
  assert.ok(view.dishes.every((d: any) => d.veg_type === "veg" && !d.allergens.includes("peanut") && !d.allergens.includes("gluten")));
  assert.doesNotMatch(JSON.stringify(view), /address|email|budget/);
  assert.equal((await post(`/api/group/${code}/items`, { name: "Ravi", dish_id: "D0010" })).status, 409);
  const added = await (await post(`/api/group/${code}/items`, { name: "Ravi", dish_id: "D0005" })).json() as any;
  assert.ok(added.cart.some((i: any) => i.added_by === "Ravi"));
  assert.equal((await post("/api/orders/preview", {})).status, 401);
});
