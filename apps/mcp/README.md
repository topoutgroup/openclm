# OpenCLM MCP server

MCP server for OpenCLM with interactive views ([MCP Apps](https://github.com/modelcontextprotocol/ext-apps)), in two endpoints. It talks to the OpenCLM API as the signed-in person.

| Endpoint | Who | Sign-in |
| --- | --- | --- |
| `/mcp` | Your staff: templates, agreements, redlines, comments, sending, signing, audit trail | Your identity provider (Keycloak) |
| `/client/mcp` | The other party: read what was sent to them, redline, answer, confirm company details, sign, name a signatory | Code emailed to them |

It uses standard MCP (Streamable HTTP, OAuth 2.1 with PKCE, CIMD and DCR) and nothing specific to one AI vendor.

## What the model can do, and what only you can

The model can read, create templates and draft agreements, and draft redlines and comments on your turn. Drafts stay private to your side until sent.

These are app-only tools, run by a button in the view after a second confirming click: send to the counterparty, accept or reject a redline, reply in a redline thread, resolve a comment, invite a participant, open for signature, request signatures, accept the other side's company details, and sign. Each needs a key that expires after 30 minutes, is tied to you and to the agreement as shown, and reaches only the view (in result `_meta`). If the agreement changes, you have to look again. If your MCP host does not pass `_meta` to the view, the buttons stay disabled.

This depends on the host honoring app-only tool visibility and keeping `_meta` from the model.

On the counterparty endpoint the app-only tools are: send back, accept or reject a redline, reply in a thread, confirm company details and authority, approve for signature, reopen review (voids signatures), sign, and nominate a signatory (sends email).

## Assistants

An assistant that connects to remote MCP servers gets the tools. The views and their buttons also need MCP Apps support, which ChatGPT, Claude, Microsoft 365 Copilot, VS Code, Cursor and Goose list. Elsewhere the person reads and drafts through the model and finishes in the web app (`webUrl`).

The button-only rule depends on the host honoring app-only visibility and keeping result `_meta` from the model. For a host you do not trust to do that, run with `MCP_VIEW_ACTIONS=false`: the send and sign tools are then not offered at all.

## Tools that open a view

- `show_agreements`: your agreements
- `review_agreement`: document with tracked changes, redlines, people and signing, history
- `show_templates`: templates and a new-draft form (staff)

## Run locally

Start the OpenCLM API (`npm run dev` at the repository root), then:

```sh
npm run build -w @bytecrunch/contracts-mcp
node apps/mcp/dist/index.js            # HTTP on http://127.0.0.1:3005/mcp
node apps/mcp/dist/index.js --stdio    # or stdio
```

Stdio client configuration:

```json
{ "mcpServers": { "openclm": { "command": "node", "args": ["/path/to/openclm/apps/mcp/dist/index.js", "--stdio"] } } }
```

## Settings

| Variable | Default | Use |
| --- | --- | --- |
| `OPENCLM_API_URL` | `http://localhost:3001` | OpenCLM API |
| `OPENCLM_WEB_URL` | `http://localhost:3000` | "Open in web app" links |
| `OPENCLM_API_TOKEN` | | Bearer token for the API when `MCP_AUTH=none` |
| `MCP_HOST`, `MCP_PORT` | `127.0.0.1`, `3005` | HTTP listener |
| `MCP_AUTH` | `none` | `oidc` requires a sign-in token on every request |
| `MCP_PUBLIC_URL` | | Public origin of this server, required for `oidc` and the counterparty endpoint |
| `MCP_STAFF_ENABLED` | `true` | Serve `/mcp` |
| `MCP_CLIENT_ENABLED` | `false` | Serve `/client/mcp` and its sign-in |
| `MCP_CLIENT_REDIRECT_URIS` | | Extra sign-in callbacks, comma separated |
| `MCP_VIEW_ACTIONS` | `true` | `false` removes every send and sign tool |
| `MCP_TRUST_PROXY` | `false` | Pass the caller's address to the API for its rate limits (set `TRUST_PROXY=true` there too) |
| `OIDC_ISSUER_URL` | | Keycloak realm URL, required for `oidc` |
| `OIDC_JWKS_URI` | discovered | Override for the signing keys |
| `OIDC_AUDIENCE` | `bytecrunch-contracts` | Required token audience |
| `MCP_CONFIRM_SECRET` | random | 32+ characters. Set it: otherwise every restart signs counterparties out. |
| `MCP_ALLOW_UNAUTHENTICATED` | `false` | Allows `MCP_AUTH=none` on a non-local address. Anyone who can reach it acts with the configured token. |

## Deploy

Use `apps/mcp/Dockerfile` behind HTTPS, with `MCP_PUBLIC_URL`, `MCP_AUTH=oidc` and `MCP_CONFIRM_SECRET` set, and `MCP_CLIENT_ENABLED=true` for counterparties. Add the server to an assistant by URL: `https://your-mcp-host/mcp` or `https://your-mcp-host/client/mcp`.

## Staff sign-in (Keycloak): CIMD and DCR

Here Keycloak is the authorization server, so registration is configured there ([Keycloak's MCP guide](https://www.keycloak.org/securing-apps/mcp-authz-server)).

1. Create a client scope with the two protocol mappers `bytecrunch-contracts` uses (audience `bytecrunch-contracts`, and the `tenant_id` claim) and make it a realm default scope, so self-registered clients get both.
2. CIMD: needs Keycloak 26.6 or later started with `--features=cimd` (experimental). This repository's compose file pins 26.3. Add a client profile with the `client-id-metadata-document` executor and a policy with the `client-id-uri` condition, listing the assistant domains you trust.
3. DCR: under Client registration, anonymous access policies, allow the callback hosts in Trusted Hosts and the scope above in Allowed Client Scopes.

Or skip both and create one public client with PKCE `S256` and the assistant's callback, and enter its ID in the assistant.

## Counterparty sign-in

Counterparties have no account in Keycloak, so this server is their authorization server, with both CIMD and DCR. They enter their email, then the 6-digit code OpenCLM sends. The first time, they also paste their invitation link; the link alone never signs anyone in.

- Callbacks are limited to known assistants (Claude, ChatGPT, Gemini, Mistral, VS Code, Cursor) and local apps. Add others with `MCP_CLIENT_REDIRECT_URIS`.
- The access token is the OpenCLM recipient session, encrypted. It lasts 8 hours with no refresh.
- Used sign-in codes are remembered in memory, so run one replica.
- A signature made here is recorded by OpenCLM as an emailed-code session.
- OpenCLM limits sign-in requests by address. Without `MCP_TRUST_PROXY`, all counterparties share one allowance.

## Not yet verified

- Running inside any real assistant. Views were tested in a local MCP Apps host; sign-in with the MCP SDK's OAuth client.
- Fetching a real assistant's metadata document (CIMD) over the network.
- Sign-in against a live Keycloak, including its CIMD and DCR settings.
- The Docker image build.

Word document import and signing are not covered.

## Test

```sh
npm run build -w @bytecrunch/contracts-domain
npm test -w @bytecrunch/contracts-mcp
```
