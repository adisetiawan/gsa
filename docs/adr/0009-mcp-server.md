# 0009 — MCP server

- Status: Accepted
- Date: 2026-12-11

## Decision

- **Endpoint:** the Elysia app exposes an MCP server over Streamable HTTP at `/mcp`. It runs in the same process and uses the same service layer as REST.
- **Full admin parity:** every admin REST operation has a matching MCP tool. The tools are generated from, or registered next to, the same route and service definitions, so the two cannot drift. Coach and holder operations are not exposed.
- **Auth:** an admin creates personal **API tokens** in the UI. Tokens are shown once, stored hashed, revocable, and can have an optional expiry. Each token acts as its Account, with that Account's role: an `owner` token can do owner-only operations, and a `staff` token cannot.
- **Safety:**
  - Destructive tools (void invoice, delete session, remove member, change rates) require an explicit `confirm: true` argument.
  - Every MCP call is written to an audit log (token, tool, arguments, result status), which owners can view.
- **Read tools** return paginated, compact JSON.

## Consequences

- Full parity means every new admin feature must ship its MCP tool and a test for it. Code review should check this.
