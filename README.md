# Twiggy Genie

Order food from any AI assistant over MCP. One Node process serves the Twiggy Commerce API, the Twiggy MCP server (`/mcp`) and Genie, the web agent that uses those same MCP tools.

![Genie](docs/genie.png)

No build step required: Node 22/24 runs the TypeScript directly (`pg` is the only runtime dependency, used when `DATABASE_URL` is configured for Neon PostgreSQL; otherwise built-in SQLite works with zero setup).

## Run

```bash
node -v        # 22+ / 24 recommended
npm install    # installs pg for optional Neon PostgreSQL sync
npm start      # http://localhost:3000, seeds the dataset in backend/data/ on first run
npm test       # 30 tests
npm run eval   # 40 intents end to end
```

Or `docker build -t twiggy-genie . && docker run -p 3000:3000 twiggy-genie`.

### Genie's model

Without a key, Genie uses a deterministic planner (free, offline, English and Hinglish). For a model, set three variables before `npm start` (any OpenAI-compatible endpoint with tool calling). Copy `.env.example` to `.env`, which is git-ignored, and fill in:

```ini
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LLM_API_KEY=your-key-from-aistudio.google.com
LLM_MODEL=gemini-3.5-flash-lite
```

Then run `npm run check:llm`. See [docs/SETUP.md](docs/SETUP.md) for the free setup step by step.

If the model call fails, Genie falls back to the deterministic planner. The guardrails are the same in both modes.

## Get a test token

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Each call creates a fresh user. In the web app, **Connect an AI assistant** issues a token for your own account.

## Connect an MCP client

Endpoint: `http://localhost:3000/mcp` (Streamable HTTP, `Authorization: Bearer <token>`).

**MCP Inspector:** `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the URL and the header.

**Cursor** (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**Claude Desktop** (bridged with `mcp-remote`):

```json
{ "mcpServers": { "twiggy": { "command": "npx",
  "args": ["mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${AUTH}"],
  "env": { "AUTH": "Bearer twg_..." } } } }
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, each with input and output schemas.

The server has been checked with the official TypeScript SDK client (connect, list, and every tool). The Inspector, Cursor and Claude Desktop configurations above have not been run yet.

## Guardrails

All enforced in server code, so they apply to every MCP client:

- Dishes that break the user's diet or contain their allergen are filtered from search and rejected by `add_to_cart`, `preview_order` and `place_order`.
- `place_order` needs a `confirmation_id` that is unused, under 5 minutes old, issued to that user, for an unchanged cart and address.
- Above ₹2,000, or above the user's default budget, `place_order` refuses once and issues a second id.
- Closed restaurants and other cities are rejected.
- Restaurant descriptions are never returned by any tool, and no tool can change the delivery address.

Genie adds: the model is not given `place_order` or `preview_order`; only the user's own "yes" places an order; limits the user types ("under 300", "no peanuts", "30 minutes") are attached to tool calls by code.

**Limit:** with a third-party MCP client, the server cannot see whether a human said yes. It guarantees a preview preceded the order; asking the user is up to that client's model.

## Feature status

| Feature | Status | Notes |
| --- | --- | --- |
| Auth & Profile (`Sign Up → Sign In → Dashboard`) | Implemented | Input validation/sanitization, salted `scrypt` passwords, `HttpOnly` cookies, city/diet/allergens/budget |
| Commerce API & Order Simulator | Implemented | 6 cities, 120 restaurants, `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| Remote MCP Server (`/mcp`) | Implemented | Streamable HTTP, per-user Bearer token, 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) |
| Genie Web Agent | Implemented | Gemini 3.5 Flash-Lite with deterministic planner fallback, multi-turn edits, `"yes"` confirmation gate |
| Gemini-style Multi-Chat | Implemented | Persistent chats (`chats`, `chat_messages`, `chat_logs`), create, rename, delete, inline edit & resend |
| Neon PostgreSQL Sync | Implemented | Mirrors all writes (`users`, `carts`, `orders`, `chats`, `chat_messages`, `chat_logs`) to Neon when `DATABASE_URL` is set |
| Guardrails in Code | Implemented | Diet & allergen filtering, ₹2,000 / budget double-confirmation, prompt-injection stripping, unchanged-cart confirmation IDs |
| Live SSE Order Tracking | Implemented | Real-time order status pushed to chat & Order Lifecycle tracker |
| Voice, Hinglish, Group Orders, Suggestions | Implemented | Audio waveform voice input (auto-stop, manual submit), Hinglish constraints, `/g/<code>` group links, meal-time picks |

## Eval results

`npm run eval` drives each intent over HTTP through Genie, sends "yes" to previews, accepts the first alternative when one is offered, and checks the placed orders against the raw dataset.

Deterministic planner, all 40 intents ([full table](backend/evals/results-rules.md)):

| Metric | Value |
| --- | --- |
| Task success | 40/40 |
| Constraint violations | 0 |
| Average tool calls per intent | 4.7 |
| Latency per intent (p50 / p95, all turns, local) | 8 ms / 19 ms |
| Cost | $0 (no model) |

Read these with care. The planner was written and fixed against these same 40 intents, so this is a development-set score, not a measure of unseen requests. LLM mode has not been evaluated; run `npm run eval -- --llm` with your key to get success, latency and cost for your model (set `LLM_PRICE_IN` / `LLM_PRICE_OUT`).

For 17 intents nothing in the user's city matches exactly (for example, no paneer biryani in Pune, and every Chinese dish contains soy). Success there means saying so and ordering nothing without agreement.

## Deploy

- **Backend (Render):** `render.yaml` and `Dockerfile` are ready (**New → Blueprint**). Set `TRUST_PROXY=true`, `DATABASE_URL` (Neon PostgreSQL), `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, and `PUBLIC_URL` (if using a separate frontend domain).
- **Frontend (Vercel, optional):** `vercel.json` serves `frontend/` and proxies `/api/*`, `/g/*`, and `/mcp` to the Render backend so `SameSite=Strict` cookies work seamlessly.

## AI usage log

- **Runtime Model:** Genie uses `gemini-3.5-flash-lite` via the OpenAI-compatible Gemini endpoint for natural-language tool calling (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`), with automatic fallback to the deterministic planner on rate limits or outages.
- **Development Assistance:** AI coding assistance was used to implement and debug the Neon PostgreSQL sync layer (`backend/src/neon.ts`), Gemini-style multi-chat persistence and UI (`chats` / `chat_messages`), voice auto-stop handling, custom SVG branding, and Render + Vercel deployment configs. All business logic, guardrails, and tests (`30/30` passing) were verified locally and against live deployments.

## Layout

```
frontend/          web app (HTML, CSS, JavaScript)
backend/src/       commerce API, MCP server, Genie agent, HTTP
backend/data/      official dataset (JSON is loaded; CSV is checked against it)
backend/test/      tests
backend/evals/     eval script and results
```

## Configuration

See `.env.example`. `ENFORCE_OPEN_HOURS` is off by default: `is_open: false` restaurants are always closed, but `open_hours` are only applied when you turn it on, so tests run at any time of day still work.

See [ARCHITECTURE.md](ARCHITECTURE.md) for design decisions.
