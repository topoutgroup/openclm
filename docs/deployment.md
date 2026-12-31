# Deployment guide

The first deployment should be an isolated staging environment. It can exercise the complete workflow with the development signing witness, but its agreements and signatures are test data and must never be represented as production electronic signatures.

## Runtime topology

Deploy the web image and API image behind HTTPS, with PostgreSQL, SMTP, an OIDC provider, and durable artifact storage. Build the web image with `VITE_API_URL` set to the public API origin. Give the API a persistent, writable mount at `ARTIFACT_STORAGE_PATH` and run at least one API replica.

The application is not coupled to S3. Its agreement layer uses a provider-neutral artifact capability and persists only an opaque storage key plus SHA-256 digest. The built-in `filesystem` adapter works with any durable mounted volume. A later GCS, OCI Object Storage, S3-compatible, or Arweave implementation belongs behind that interface and must define its own immutability, health, retention, and recovery behavior.

### Word documents

Word templates need a [Gotenberg](https://gotenberg.dev) service that converts .docx files to PDF. Run the pinned `gotenberg/gotenberg:8.40.0-libreoffice` image and set `DOCUMENT_CONVERTER_URL` to its address. It parses files that people upload, so put it on a private network that only the API can reach and give it no internet access; the Compose files show this. Without it, text templates keep working and creating an agreement from a Word template fails with a clear message.

The image has a fixed set of fonts. A document that uses another font is shown and signed with a substitute, which can move line and page breaks. Add licensed fonts to a derived image if your templates need them. After you change the image or its fonts, compare a known template before you use it for signing.

The browser editor is [SuperDoc](https://www.superdoc.dev). Its first load is about 9 MB compressed. The bundled `nginx.conf` compresses and caches it; do the same if you serve the web files another way. Usage telemetry is turned off in the code. The `superdoc` package is AGPL-3.0, but its document engine, `@superdoc/docx-engine`, has its own proprietary license. Review both licenses before you distribute this application or offer it to people outside your organization.

## Staging configuration

Start with [`deploy/staging.env.example`](../deploy/staging.env.example). Put populated secrets in the hosting platform's secret manager, not an environment file in the repository. Staging configuration fails closed unless it has PostgreSQL, OIDC, HTTPS browser endpoints, SMTP, non-default secrets, and non-inline artifact storage.

Use:

```dotenv
NODE_ENV=staging
SIGNING_MODE=development
PDF_SEAL_MODE=development
ARTIFACT_STORAGE_DRIVER=filesystem
ARTIFACT_STORAGE_PATH=/var/lib/bytecrunch/artifacts
```

The artifact path may be a Kubernetes persistent volume, a managed container volume, or a mounted network filesystem. Confirm that its platform-level backup, encryption, retention, replication, and residency settings match the intended test. A successful application readiness check verifies the mount is readable and writable; it does not replace a restore drill.

The web and API origins may differ. Configure the OIDC client with the exact API callback URI, the web origin, and the web origin with a trailing slash (`https://contracts.example.com/`) as the allowed post-logout redirect URI. Signing out ends the provider's session through its `end_session_endpoint` and returns there; without one, only the workspace session ends. `WEBAUTHN_RP_ID` is the web registrable host and `WEBAUTHN_ORIGIN` is its exact HTTPS origin. Set `TRUST_PROXY=true` only when the edge proxy removes client-supplied forwarding headers and writes trusted values itself.

## Deployment checks

After migrations/startup, both probes must pass:

```text
GET /health
GET /health/ready
```

Run the automated public-surface smoke check from a trusted operator machine:

```bash
DEPLOYMENT_WEB_URL=https://contracts-staging.example.com \
DEPLOYMENT_API_URL=https://api.contracts-staging.example.com \
METRICS_TOKEN='<metrics-token>' \
npm run smoke:deployment
```

Then complete the manual two-browser workflow in the README: create an entity-owned template, invite a recipient, negotiate, return through email-code login, sign in both orders, reopen before the second signature, and download the evidence artifacts. Confirm email delivery, webhook signatures/retries, dead-letter replay, tenant switching, and that `/metrics` is not reachable without its bearer token.

Run the manually dispatched **Staging DAST** GitHub workflow against these same HTTPS origins. It uses the official ZAP packaged baseline and OpenAPI scans and retains their reports as workflow artifacts. The public scan is a starting point; configure an authenticated ZAP context for staff and recipient roles before treating the DAST release gate as complete.

For a review-only production deployment, use `SIGNING_MODE=disabled` and `PDF_SEAL_MODE=disabled`. To enable the built-in ordinary electronic-signature flow, use `SIGNING_MODE=platform`, `PDF_SEAL_MODE=p12`, and mount a deployment-managed PKCS#12 document-seal credential. Startup fails closed if the path or password is absent. This produces a PAdES-B-B organizational seal over the executed PDF; it does not turn the human marks into advanced or qualified electronic signatures and does not provide B-LT/B-LTA long-term validation. Follow [production readiness](./production-readiness.md) and execute the signing test plan before enabling it.

For the concrete Cognito, Google Drive, entity bootstrap, and single-host Compose profile, see the [FiftySixty deployment guide](./fiftysixty-deployment.md). Its provider-specific values configure adapters at the edge; they do not introduce FiftySixty concepts into the CLM domain.
