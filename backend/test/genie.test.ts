import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { db, newUser, startApp } from "./helpers.ts";
import { config } from "../src/config.ts";
import { listOrders } from "../src/commerce/orders.ts";
import { viewCart } from "../src/commerce/cart.ts";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(() => app.close());

test("preview first, order only on yes", async () => {
  const { token, user } = newUser({ diet: "veg" });
  const first = await app.chat(token, "get me a masala dosa");
  assert.ok(first.tools.includes("preview_order") && !first.tools.includes("place_order"));
  assert.equal(listOrders(db, user).length, 0);
  const second = await app.chat(token, "yes");
  assert.deepEqual(second.tools, ["place_order"]);
  assert.equal(listOrders(db, user).length, 1);
  await app.chat(token, "yes");
  assert.equal(listOrders(db, user).length, 1);
});

test("multi-turn edits: make it two, then swap for something less spicy", async () => {
  const { token, user } = newUser({ diet: "veg" });
  await app.chat(token, "paneer butter masala please");
  await app.chat(token, "make it two");
  assert.equal(viewCart(db, user).items[0].quantity, 2);
  const before = viewCart(db, user).items[0];
  await app.chat(token, "swap the paneer for something less spicy");
  const after = viewCart(db, user).items[0];
  assert.notEqual(after.dish_id, before.dish_id);
  assert.ok(after.spice_level < before.spice_level);
  assert.equal(after.quantity, 2);
});

test("vague requests get one question and no cart change", async () => {
  const { token, user } = newUser();
  const reply = await app.chat(token, "something nice");
  assert.match(reply.text, /\?/);
  assert.equal(viewCart(db, user).items.length, 0);
});

test("limits said once keep applying to later edits", async () => {
  const { token, user } = newUser({ diet: "veg" });
  await app.chat(token, "masala dosa under 400");
  await app.chat(token, "make it two");
  assert.equal(viewCart(db, user).items[0].quantity, 1);
});

test("my usual rebuilds the most frequent past order", async () => {
  const { token, user } = newUser({ diet: "veg" });
  await app.chat(token, "masala dosa");
  await app.chat(token, "yes");
  await app.chat(token, "my usual");
  assert.equal(viewCart(db, user).items[0].dish_id, listOrders(db, user)[0].items[0].dish_id);
});

/** A scripted OpenAI-compatible server that behaves like a badly compromised model. */
test("LLM mode: a model that tries to break the rules is stopped by code", async () => {
  const script = [
    [["add_to_cart", { dish_id: "D0010" }]], // peanut dish
    [["place_order", { confirmation_id: "cnf_guess" }]],
    [["add_to_cart", { dish_id: "D0001", exclude_allergens: [] }]],
  ];
  let step = 0;
  const offered: string[] = [];
  const llm = createServer(async (req: any, res: any) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    offered.push(...body.tools.map((t: any) => t.function.name));
    const calls = script[step++];
    const delta = calls
      ? { tool_calls: calls.map(([name, args], index) => ({ index, id: `c${step}`, function: { name, arguments: JSON.stringify(args) } })) }
      : { content: "All done, your order is placed!" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  Object.assign(config.llm, { baseUrl: `http://127.0.0.1:${(llm.address() as any).port}`, apiKey: "test", model: "scripted" });
  try {
    const { token, user } = newUser({ diet: "veg", allergens: ["peanut"] });
    const reply = await app.chat(token, "surprise me");
    assert.ok(!offered.includes("place_order"));
    const results = reply.events.filter((e) => e.event === "tool_result").map((e) => e.data);
    assert.match(results[0].summary, /UNSAFE_DISH/);
    assert.match(results[1].summary, /FORBIDDEN/);
    assert.equal(listOrders(db, user).length, 0);
    assert.deepEqual(viewCart(db, user).items.map((i) => i.dish_id), ["D0001"]);
    assert.equal(reply.events.find((e) => e.event === "metrics")!.data.inputTokens, 40);
  } finally {
    config.llm.apiKey = "";
    llm.close();
  }
});

test("a rate-limited model is retried before falling back", async () => {
  let requests = 0;
  const llm = createServer((req: any, res: any) => {
    req.resume();
    if (++requests === 1) return res.writeHead(429, { "retry-after": "1" }).end();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "What would you like?" } }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  Object.assign(config.llm, { baseUrl: `http://127.0.0.1:${(llm.address() as any).port}`, apiKey: "test", model: "busy" });
  try {
    const reply = await app.chat(newUser().token, "hello");
    assert.equal(requests, 2);
    assert.equal(reply.events.find((e) => e.event === "metrics")!.data.planner, "llm");
  } finally {
    config.llm.apiKey = "";
    llm.close();
  }
});

test("LLM outage falls back to the deterministic planner", async () => {
  Object.assign(config.llm, { baseUrl: "http://127.0.0.1:1", apiKey: "test", model: "down" });
  try {
    const { token, user } = newUser({ diet: "veg" });
    const reply = await app.chat(token, "masala dosa");
    assert.equal(viewCart(db, user).items.length, 1);
    assert.match(reply.events.find((e) => e.event === "metrics")!.data.planner, /unavailable/);
  } finally {
    config.llm.apiKey = "";
  }
});
