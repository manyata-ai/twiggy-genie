# Twiggy Genie

Commerce backend, remote MCP server (`/mcp`) and Genie, a web ordering agent that uses the same MCP tools.

Live URL: https://twiggy-genie-z9xs.onrender.com (MCP: /mcp)

## Test login
On the live app: `demo@example.com` / `TwiggyDemo123` (vegetarian, peanut allergy, Pune, budget Rs 500).
The free server sleeps when idle, so the first request can take about a minute. Restaurants have opening hours in IST; most open 10:00-23:00.

## Feature status
| Feature | Status |
|---|---|
| Auth and profile | Done. No profile editing after signup |
| Commerce REST API, order simulator | Done |
| MCP server, 8 tools | Done, checked with MCP Inspector |
| Genie agent, guardrails | Done |
| Evals | Done, 25 of 26 intents completed |
| Streaming and tool trace, "my usual", live tracking | Done |
| Voice (Chrome or Edge), Hinglish replies | Done; Hinglish lightly tested |
| Group orders by shared link | Done |

## AI usage log
| Tool | Used for |
|---|---|
| Claude (chat) | Planning, writing most of the code (backend, MCP server, Genie, UI, eval script, tests, docs), and debugging from my terminal output |
| Me | Set up Neon, Gemini, GitHub and Render; ran and tested the app, MCP Inspector and evals; reported bugs and decided which features to add |
| Gemini API | The model Genie uses at runtime |

Bugs found while testing and then fixed: a blocked order was reported as placed after "yes order it"; Jain + gluten-free searches wrongly returned nothing.

## Run locally
1. Create a Postgres database (Neon) and run `db/schema.sql`.
2. Copy `.env.example` to `.env` and fill in the values.
3. `npm install`, `npm run seed`, `npm run dev`, then open http://localhost:3000

## Get a test token
    POST /api/eval/token
    {"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}
Use the returned `token` as `Authorization: Bearer <token>` on `/mcp` (Streamable HTTP). Tested with MCP Inspector.

Tools: search_restaurants, get_menu, add_to_cart (sets the final quantity, 0 removes), view_cart, preview_order, place_order, track_order, cancel_order.

## REST API (same bearer token)
    GET  /api/restaurants?cuisine=&veg=true&max_price=&min_rating=&max_eta=
    GET  /api/restaurants/:id/menu
    GET  /api/cart            PUT  /api/cart/items
    POST /api/orders/preview  POST /api/orders
    GET  /api/orders/:id      POST /api/orders/:id/cancel

## Memory and live tracking
Genie sees your last 5 orders, so "my usual" works. After an order, status changes are pushed into the chat over SSE. Set `SIM_SPEED=20` to speed up the simulator for a demo; leave it unset otherwise.

## Group orders
With a dish in the cart, press "Invite friends" and share the link (valid 1 hour). Friends can add dishes from that restaurant without an account. The host's diet and allergy rules apply, and only the host can order.

## Voice
In Chrome or Edge, press Speak to order by voice and tick "Read replies aloud" for spoken answers.

## Tests and evals
    npx tsx --test tests/rules.test.ts
    npx tsx --env-file=.env scripts/eval.ts

Results from 25 December 2026, first 26 sample intents, Gemini free tier:

| Measure | Value |
|---|---|
| Completed | 25 of 26 (1 errored) |
| Task success | 21 of 25 |
| Constraint violations | 0 |
| Average tool calls | 2.9 |
| Average latency per intent | 26.5 s |
| Estimated cost for the run | $0.0623 (218,748 input and 5,044 output tokens) |

Per-intent rows are in `EVALS.md`.

### Failures
The 4 failures (5, 6, 15, 20) ask for something the dataset does not have in that city or at all. Genie did not order a substitute. The scorer is strict and expects an order or preview, so they are still counted as failures.

Fixed since the first run: intents 9 and 23 (Jain, gluten free), where Genie had wrongly said no dishes matched.

## Assumptions and limits
- The user is located at the centre of their city; travel takes 3 min per km. The saved address is not used for ETA.
- Chat sessions are kept in memory and are lost on restart.
- Signup and the eval token endpoint have no rate limit.
- Group links are kept in memory and are lost on restart.
- Above Rs 2000 the server refuses the first `place_order` and issues a second confirmation id. On external MCP clients the server still cannot verify that the user themselves said yes.


