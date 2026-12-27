# Twiggy Genie

**Your smart, safety-first food ordering assistant.**  
Browse restaurants like Swiggy/Zomato, or just tell **Genie AI** what you feel like eating (by typing, speaking, or in Hinglish) — and Twiggy Genie automatically checks your diet, allergies, budget, and delivery time so it **never orders the wrong or unsafe dish**.

> One Node.js process powers the **Twiggy Commerce API**, the **Twiggy MCP server (`/mcp`)** for external AI assistants (Cursor, Claude Desktop), and the **Twiggy Genie web app**.

---

## Why Twiggy Genie? (In Simple Words)

Ordering food online usually means scrolling through dozens of menus and checking ingredients yourself. With **Twiggy Genie**:

1. **Tell us your rules once:** Your city (`Bengaluru`, `Chennai`, `Delhi`, `Hyderabad`, `Mumbai`, or `Pune`), diet (`Vegetarian`, `Jain`, `Eggetarian`, `Non-vegetarian`), allergies (`peanut`, `tree nut`, `gluten`, `dairy`, `soy`, `egg`, `shellfish`), and budget.
2. **Order your way:**
   - **Browse Restaurants:** Filter by cuisine or under-30-minute delivery, open any menu, and tap **`+ ADD`**.
   - **Ask Genie AI:** Type or speak naturally — *"Order something spicy under ₹300 in 30 minutes, no peanuts"* or *"2 dosa chahiye 500 ke andar"*.
   - **Group Orders:** Share a link with friends so everyone adds their own dishes — filtered safely for **both** your rules and theirs.
3. **Zero accidental orders:** Genie always shows a clear **Order Preview** and waits for your explicit **"Yes"** / **"Confirm & Pay"** before placing anything.

---

## Visual Tour

### 1. Browse Restaurants & Live Bag
![Restaurants Storefront](docs/restaurants.jpg)

### 2. Genie AI Concierge (Multi-Chat & Voice)
![Genie AI Multi-Chat](docs/genie-chat.png)

### 3. Quick Sign Up & Dietary Profile
![Sign Up Profile](docs/signup.png)

---

## How It Works (Flowcharts)

### User Ordering Flow

```mermaid
flowchart LR
  A["1. Sign Up / Sign In"] --> B["2. Set City, Diet, Allergies & Budget"]
  B --> C{"3. Choose How to Order"}
  C -->|Browse| D["Restaurants & Menus (+ ADD)"]
  C -->|Chat / Voice| E["Genie AI Concierge"]
  D --> F["4. Slide-Over Cart"]
  E --> F
  F --> G["5. Order Preview & Confirmation"]
  G -->|"User says Yes / Confirms"| H["6. Live Order Tracking (Placed → Delivered)"]
```

### System & Safety Architecture

```mermaid
flowchart TD
  U["Web Dashboard (Vercel / Render)"] --> API["Twiggy Commerce & Chat API"]
  EXT["External AI Clients (Cursor / Claude / Inspector)"] -->|"Bearer Token"| MCP["Streamable HTTP MCP (/mcp)"]
  API -->|"Same MCP Tools"| MCP
  API --> LLM["Gemini 3.5 Flash-Lite (or Deterministic Fallback)"]
  MCP --> GUARD["Code Guardrails: Diet · Allergens · Budget · Confirmation ID"]
  GUARD --> DB[("SQLite + Neon PostgreSQL")]
```

---

## Quick Setup (Run Locally)

No build step required: Node.js runs the TypeScript directly, and `pg` is the only runtime dependency (used when `DATABASE_URL` is configured for Neon PostgreSQL; otherwise built-in SQLite works with zero setup).

```bash
node -v        # 22+ / 24 recommended
npm install    # installs pg for optional Neon PostgreSQL sync
npm start      # http://localhost:3000, seeds 120 restaurants across 6 cities on first run
npm test       # 30 automated tests
npm run eval   # 40 intents end to end
```

Or with Docker:

```bash
docker build -t twiggy-genie . && docker run -p 3000:3000 twiggy-genie
```

### Environment Configuration (`.env.example`)

Copy [`.env.example`](.env.example) to `.env` (git-ignored):

```ini
PORT=3000
DB_PATH=twiggy.db
DATABASE_URL=                          # Optional Neon PostgreSQL connection string

LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LLM_API_KEY=your-key-from-aistudio.google.com
LLM_MODEL=gemini-3.5-flash-lite
```

Run `npm run check:llm` to verify your LLM key. Without an LLM key (or if rate-limited/offline), Genie automatically falls back to its built-in deterministic planner — **all safety guardrails stay identical in both modes**. See [docs/SETUP.md](docs/SETUP.md) for the free setup walkthrough.

---

## Get a Test Token (For Automated Tests & MCP)

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

`diet` can be `veg`, `jain`, `eggetarian`, or `nonveg`. Each call creates a fresh user with that profile and returns a Bearer token usable on `/mcp`.

---

## Connect an MCP Client

**Endpoint:** `http://localhost:3000/mcp` (Streamable HTTP, `Authorization: Bearer <token>`)

- **MCP Inspector:** `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the URL and `Authorization: Bearer twg_...`.
- **Cursor** (`~/.cursor/mcp.json`):
  ```json
  { "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
  ```
- **Claude Desktop** (bridged with `mcp-remote`):
  ```json
  {
    "mcpServers": {
      "twiggy": {
        "command": "npx",
        "args": ["mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${AUTH}"],
        "env": { "AUTH": "Bearer twg_..." }
      }
    }
  }
  ```

**Exposed MCP Tools (typed input & output schemas):**  
`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

---

## Safety Guardrails (Enforced in Code, Not Just Prompts)

- **Diet & Allergen Lock:** Dishes breaking the user's diet or containing their allergens (checked via tags, synonyms, and dish names) are filtered out of search and rejected by `add_to_cart`, `preview_order`, and `place_order`.
- **Confirmation Gate:** `place_order` requires an unused, unexpired (< 5 min) `confirmation_id` issued by `preview_order` for that exact user, cart, and address.
- **High-Value Double Check:** Above ₹2,000 or above the user's budget, `place_order` refuses once and issues a second confirmation ID.
- **Closed & Out-of-City Protection:** Closed restaurants and other cities are rejected automatically.
- **Prompt Injection Defense:** Restaurant descriptions are never returned by any tool, and instruction-like text is stripped from restaurant/dish fields.

---

## Feature Status

| Feature | Status | Notes |
| --- | --- | --- |
| Auth & Profile (`Sign Up → Sign In → Dashboard`) | Implemented | Input validation/sanitization, salted `scrypt` passwords, `HttpOnly` cookies, password eye toggle |
| Swiggy/Zomato Storefront & Menu Explorer | Implemented | Search, dynamic safe cuisine filters, under-30m ETA filter, veg/non-veg indicators, `+ ADD` |
| Commerce API & Order Simulator | Implemented | 6 cities, 120 restaurants, `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| Remote MCP Server (`/mcp`) | Implemented | Streamable HTTP, per-user Bearer token, all 8 required tools |
| Genie AI Concierge | Implemented | Gemini 3.5 Flash-Lite + deterministic planner fallback, multi-turn edits, `"yes"` gate |
| Gemini-Style Multi-Chat | Implemented | Persistent `chats` & `chat_messages`, create, rename, delete, inline edit & resend |
| Neon PostgreSQL Sync | Implemented | Mirrors all writes (`users`, `carts`, `orders`, `chats`, `chat_messages`, `chat_logs`) to Neon |
| Top-Right Slide-Over Cart & Orders View | Implemented | `- 1 +` steppers, itemized bill summary, full preview/confirm checkout, live SSE tracking |
| Voice, Hinglish, Group Orders, Suggestions | Implemented | Audio waveform voice input (auto-stop, manual submit), Hinglish, `/g/<code>` group links |

---

## Eval Results

`npm run eval` drives all **40 intents** over real HTTP through Genie, sends `"yes"` to previews, accepts the first alternative when offered, and checks placed orders against the raw dataset ([full table](backend/evals/results-rules.md)):

| Metric | Value |
| --- | --- |
| Task success | 40/40 |
| Constraint violations | 0 |
| Average tool calls per intent | 4.7 |
| Latency per intent (p50 / p95, local) | 8 ms / 19 ms |
| Cost | $0 (deterministic planner) |

*(Note: `--llm` eval mode has not been benchmarked yet; run `npm run eval -- --llm` with your key to measure LLM latency and cost.)*

---

## Deploy

- **Backend (Render):** `render.yaml` and `Dockerfile` are ready (**New → Blueprint**). Set `TRUST_PROXY=true`, `DATABASE_URL` (Neon PostgreSQL), `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, and `PUBLIC_URL` (if using a separate frontend domain).
- **Frontend (Vercel, optional):** `vercel.json` serves `frontend/` and proxies `/api/*`, `/g/*`, and `/mcp` to the Render backend so `SameSite=Strict` cookies work seamlessly.

---

## AI Usage Log

- **Runtime Model:** Genie uses `gemini-3.5-flash-lite` via the OpenAI-compatible Gemini endpoint for natural-language tool calling (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`), with automatic fallback to the deterministic planner on rate limits or outages.
- **Development Assistance:** AI coding assistance was used to implement and debug the Neon PostgreSQL sync layer (`backend/src/neon.ts`), Gemini-style multi-chat persistence and UI (`chats` / `chat_messages`), Swiggy/Zomato-inspired storefront and slide-over Cart drawer, voice auto-stop handling, custom SVG branding, and Render + Vercel deployment configs. All business logic, guardrails, and tests (`30/30` passing) were verified locally and against live deployments.

---

## Project Layout

```text
frontend/          Web app (Storefront, Genie Multi-Chat, Cart Drawer, Orders, Group Order)
backend/src/       Commerce API, MCP server, Genie agent, Neon sync, HTTP server
backend/data/      Official dataset (120 restaurants across 6 cities)
backend/test/      30 automated unit & integration tests
backend/evals/     40-intent end-to-end eval script and results
docs/              Setup guide and UI screenshots
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for data model and design trade-offs.
