# OpenCLM MCP server

MCP server for OpenCLM with interactive views ([MCP Apps](https://github.com/modelcontextprotocol/ext-apps)), in two endpoints. It talks to the OpenCLM API as the signed-in person.

| Endpoint | Who | Sign-in |
| --- | --- | --- |
| `/mcp` | Your staff: templates, agreements, redlines, comments, sending, signing, audit trail | Your identity provider (Keycloak) |
| `/client/mcp` | The other party: read what was sent to them, redline, answer, confirm company details, sign, name a signatory | Code emailed to them |

It uses standard MCP (Streamable HTTP, protocol 2026-07-28 with older clients still served, OAuth 2.1 with PKCE, CIMD and DCR) and nothing specific to one AI vendor.

## What the model can do, and what only you can

The model can read, create templates and draft agreements, and draft redlines and comments on your turn. Drafts stay private to your side until sent.

The model fills in a template's own details (`{{custom.name}}`) when it creates a draft, and is told which ones it forgot. In a Word agreement it can change them later with `set_agreement_fields`.

The model can also list, add and edit records of contracts signed on other platforms, and set expiry and renewal dates. A PDF sent this way can be up to about 700 KB; add larger ones in the web app. Deleting a record is only possible in the web app or the API.

These are app-only tools, run by a button in the view after a second confirming click: send to the counterparty, accept or reject a redline, reply in a redline thread, resolve a comment, invite a participant, open for signature, request signatures, accept the other side's company details, and sign. Each needs a key that expires after 30 minutes, is tied to you and to the agreement as shown, and reaches only the view (in result `_meta`). If the agreement changes, you have to look again. If your MCP host does not pass `_meta` to the view, the buttons stay disabled.

This depends on the host honoring app-only tool visibility and keeping `_meta` from the model.

On the counterparty endpoint the app-only tools are: send back, accept or reject a redline, reply in a thread, confirm company details and authority, approve for signature, reopen review (voids signatures), sign, and nominate a signatory (sends email).

## Skills

The server hands every connected assistant step-by-step guidance for contract work. Nobody has to install or update anything: a new version of the server brings the new skills.

| Staff | The other party |
| --- | --- |
| `draft-agreement`, `write-template`, `review-agreement`, `prepare-for-signature`, `record-signed-contract`, `contract-portfolio` | `review-received-agreement`, `sign-received-agreement` |

- Assistants that support the [MCP Skills extension](https://modelcontextprotocol.io/extensions/skills/overview) (protocol 2026-07-28) load them by themselves when a task calls for one. Claude and Claude Code do. On Claude Team and Enterprise an owner may have to allow skills from MCP servers first.
- Every other assistant gets the same text from the `get_skill` tool, which the server instructions point to.

They are Markdown files in `skills/staff` and `skills/client`, read when the server starts. The two sides never see each other's. To change one, edit its `SKILL.md`; the folder name has to match `name` at the top. The server does not start with an invalid skill, and a test fails if a skill names a tool its server does not have.

### The company's positions

An administrator writes down the company's standard positions in the web app under **Settings, Positions**: for each topic what to ask for, what it can accept instead, and what it never agrees to. `get_positions` returns them, and the skills check every draft, template, review and final text against them. Only the staff server has this tool. The model can read positions but not change them.

The other party's tools and pages never return positions. What a model writes in a redline or comment is still up to the model, so the skills tell it to keep fallbacks and limits out, and nothing is sent until a person presses the button.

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
| `MCP_CLIENT_METADATA_HOSTS` | | Extra hosts whose client ID metadata documents are fetched (CIMD) |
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

Here Keycloak is the authorization server. Use 26.8.4 (the compose file pins it), start it with `--features=cimd` (experimental in Keycloak), and run once per realm:

```sh
KEYCLOAK_URL=https://your-keycloak KEYCLOAK_ADMIN_PASSWORD=... node infra/keycloak/enable-mcp.mjs
```

With Docker Compose the `keycloak-mcp` service runs it for you, and keeps running to copy the brand and email server from the app (see `docs/identity-and-access.md`). It:

- adds a default client scope `openclm-api`, so self-registered clients get the API's audience and `tenant_id` claim (`TENANT_ID`, default `bytecrunch`);
- lets assistants on known hosts and local apps register (DCR). The registering address is no longer checked, only where the client sends people back to. Keycloak still asks each person for consent;
- accepts metadata documents (CIMD) from the same hosts. Claude's document lists the JWT bearer grant, which Keycloak allows only for clients with a secret, so that grant is dropped instead of refusing Claude with "invalid request" (needs Keycloak 26.8 or later);
- requires PKCE (S256) from every client in the realm that has no secret;
- gives the realm's default role to any account that lacks it. Keycloak skips it for accounts from a realm file, and then refuses an assistant's request to stay connected (offline access).

Change the hosts with `MCP_CLIENT_HOSTS`. Back up an existing Keycloak database before upgrading it: Keycloak migrates the schema on start and cannot go back.

## Counterparty sign-in

Counterparties have no account in Keycloak, so this server is their authorization server, with both CIMD and DCR. They enter their email, then the 6-digit code OpenCLM sends. The first time, they also paste their invitation link; the link alone never signs anyone in.

- Callbacks are limited to known assistants (Claude, ChatGPT, Gemini, Mistral, VS Code, Cursor) and local apps. Add others with `MCP_CLIENT_REDIRECT_URIS`.
- The access token is the OpenCLM recipient session, encrypted. It lasts 8 hours with no refresh.
- Used sign-in codes are remembered in memory, so run one replica.
- A signature made here is recorded by OpenCLM as an emailed-code session.
- OpenCLM limits sign-in requests by address. Without `MCP_TRUST_PROXY`, all counterparties share one allowance.

## Not yet verified

- Running inside any real assistant. Views were tested in a local MCP Apps host; sign-in with the MCP SDK's OAuth client.
- Fetching a real assistant's metadata document (CIMD) over the network, for counterparty sign-in.
- Upgrading an existing Keycloak database from 26.3. Sign-in, CIMD and DCR were tested on a fresh 26.8.4.
- Fetching metadata documents other than Claude's through Keycloak. Claude's was tested on 26.8.4, up to a staff token.
- The Docker image build.

Word document import and signing are not covered.

## Test

```sh
npm run build -w @bytecrunch/contracts-domain
npm test -w @bytecrunch/contracts-mcp
```
