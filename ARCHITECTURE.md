# Architecture

```mermaid
flowchart LR
  UI[Web app] -->|SSE /api/chat| G[Genie agent]
  G --> LLM[Gemini]
  G -->|MCP, user token| M[/mcp server/]
  EXT[Claude, Cursor, Inspector] --> M
  REST[REST API] --> S[Services and rules]
  M --> S
  S --> DB[(Postgres)]
```

One Node process (Express). All business rules live in the services layer, so every client gets the same checks.

## Why the confirmation id lives in code
A prompt is a request; code is a rule. `preview_order` stores an id bound to the user and a hash of the cart, valid for 5 minutes. `place_order` consumes it once, inside a transaction, and rechecks cart, opening hours, allergens and diet.

## Ask or act
Genie asks one question when the dish or quantity is unclear; otherwise it acts. In Genie, `place_order` also needs a plain yes in a later turn, and a second yes above Rs 2000. Above Rs 2000 the server itself refuses the first `place_order` and issues a second confirmation id, so one call can never place a large order. It still cannot verify that an external client's user said yes.

## Injected restaurant text
Descriptions are never returned by any tool, and no tool can change an address or profile.

## Order status
Derived from the order's age and ETA, so no background worker is needed.

## Data model
```mermaid
erDiagram
  users ||--o{ tokens : has
  users ||--o| carts : has
  carts ||--o{ cart_items : holds
  users ||--o{ confirmations : previews
  users ||--o{ orders : places
  confirmations ||--o| orders : "used once"
  restaurants ||--o{ dishes : serves
  restaurants ||--o{ orders : receives
  dishes ||--o{ cart_items : "added as"
```
Passwords are salted scrypt hashes and tokens are stored as SHA-256 hashes. One cart per user, from one restaurant.

## Trade-offs
- Chat sessions and group links are kept in memory: simple, but lost on restart and limited to one server.
- Simulated status is computed on read, not stored by a worker.
- Search filters in application code. Fine for 3,000 dishes, not for a large catalogue.
- The user's location is the city centre, because the eval profile has no coordinates.
- Allergens and diet are hard blocks; the profile budget is only a warning.
- No rate limiting on signup, eval tokens or chat.
- The free model tier can be slow or unavailable; Genie retries and tries backup models.
