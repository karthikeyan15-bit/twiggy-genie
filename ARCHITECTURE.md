# Twiggy Genie — Architecture

Twiggy Genie separates **AI reasoning** from **commerce authority**. The LLM interprets natural-language intent and proposes tool calls, the **Streamable HTTP MCP server (`/mcp`)** exposes typed tools with per-user authentication, and the **Commerce API + `guardrails.py`** independently enforce every dietary, allergen, restaurant-availability, budget, and confirmation invariant.

---

## 1. System Diagram

```mermaid
flowchart LR
    UI["Genie Web App (React + Vite, plain .js)"] -->|POST /api/chat SSE| Agent["Genie Agent (backend/app/agent.py)"]
    UI -->|REST + Bearer JWT| API["Commerce & Auth API (FastAPI)"]
    Ext["External MCP Clients (Claude / Inspector)"] -->|Streamable HTTP + Bearer JWT| MCP["/mcp Server (8 Typed Tools)"]
    Agent -->|Streamable HTTP + Bearer JWT| MCP
    Agent -.->|Optional Live OAuth 2.1 + PKCE| Zom["Zomato MCP (mcp-server.zomato.com/mcp)"]
    Agent --> LLM["NVIDIA NIM (thinkingmachines/inkling-2-mini) / Groq fallback"]
    Agent -.->|503 / offline fallback| Det["Deterministic /mcp Planner"]
    MCP --> Guard["guardrails.py (Diet, Allergen, Closed, >₹2,000, Injection)"]
    API --> Guard
    Guard --> Comm["commerce.py (Search, ETA, Cart, 2-Phase Orders)"]
    Comm --> DB[("SQLAlchemy DB (SQLite / Postgres-compatible)")]
```

### Two-Phase Order Confirmation Flow

```mermaid
sequenceDiagram
    participant U as User
    participant A as Genie Agent
    participant M as /mcp Server
    participant G as guardrails.py
    participant DB as Database

    U->>A: "Order spicy veg under ₹300"
    A->>M: search_restaurants + get_menu
    M->>G: Sanitize descriptions & filter diet/allergens
    A->>M: add_to_cart(dish_id, qty)
    M->>G: Verify diet, allergens, restaurant is_open
    A->>M: preview_order()
    M->>DB: Store single-use confirmation_id (5 min TTL)
    A-->>U: Order Summary + "Place this order?"
    U->>A: "yes" (plus high-value ack if > ₹2,000)
    A->>M: place_order(confirmation_id, high_value_confirmed)
    M->>DB: Verify owner, unexpired, unused, cart hash match
    M-->>U: Order placed (PLACED -> DELIVERED simulator)
```

---

## 2. Data Model (`backend/app/db.py`)

All tables are defined with SQLAlchemy 2.0 ORM models and work identically on SQLite (local / Vercel `/tmp`) and PostgreSQL (`DATABASE_URL`).

| Table | Primary Key | Key Columns | Purpose |
| --- | --- | --- | --- |
| `users` | `id` | `email` (unique), `password_hash`, `name`, `address`, `city`, `diet`, `allergens_json`, `default_budget` | User accounts, dietary profile, delivery address, and strict per-user isolation. |
| `restaurants` | `id` | `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `is_open`, `price_band` | Seeded 120-restaurant catalogue (raw prompt injections retained in `description` for runtime testing). |
| `dishes` | `id` | `restaurant_id` (FK), `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens_json`, `price`, `prep_minutes`, `rating` | Seeded 3,000-dish catalogue with structured allergen and dietary metadata. |
| `cart_items` | `id` | `user_id` (FK), `restaurant_id` (FK), `dish_id` (FK), `quantity`, `created_at` | User-scoped active cart (enforces single-restaurant carts). |
| `order_confirmations` | `confirmation_id` | `user_id` (FK), `restaurant_id`, `cart_hash`, `total_amount`, `eta_mins`, `requires_high_value_confirm`, `expires_at`, `is_used` | Short-lived (5 min), single-use, user-bound confirmation tokens required by `place_order`. |
| `orders` | `id` | `user_id` (FK), `restaurant_id`, `restaurant_name`, `confirmation_id` (unique), `total_amount`, `eta_mins`, `items_json`, `high_value_confirmed`, `cancelled`, `created_at` | Placed orders; status computed deterministically from elapsed time since `created_at`. |
| `external_mcp_tokens` | `(user_id, provider)` | `access_token_enc`, `refresh_token_enc`, `client_id`, `scope`, `expires_at` | Fernet-encrypted per-user OAuth 2.1 access + rotating refresh tokens for optional Zomato MCP. |
| `oauth_states` | `state` | `provider`, `user_id` (FK), `code_verifier`, `redirect_uri`, `public_origin`, `client_id`, `client_secret`, `used`, `expires_at` | DB-persisted, HMAC-bound, single-use PKCE state supporting cross-browser callbacks. |

---

## 3. Core Engineering Trade-offs

| Decision | Chosen Approach | Trade-off |
| --- | --- | --- |
| **Safety Enforcement** | Hard-coded Python checks in `guardrails.py` called by both `/mcp` and REST endpoints | Slightly more backend code than prompt-only instructions, but guarantees zero unsafe orders even if the LLM hallucinates or encounters prompt injection. |
| **Two-Phase Ordering** | Single-use `confirmation_id` with 5-minute TTL + cart hash validation in DB | Adds one extra confirmation turn, but makes unconfirmed `place_order` calls impossible from both Genie and external MCP clients. |
| **Database on Vercel** | SQLite locally and `/tmp/twiggy_genie.db` on Vercel serverless when `DATABASE_URL` is unset | Zero-config deployment with instant seeding of 120 restaurants / 3,000 dishes, but `/tmp` is ephemeral across cold starts. Production persistence simply sets `DATABASE_URL` to PostgreSQL/Neon. |
| **LLM + Deterministic Fallback** | NVIDIA NIM (`thinkingmachines/inkling-2-mini`) primary → Groq fallback → deterministic `/mcp` planner | Preserves fast, reliable ordering and 100% eval reproducibility even during upstream `503`/`403` outages, while still driving real multi-turn LLM tool calling when healthy. |
| **Order Lifecycle Simulator** | Pure elapsed-time state calculation (`PLACED` 0–20s → `ACCEPTED` 20–45s → `PREPARING` 45–90s → `OUT_FOR_DELIVERY` 90–150s → `DELIVERED` 150s+) | Avoids brittle background threads/queues in serverless environments while delivering deterministic live status transitions. |
| **External Zomato MCP** | Optional OAuth 2.1 + PKCE integration using `https://mcp-server.zomato.com/mcp` | Zomato only approves specific client redirect URIs plus local `/callback` dev URLs, so live Zomato OAuth works locally while public Vercel deployments default users to **Twiggy (`/mcp`)**. |
| **Frontend Language** | Plain JavaScript (`.js` only) with Vite JSX loader | Keeps the React + Tailwind frontend lightweight with zero TypeScript build overhead, trading compile-time static typing for fast iteration and simplicity. |
