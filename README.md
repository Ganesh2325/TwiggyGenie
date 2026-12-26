# Twiggy Genie

Order food from any AI assistant over MCP. One Node process serves the Twiggy Commerce API, the Twiggy MCP server (`/mcp`) and Genie, the web agent that uses those same MCP tools.

![Genie](docs/genie.png)

No runtime dependencies: Node 24 runs the TypeScript directly, with built-in SQLite and HTTP. There is nothing to install or build.

## Run

```bash
node -v        # 24 or newer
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

## Features

- Sign up and log in; profile with address, diet, allergies and budget
- Search by cuisine, veg, price, rating, spice and delivery ETA
- Order lifecycle `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, pushed into the chat over SSE
- Streaming chat with an expandable tool-call trace and a live cart
- "My usual" from past orders
- Voice in and out (browser Web Speech API; Chrome and Edge)
- Hinglish ("2 dosa chahiye 500 ke andar")
- Group orders: friends add dishes from a shared link, filtered by the host's and their own restrictions
- Suggestions by time of day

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

`render.yaml` and the `Dockerfile` are ready: on Render choose **New → Blueprint** and pick this repo. Set `TRUST_PROXY=true` behind a proxy. Use a persistent disk at `/app/var` if orders must survive redeploys.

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
