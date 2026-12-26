# Architecture

```
 Claude / Cursor / Inspector          Browser (Vercel / Render)
            │  bearer token                  │  session cookie
            │                                ▼
            │                        /api/chat  Genie ──► Gemini 3.5 Flash-Lite
            │                                │            or deterministic planner
            ▼            JSON-RPC over HTTP  │
          /mcp  ◄────────────────────────────┘
            │
            ▼
   Commerce layer: catalog · cart · orders · simulator  ◄── /api/*
            │            (safety.ts: diet and allergens)
            ▼
   SQLite (in-process) ──► Neon PostgreSQL (async write mirror via DATABASE_URL)
```

| Path | Role |
| --- | --- |
| `frontend/` | Sign Up/Sign In, multi-chat sidebar, live cart, voice, group-order pages |
| `backend/src/db.ts` | SQLite schema, dataset seeding, chat & message persistence helpers |
| `backend/src/neon.ts` | Neon PostgreSQL schema, startup hydration, serialized write mirroring |
| `backend/src/safety.ts` | Diet, allergen and untrusted-text rules |
| `backend/src/commerce/` | Search, menus, cart, preview and place, lifecycle, group links |
| `backend/src/mcp/` | Tool schemas and the Streamable HTTP server |
| `backend/src/agent/` | Genie: turn loop, limit extraction, LLM loop, rule planner |
| `backend/src/http/` | REST API, auth boundary, SSE, static files |

## Data model

| Table | Purpose |
| --- | --- |
| `restaurants`, `dishes` | Seeded catalog across 6 cities (120 restaurants, menus, allergens, prep times) |
| `users`, `tokens` | User accounts (salted `scrypt` hashes), dietary/allergen profiles, SHA-256 session/MCP tokens |
| `carts`, `cart_items` | Single-restaurant cart per user, including group-order `added_by` attribution |
| `confirmations`, `orders` | Unchanged-cart confirmation IDs (5 min TTL) and order lifecycle state |
| `group_links` | Shareable `/g/<code>` group-order invites (1 hour TTL) |
| `chats`, `chat_messages`, `chat_logs` | Multi-chat threads, editable user/bot messages, and prompt audit logs |

## Choices and trade-offs

**Minimal dependencies.** Node runs the TypeScript directly (`--disable-warning=ExperimentalWarning`), with `pg` as the only runtime dependency for optional Neon PostgreSQL persistence. The MCP transport (`backend/src/mcp/server.ts`) and JSON Schema validator are implemented directly for the stateless subset (`initialize`, `ping`, `tools/list`, `tools/call`).

**SQLite read cache + Neon PostgreSQL write mirror.** Commerce queries stay synchronous against local SQLite (keeping tests and read latency fast), while `backend/src/neon.ts` hydrates state on startup and mirrors every `INSERT`/`UPDATE`/`DELETE` in order to Neon PostgreSQL when `DATABASE_URL` is set. Trade-off: state survives container restarts on Render, though horizontal multi-instance scaling would require moving all reads to Postgres directly.

**Commerce and MCP in one process.** MCP tools call the commerce functions directly. Genie still goes through `/mcp` over HTTP with the user's token, so it has no private path.

**Stored hashes.** Login tokens are kept as SHA-256 hashes, passwords as salted scrypt.

## Why the confirmation id lives in code

A prompt that says "ask before ordering" can be talked around by the user, by injected text or by a weak model. So `place_order` takes only an id that the server generated in `preview_order`, stored with the user, a hash of the cart lines, prices and address, and a 5 minute expiry. Placing runs in one transaction that rechecks ownership, expiry, single use, the hash, open status and safety. A new preview cancels older ids.

In Genie the id never reaches the model: the app holds it and uses it when the user's message is nothing but agreement ("yes", "haan kar do"). "Yes, but make it two" is treated as an edit.

The id proves a preview happened. It cannot prove a human read it when a third-party client drives the tools; MCP elicitation could, where clients support it.

## How Genie decides to ask or act

It acts when the request names a dish, cuisine, restaurant, meal or concrete limit: the preview and the "yes" make a wrong guess cheap. It asks one question when it names none of these ("something nice"), or an edit has nothing to apply to ("make it two" with an empty cart). The rule planner implements this literally; the model is told the same rule.

When the request cannot be met safely, Genie says why and offers up to three alternatives without adding any. Spice level is a preference and may be relaxed with a note; diet, allergens, price and time limits are never relaxed.

## Guardrail layers

1. Profile restrictions apply in the commerce layer. Per-request `diet` and `exclude_allergens` can only tighten them.
2. Genie extracts limits from the user's words and overwrites the model's arguments with them.
3. Allergens match dataset tags and, as a backstop, dish names (a "Paneer" dish counts as dairy even if untagged).
4. Restaurant `description` is never sent to a model. Names and cuisines are cut at instruction-like phrases.

## Eval failures and what changed

The first eval run scored 37/40.

- **#15 and #22, "chicken biryani for two":** Genie put a different dish in the cart. Search split the query across dish and restaurant name, so "chicken biryani" matched a chicken roll sold by *Biryani Express*. A query now has to match either the dish name or the place name as a whole, and "from X" uses a separate `restaurant` filter.
- **#6, "order from Spice House 7":** no such restaurant exists (Spice House 64 and 94 do). The agent correctly said so; the eval wrongly expected an order. The check now treats an unknown restaurant as infeasible.

## Known limits

- The rule planner understands ordering phrasing, not open conversation.
- Genie conversation state is in memory and is lost on restart; users, carts and orders persist.
- Delivery time is straight-line distance × 1.3 at 25 km/h plus the slowest dish's prep time. No traffic.
- No payments, delivery fees or taxes: the dataset has none.
- `/api/eval/token` is unauthenticated because the grading contract requires it. It is rate limited and can be disabled with `EVAL_TOKEN_ENABLED=false`.
