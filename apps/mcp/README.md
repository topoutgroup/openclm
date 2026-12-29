# OpenCLM MCP server

Staff-side MCP server for OpenCLM: templates, agreements, redlines, comments, sending, signing and the audit trail, with interactive views ([MCP Apps](https://github.com/modelcontextprotocol/ext-apps)). It talks to the OpenCLM API as the signed-in person.

## What the model can do, and what only you can

The model can read, create templates and draft agreements, and draft redlines and comments on your turn. Drafts stay private to your side until sent.

These are app-only tools, run by a button in the view after a second confirming click: send to the counterparty, accept or reject a redline, reply in a redline thread, resolve a comment, invite a participant, open for signature, request signatures, accept the other side's company details, and sign. Each needs a key that expires after 30 minutes, is tied to you and to the agreement as shown, and reaches only the view (in result `_meta`). If the agreement changes, you have to look again. If your MCP host does not pass `_meta` to the view, the buttons stay disabled.

This depends on the host honoring app-only tool visibility and keeping `_meta` from the model.

## Tools that open a view

- `show_agreements`: your agreements
- `review_agreement`: document with tracked changes, redlines, people and signing, history
- `show_templates`: templates and a new-draft form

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
| `MCP_PUBLIC_URL` | | Public origin of this server, required for `oidc` |
| `OIDC_ISSUER_URL` | | Keycloak realm URL, required for `oidc` |
| `OIDC_JWKS_URI` | discovered | Override for the signing keys |
| `OIDC_AUDIENCE` | `bytecrunch-contracts` | Required token audience |
| `MCP_CONFIRM_SECRET` | random | 32+ characters; set it when running more than one replica |
| `MCP_ALLOW_UNAUTHENTICATED` | `false` | Allows `MCP_AUTH=none` on a non-local address. Anyone who can reach it acts with the configured token. |

## Connect from Claude (remote)

Deploy with `apps/mcp/Dockerfile` behind HTTPS, with `MCP_AUTH=oidc`. In Keycloak, add a client to the realm:

- Client ID `bytecrunch-contracts-mcp`, public (no secret), standard flow, PKCE `S256`
- Redirect URI `https://claude.ai/api/mcp/auth_callback`
- The same two protocol mappers as `bytecrunch-contracts`: audience `bytecrunch-contracts` and the `tenant_id` claim

Then in Claude add a custom connector with `https://your-mcp-host/mcp`, and put the client ID under Advanced settings. The API must accept bearer tokens from the same realm.

## Not yet verified

- Running inside Claude. The views were tested in a local MCP Apps host.
- Sign-in against a live Keycloak. Token checks are tested with a locally generated key.
- The Docker image build and `--stdio` mode.

Word document import and signing are not covered.

## Test

```sh
npm run build -w @bytecrunch/contracts-domain
npm test -w @bytecrunch/contracts-mcp
```
