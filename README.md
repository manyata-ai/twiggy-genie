# Twiggy Genie

Commerce backend, remote MCP server (`/mcp`) and Genie, a web ordering agent that uses the same MCP tools.

Live URL: https://twiggy-genie-z9xs.onrender.com (MCP: /mcp)

## Run locally
1. Create a Postgres database (Neon) and run `db/schema.sql`.
2. Create `.env` with `DATABASE_URL`, `GEMINI_API_KEY` and optionally `GEMINI_MODEL`.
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
| Estimated cost for the run | COST |

Per-intent rows are in `EVALS.md`.

### Failures
The 4 failures (5, 6, 15, 20) ask for something the dataset does not have in that city or at all. Genie did not order a substitute. The scorer is strict and expects an order or preview, so they are still counted as failures.

Fixed since the first run: intents 9 and 23 (Jain, gluten free), where Genie had wrongly said no dishes matched.

Per-intent rows, tokens and estimated cost are in `EVALS.md`. These numbers were measured before the search fix described below.

### The 5 failures
- 9 and 23 (Jain, gluten free): a real agent failure. Matching dishes exist, but Genie said none did. Likely cause: diet words were sent as the search text, which matched only dish and restaurant names. Fix: search ignores those words, matches cuisine too, and the tool description says not to send them.
- 5 (10 paneer biryanis in Pune) and 6 (Spice House 7): the dataset has no such dish or restaurant. Genie said so and did not order. The scorer expected a preview or order.
- 20 (dessert under 150 in Mumbai): Genie found nothing and did not exceed the budget. The scorer expected an order.

## Assumptions and limits
- The user is located at the centre of their city; travel takes 3 min per km. The saved address is not used for ETA.
- Chat sessions are kept in memory and are lost on restart.
- Signup and the eval token endpoint have no rate limit.
- Not built: group orders.
- Above Rs 2000 the server refuses the first `place_order` and issues a second confirmation id. On external MCP clients the server still cannot verify that the user themselves said yes.
