# Twiggy Genie

**Your food. Your preferences. Your AI assistant.**

Twiggy Genie is a full-stack agentic food-ordering platform built around three integrated layers:
1. **Twiggy Commerce API** (`backend/app/`) — FastAPI + SQLAlchemy (SQLite locally, Postgres-compatible) seeded with **120 restaurants** and **3,000 dishes** across 6 Indian cities (`twiggy_genie_v1`).
2. **Twiggy Remote MCP Server** (`/mcp`) — Streamable HTTP MCP endpoint powered by the official Python `mcp` SDK, Bearer-authenticated per user, exposing 8 typed commerce tools.
3. **Genie Web App** (`frontend/`) — React + Vite + Tailwind CSS written in **plain JavaScript (`.js` only)** with a Microsoft Fluent 2-inspired UI: streaming SSE chat, collapsible MCP tool-call trace, live cart with budget meter, and real-time order lifecycle tracking.

---

## Architecture

```mermaid
flowchart LR
    UI["Genie Web App (Plain JS + Vite)"] -->|POST /api/chat SSE| Agent["Genie Agent (Groq / MCP Planner)"]
    Ext["External MCP Clients (Claude / MCP Inspector)"] -->|Streamable HTTP + Bearer JWT| MCP["/mcp Endpoint (8 Typed Tools)"]
    Agent -->|Streamable HTTP + Bearer JWT| MCP
    MCP --> Guard["guardrails.py (Diet, Allergens, Closed, >₹2000, Injection)"]
    Guard --> Comm["commerce.py (Search, ETA, Cart, 2-Phase Orders)"]
    Comm --> DB[("SQLite / PostgreSQL (120 Restaurants, 3,000 Dishes)")]
```

### Core Safety & Engineering Highlights
- **Two-Phase Confirmation**: `preview_order` validates all constraints and creates a 5-minute single-use `confirmation_id`. `place_order` hard-fails without a valid, unexpired, unused confirmation owned by the same user, and requires explicit `high_value_confirmed: true` when total > ₹2,000.
- **Hard-Coded Guardrails (`backend/app/guardrails.py`)**: Enforces `veg`, `jain`, `eggetarian`, and `nonveg` rules, allergen set intersection + keyword checks (`DIET_VIOLATION` / `ALLERGEN_CONFLICT`), and closed-restaurant blocks (`RESTAURANT_CLOSED`) independently of LLM prompts.
- **Prompt Injection Defense**: Raw dataset descriptions (including adversarial injections) remain in the DB, are sanitized at runtime, and are wrapped in `<untrusted_data>...</untrusted_data>` tags.
- **Deterministic Order Simulator**: Status automatically progresses from `created_at`: `PLACED` (0–20s) → `ACCEPTED` (20–45s) → `PREPARING` (45–90s) → `OUT_FOR_DELIVERY` (90–150s) → `DELIVERED` (150s+). Cancellation allowed in `PLACED` or `ACCEPTED`.

---

## Setup & Running Locally

### 1. Backend & `/mcp` Server
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
Copy-Item backend\.env.example backend\.env
# Optional: set GROQ_API_KEY in backend\.env
uvicorn backend.app.main:app --reload --port 8000
```

On startup, `backend/app/seed.py` ensures `data/twiggy_genie_v1` is extracted and seeds all 120 restaurants, 3,000 dishes, and 3 demo personas.

### Test Logins

| Name | Email | Password | City | Diet | Allergens | Budget |
| --- | --- | --- | --- | --- | --- | --- |
| Aarav Sharma | `aarav@twiggy.ai` | `password123` | Bengaluru | `veg` | `peanut` | ₹500 (has delivered usual order) |
| Meera Patel | `meera@twiggy.ai` | `password123` | Mumbai | `jain` | `gluten` | ₹600 |
| Rohan Iyer | `rohan@twiggy.ai` | `password123` | Chennai | `nonveg` | `shellfish` | ₹1,500 |

### Environment Variables (`backend/.env.example`)
Copy `backend/.env.example` to `backend/.env` and fill in your values (never commit `.env`):
- `JWT_SECRET` — secret used to sign JWTs and encrypt per-user OAuth tokens
- `DATABASE_URL` — SQLite path locally (`sqlite:///./twiggy_genie.db`) or Postgres/Neon URL in production
- `LLM_PROVIDER` — `nvidia` (primary) or `groq`
- `NVIDIA_API_KEY`, `NVIDIA_MODEL` (`thinkingmachines/inkling-2-mini`), `NVIDIA_REASONING_EFFORT` (`medium`)
- `GROQ_API_KEY`, `GROQ_MODEL` (`llama-3.3-70b-versatile`, optional fallback)

### 2. Frontend (Plain JS + Vite)
```powershell
cd frontend
npm install
npm run dev
```
Open `http://127.0.0.1:5173`.

---

### Optional Multi-Provider Live MCP Mode (Zomato)

Twiggy Genie is built on the same **Streamable HTTP MCP** pattern used by **Zomato MCP**, with a pluggable server selector (`GET /api/providers`) while keeping the local `/mcp` server as the default for reproducible M1–M6 evals:

```text
Genie Agent (provider selector)
 ├── "twiggy" (default)  →  /mcp                            (Bearer JWT, 120-restaurant dataset + evals)
 └── "zomato" (optional) →  https://mcp-server.zomato.com/mcp (OAuth 2.1 + PKCE, client-side guardrails + UPI QR)
```

Before calling external cart/checkout tools on Zomato, `check_external_tool_safety()` in [backend/app/guardrails.py](file:///c:/Users/karth/Downloads/twiggy-genie/backend/app/guardrails.py) enforces dietary/allergen checks, two-phase `"yes"` confirmation, and high-value order checks client-side.

#### Zomato MCP Server (`backend/app/oauth_mcp.py`, Manifest: `https://github.com/Zomato/mcp-server-manifest`)
- **Supported Features**: Restaurant Discovery, Menu Browsing, Cart Creation, Food Ordering & Tracking, Phone Binding (`bind_user_number`), and QR Code Payment.
- **Manifest Metadata Endpoint**: `GET /api/zomato/manifest` exposes supported features, example prompts, install snippets, redirect URI notes, and disclaimer.
- **Whitelisted Redirect URIs (from Zomato manifest)**:
  - `claude://claude.ai/settings/connectors`
  - `https://chatgpt.com/connector_platform_oauth_redirect`
  - `https://claude.ai/api/mcp/auth_callback`
  - `https://insiders.vscode.dev/redirect`
  - `https://oauth.pstmn.io/v1/callback`
  - `https://vscode.dev/redirect`
  - Local dev `/callback` (`http://127.0.0.1:5173/callback`, `http://localhost:5173/callback`, `http://127.0.0.1:8000/callback`, `http://localhost:8000/callback`).
- **Install in Claude (Connectors)**: Settings → Connectors → Add custom connector → `https://mcp-server.zomato.com/mcp`.
- **Install in Claude Desktop (Manual `mcp-remote`)**:
```json
{
  "mcpServers": {
    "zomato-mcp": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp-server.zomato.com/mcp"]
    }
  }
}
```
- **Install in VS Code ([.vscode/mcp.json](file:///c:/Users/karth/Downloads/twiggy-genie/.vscode/mcp.json))**:
```json
{
  "servers": {
    "zomato-mcp-server": {
      "url": "https://mcp-server.zomato.com/mcp",
      "type": "http"
    }
  }
}
```
- **Example Prompts**: Available as quick suggestion pills on the **Zomato** tab in Twiggy Genie (e.g., *"Show me the best rated restaurants near me"*, *"Find pizza places within 3km"*, *"Show me vegan restaurants in my area"*, *"Add 2 margherita pizzas from dominoz to my cart"*, *"Order my usual coffee"*, *"Reorder from my last order"*, *"Order butter chicken with naan from a nearby restaurant"*).
- **Disclaimer**: Per Zomato's manifest, Zomato MCP is for testing purposes only and third-party apps require Zomato approval; Zomato disclaims all liabilities arising from erroneous or non-functional MCP integration.
- **OAuth 2.1 + PKCE** (`GET /api/oauth/zomato/start`, `GET /callback`, `GET /api/oauth/zomato/status`, `POST /api/oauth/zomato/disconnect`): Uses RFC 7591 Dynamic Client Registration (`/register`), `/authorize` (`S256` with allowlisted `/callback` redirect URI), and form-encoded `/token` exchange with DB-bound `OAuthState` and Fernet-encrypted per-user `ExternalMcpToken` storage + proactive refresh.

---

## Automated Eval Token (`POST /api/eval/token`)

Mint an isolated user + Bearer JWT for automated testing or MCP Inspector:

```bash
curl -X POST http://127.0.0.1:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{
  "token": "<jwt>",
  "user": { "id": "usr_eval_...", "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "default_budget": 500 }
}
```

---

## MCP Inspector / Claude Desktop Config

Connect any Streamable HTTP MCP client to `http://127.0.0.1:8000/mcp` with `Authorization: Bearer <token>`:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_JWT_TOKEN>"
      }
    }
  }
}
```

---

## End-to-End Evaluation Results (`evals/run_evals.py`)

Run across all **40 sample intents** from `twiggy_genie_v1` against `/api/eval/token`, `/api/chat`, and `/mcp` (see [evals/results.md](file:///c:/Users/karth/Downloads/twiggy-genie/evals/results.md)):

```powershell
python evals\run_evals.py
```

| Metric | Value |
| --- | --- |
| Intents Evaluated | **40** |
| Passed | **40 / 40** |
| Task Success Rate | **100.0%** |
| Constraint Violations | **0** |
| Average Tool Calls / Intent | **4.6** |
| Average Latency (Deterministic `/mcp` Mode) | **249.83 ms** |
| Estimated LLM Cost (Fallback MCP Mode) | **$0.000000** |

---

## Feature Status

| Feature | Status | Notes |
| --- | --- | --- |
| **Auth & Profile Isolation (M1)** | Complete | Signup/login, profile edit, `POST /api/eval/token`, strict per-user ownership |
| **Commerce API & Order Simulator (M2)** | Complete | 120 restaurants / 3,000 dishes, ETA formula, closed-restaurant blocking, time-driven status lifecycle, cancel in `PLACED`/`ACCEPTED` |
| **Remote Streamable HTTP MCP Server (M3)** | Complete | Mounted at `/mcp`, Bearer auth (`401` without token), exact 8 typed tools |
| **Genie AI Agent & SSE Streaming (M4)** | Complete | NVIDIA NIM (`thinkingmachines/inkling-2-mini`) + Groq fallback + deterministic `/mcp` planner, structured option cards, two-phase confirm |
| **Hard-Coded Guardrails (M5)** | Complete | Diet (`veg`/`jain`/`eggetarian`/`nonveg`), allergens, closed restaurants, `> ₹2,000` confirmation gate, prompt-injection sanitization |
| **Evaluation Harness (M6)** | Complete | `evals/run_evals.py` covering all 40 intents with `0` constraint violations |
| **Memory / Reorder Usual (G2)** | Complete | Injects last 3 delivered orders into prompt + one-click `Reorder` button |
| **Live Location Fetch** | Complete | Browser Geolocation + OpenStreetMap Nominatim inside profile edit/signup (`Use Live Location`) |
| **Optional Zomato MCP Integration** | Local Only | Full 10-tool support, DB-bound OAuth state, QR payment card, and manifest metadata (`GET /api/zomato/manifest`). Public Vercel URLs are blocked by Zomato's redirect URI allowlist; use **Twiggy** on the deployed site. |
| **Production Deployment** | Live | Deployed on Vercel: https://twiggy-genie-zeta-navy.vercel.app (ephemeral `/tmp` SQLite; set `DATABASE_URL` for persistent Postgres) |

---

## AI Usage Log

| Phase | Tool / Model | How It Was Used |
| --- | --- | --- |
| **Architecture & Build** | Antigravity AI coding assistant | Scaffolded FastAPI commerce API, Streamable HTTP `/mcp` server, `guardrails.py`, plain-JS React + Vite frontend, `ARCHITECTURE.md`, and `evals/run_evals.py`. |
| **In-App Agent Inference** | NVIDIA NIM (`thinkingmachines/inkling-2-mini`) | Powers multi-turn natural-language intent understanding and MCP tool calling inside `backend/app/agent.py` (with Groq fallback and deterministic `/mcp` planner for outage resilience). |
| **Verification & Debugging** | Automated Python checks + browser verification | Audited all 40 dataset intents (`0` violations), verified `/api/eval/token` + `/mcp` auth gating, validated Zomato manifest/redirect URI allowlist behavior, and verified live Vercel routes. |
