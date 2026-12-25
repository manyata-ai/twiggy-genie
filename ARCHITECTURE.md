# Architecture

    Browser (public/index.html) --SSE--> /api/chat --> Genie (lib/genie.ts) --> Gemini
                                                          |  MCP client, user's token
    Claude / Cursor / Inspector -----------------------> /mcp (lib/mcp.ts)
                                                          |
                                     lib/services.ts + lib/rules.ts --> Postgres

One Node process (Express). All business rules live in the services layer, so every client gets the same checks.

## Why the confirmation id lives in code
A prompt is a request; code is a rule. `preview_order` stores an id bound to the user and a hash of the cart, valid for 5 minutes. `place_order` consumes it once, inside a transaction, and rechecks cart, opening hours, allergens and diet.

## Ask or act
Genie asks one question when the dish or quantity is unclear; otherwise it acts. In Genie, `place_order` also needs a plain yes in a later turn, and a second yes above Rs 2000. Above Rs 2000 the server itself refuses the first `place_order` and issues a second confirmation id, so one call can never place a large order. It still cannot verify that an external client's user said yes.

## Injected restaurant text
Descriptions are never returned by any tool, and no tool can change an address or profile.

## Order status
Derived from the order's age and ETA, so no background worker is needed.
