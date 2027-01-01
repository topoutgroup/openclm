# Architecture

Bytecrunch Contracts is split at explicit, generated API boundaries.

```text
Browser / host application
       |
       | OIDC session or OAuth2 bearer token
       v
global account -> customer-entity membership -> TypeSpec API -> Zod validation -> domain invariants
                                              |
                     +------------------------+----------------------+
                     |                        |                      |
                 PostgreSQL             object storage        signing provider
                     |
                     +-> durable signed webhook outbox -> host system
                     +-> executed-artifact export plugins -> document systems
```

## Boundary rules

- `packages/api-spec/tsp/main.tsp` is the public HTTP contract.
- `packages/domain` owns runtime schemas and lifecycle invariants.
- API handlers parse every request before invoking domain operations.
- The UI parses API responses instead of trusting TypeScript casts.
- ByteCrunch is the platform operator. Each customer legal entity is its own tenant and contracting context; there is no ByteCrunch parent workspace in the customer model.
- Human accounts are global and may have memberships in several customer entities. Entity membership and server-side permission checks provide tenant access; the client-side entity selector is not a security boundary.
- OIDC identities use provider, issuer, and subject as their stable key. Verified email is a contact/recovery attribute and is not used as an OIDC subject.
- OIDC discovery endpoints can be overridden independently of the issuer. This supports Amazon Cognito's regional issuer plus branded Hosted UI split.
- Optional verified-domain bootstrap maps a first login into one configured customer entity. Administrators remain an explicit email allowlist; other matched users receive contract-manager and signatory roles.
- A first-time platform user can create a customer entity through the company, branding, and integration onboarding steps. The creator is the recovery administrator and may later enable that entity's own OIDC connection.
- Plugin code is installed by the deployment operator and exposed through a static catalog. Entity administrators may configure catalog entries but cannot upload executable code.
- Plugin installations are entity-owned records. Public configuration is separated from AES-256-GCM encrypted secrets; secret values and ciphertext are never returned by the HTTP API. `PLUGIN_ENCRYPTION_KEY` is independent from session signing and must remain stable across deployments.
- Participant identities are external principals keyed by customer entity, OIDC issuer, and subject. Integration/API-client identity, staff membership identity, and participant identity are separate security planes.
- Agreement participants and agreement access are separate: the participant records the role in the transaction, while durable agreement access links that participant to a global account.
- Agreement content is hashed whenever an accepted suggestion changes it.
- Executed state requires every party's minimum signature requirement and every unassigned required signature to be satisfied. Normal agreements do not impose a signing order.
- Review edits and comments are stored as private turn-scoped work until the reviewer explicitly sends the review. Agreement responses omit the active side's current-round work from the waiting party in both directions; sending the review advances the round and publishes it.
- A turn draft is always diffed cumulatively against its immutable revision. Nearby edits are grouped into one review hunk and repeated edits retain the same suggestion identity, thread, and attribution.
- Incoming redlines are projected into the active editor as the returned document version and require an explicit accept or keep-original decision. Editing the highlighted proposed wording inline instead creates an attributed counterproposal, links it to the incoming redline, and marks the earlier proposal as countered. Counterproposals travel in the next review round and do not change the accepted content hash or revision until the receiving party accepts them.
- `{{signature_blocks}}` is a structural template placeholder. The renderer replaces it with the agreement's live signature fields; the placeholder remains in the hashed agreement content while signature evidence is recorded separately against that hash.
- Entity templates support `{{sender.legal_name}}`, `{{sender.business_address}}`, `{{counterparty.legal_name}}`, and `{{counterparty.business_address}}`. Unknown values remain as template variables until confirmed; the renderer never substitutes editorial text such as “details pending.”
- A template key is stable inside one customer entity. Publishing an edit creates the next immutable version for that entity; it does not alter another entity's library or any agreement that already snapshots a template version. Agreement creation resolves the latest version of the selected key.
- Role-to-permission bundles are domain policy and live in `packages/domain`; API authorization and membership creation consume the same policy rather than maintaining parallel permission lists.
- Reopening a signing revision requires an explicit destructive confirmation from an unsigned reviewer. A participant who has already approved and signed cannot initiate reopening. Every attached signature is removed from the active document but retained in `invalidatedSignatures` with its original content hash, actor, time, and invalidation reason before a new review turn begins.
- The sender can cancel any agreement that is not fully signed (`/void`), or take a sent one back to correct it (`/reopen`). An outside signatory who has not signed can decline. Signatures given so far move to `invalidatedSignatures` and stay as evidence, and `closure` records who ended the agreement and why, visible to both sides. A review is taken back only while the other side has no unsent work, because that work is private. `apps/api/src/agreement-lifecycle.ts` holds these rules.
- PDF text is drawn with Source Serif, then Noto Sans for scripts it lacks (`apps/api/src/pdf-text.ts`). A character that no bundled font can draw, such as an emoji, is refused before a signature is recorded, so an accepted signature can always be printed. Arabic, Hebrew, Devanagari and Thai are drawn as outlines, so that text cannot be selected in the PDF.

## Authentication

Members authenticate through generic OIDC Authorization Code + PKCE. The authenticated account selects one of its active customer-entity memberships through the `X-Bytecrunch-Entity-Id` request context. Every entity-scoped request resolves and authorizes that membership on the server.

An external invitation is a bootstrap credential, not permanent access. Its first explicit exchange creates or resolves a global account, grants an agreement-specific access record, links the participant to that account, and consumes the invitation. Opening an accepted invitation requests a fresh 15-minute, single-use email challenge. This means a closed or cleared browser can recover without turning the original URL into a permanent bearer credential. Invitation URLs are never consumed by a GET, which avoids corporate link scanners accepting an invitation on the recipient's behalf.

Server integrations use entity-owned OAuth2 client credentials. `/oauth/token` issues five-minute bearer tokens for the integration API audience and only the client's configured `conditions:read` and `signing_sessions:write` scopes. Secrets are hashed at rest, displayed only on creation or rotation, and belong exclusively in the integrating backend.

The recommended participant integration is `shared_oidc`. The host backend starts a handoff using the subject from its authenticated session, but that assertion does not create a signing session by itself. Contracts performs Authorization Code + PKCE against the entity's participant OIDC plugin, verifies the ID token signature, issuer, audience, state, nonce, verified email, and exact expected subject, then stores the resulting external principal and authentication context in signature evidence. This lets Cognito or another customer identity provider remain the source of truth without asking the person to link two accounts. `host_asserted` is an explicit lower-separation alternative for integrations that own and accept the entire authentication boundary. Ordinary email invitation and passkey recovery remain independent standalone flows.

## Word documents

A template or agreement can carry a Word file. The stored .docx is the source of truth and is content-addressed through `ArtifactStorage`; `content` holds only its text, for search and field checks. Uploads are rejected if they contain macros, content linked from outside the file, unresolved tracked changes, or unknown fields.

Fields such as `{{counterparty.legal_name}}` are typed as ordinary text, in the browser or in Word, and take the formatting around them. For a preview or for signing, the API fills the fields in a copy, lays out the signature area at `{{signature_blocks}}` (or at the end), and has the converter make a PDF. A document with its own signature lines can use `{{sender.signature}}`, `{{sender.signatory_name}}`, `{{sender.signatory_title}}`, `{{sender.signatory_email}}`, `{{sender.signature_date}}` and the matching `counterparty` fields instead. They go to the first signatory of that party; anyone else still gets a block in the signature area. Marker links in the signature area become recorded positions inside that PDF. Everyone reviews that PDF, the same bytes are frozen for signing, and execution stamps the signatures onto them.

A template can have its own fields, written `{{custom.proposal_due_date}}`. They need no separate definition: the names come from the document text, the app asks for each value when an agreement is created, and the API refuses names the document does not have. Values live in `fields` on the agreement and may contain line breaks. They can be changed in a draft or during the sender's review turn, where changes wait in `fieldsDraft` like document edits. An empty field prints as a blank line, never as raw field text. Text templates support custom fields too, but fill them once, at creation, because the text is edited directly afterwards. Before a document goes out, the web app lists empty custom fields and leftover `____` lines, other than signature lines, and lets the sender continue; the API does not enforce this.

The content hash of a Word agreement covers the file's digest and the filled text. The sender's direct edits stay in `documentDraft` until they send the review.

Redlines in a Word agreement are ordinary `suggestions`: their anchors are positions in `content`, the filled text, and `docx-redlines.ts` maps those positions onto the runs of the file. The stored .docx never contains tracked changes. `GET …/redlines` hands out a filled copy in which every open suggestion is a Word tracked change, without author properties, comments or other private parts. A party edits that copy in the browser (SuperDoc's suggesting mode) or in Word and sends it back with `PUT …/redlines`. The API does not store the upload and does not trust its tracked changes: it reads the upload with all changes accepted, compares the wording with the agreement line by line, and replaces that party's unsent suggestions with the differences, so an edit made with tracking turned off is found too. Only wording is compared. Changes to formatting or pictures are dropped, which the editor says. An edit on top of the other side's open redline becomes a counterproposal, and a field value is always replaced as a whole.

Accepting a suggestion writes it into the .docx with the formatting around it, raises the revision and moves the other open anchors along. `values` on the document records the field values that `content` was filled with, so anchors also survive a changed detail. The preview shows open suggestions as struck and underlined text. Signing needs every suggestion closed, so the frozen PDF never contains any. Direct edits and redlines exclude each other: one is refused while the other is open.

## Contracts signed elsewhere

A contract signed on another platform is an `ExternalContract`, not an agreement. It has its own tables and routes (`/v1/external-contracts`), so it can never satisfy an `agreement_executed` condition, receive the platform seal or a certificate, or appear in public verification. The dashboard counts it under Executed and says how many of those were signed elsewhere. The app checks only that an uploaded file is a PDF of at most 15 MB. The PDF uses the same artifact storage as executed agreements. Reading needs `agreements.read`, adding and editing need `agreements.write`, and deleting needs `entity.manage`.

Expiry and renewal dates (`keyDates` on agreements) are private to the sender, are not part of the content hash.

An hourly check (`apps/api/src/date-reminders.ts`, run from the list in `hourly-checks.ts`) queues a notification and an email before a signed contract expires or renews. Each company chooses the lead times and which roles get them (`dateReminders` on the company, 60, 30 and 7 days by default). The id of a reminder is derived from the contract, date, lead time and recipient, so restarts and several API instances never send one twice. Days are counted in UTC.

The same hourly list runs `signer-reminders.ts`, which reminds people who still have to sign (`signerReminders` on the company, 3, 7 and 14 days after signatures were requested by default). Someone who has not opened their invitation gets a new link, which replaces the old one; anyone else gets a notification and an email that leads to their inbox. Nothing is sent more than seven days after the last step, to people who were never invited, or to people who sign inside a connected app.

## Outgoing email

Notification emails wait in `notification_outbox`. Emails that carry a link or code (invitations, access links, sign-in codes, security notices) go through `email_outbox` (`apps/api/src/email-queue.ts`). The first attempt is made at once, and later ones follow after 10 seconds, then at doubling intervals of up to an hour, until the link or code expires or two days have passed. The contents are encrypted with `PLUGIN_ENCRYPTION_KEY` and removed once the email is sent or given up. An email is dropped if its link was replaced meanwhile, and not retried if the server refuses the address. The status of the latest email is shown next to each invitation.
Bulk export and deletion (`/v1/contracts/*`) cover both kinds. The rules for what can be deleted, and what stays on record, are in [artifact storage](artifact-storage.md#exporting-and-deleting-contracts).

## Signing boundary

Signature orchestration runs through a provider interface. Opening signing freezes immutable JSON and PDF artifacts; every signer record binds the content hash, frozen PDF hash, and envelope ID. Execution renders the adopted marks and an electronic completion page into the document, applies a PAdES-B-B detached CMS organizational seal, verifies the ByteRange and CMS signature, and stores a sealed PDF, standalone completion certificate, validation report, and manifest. Finalization can resume idempotently after an adjacent storage/seal outage.

The development mode uses an ephemeral self-signed seal. Production `platform` mode requires a deployment-managed PKCS#12 key and certificate. In both cases, the seal belongs to the platform/operator and proves final-document integrity; it is not represented as the human signer's certificate, an advanced/qualified signature, a trusted timestamp, or long-term validation. Those assurance levels belong behind a QTSP/DSS provider adapter.

## Persistence roadmap

The initial PostgreSQL repository stores validated aggregate snapshots in JSONB. Lifecycle audit events and webhook delivery attempts now use separate append-only/persistent tables. Before high-volume production use, extract participants, immutable revisions, signing evidence, and signing envelopes into relational append-only tables.

Artifact bytes are accessed through a capability interface rather than a cloud SDK. Metadata retains an opaque storage key and digest. The built-in filesystem adapter supports local disks and persistent volumes; GCS, OCI Object Storage, S3-compatible stores, or permanent networks such as Arweave can provide adapters without changing agreement orchestration. See [artifact storage](./artifact-storage.md).

Executed-artifact exports are a separate plugin capability. They run only after the authoritative sealed artifact is stored, are explicitly scoped to customer-entity IDs, and use the artifact digest as their idempotency key. A downstream Google Drive copy is never treated as the legal evidence store and an export outage never rolls back execution. Additional repositories implement `ExecutedAgreementExportPlugin` without entering agreement lifecycle code.

Webhook delivery has a persistent retry queue, delivery history, SSRF-oriented production URL checks, and manual replay. Every lifecycle transition commits its agreement aggregate, audit event, and webhook deliveries in one PostgreSQL transaction. Initial agreement/invitation creation, notification enqueue, and signing-artifact creation remain adjacent idempotent workflows rather than one transaction; add explicit recovery and dead-letter operations before production use.

## Codebase boundaries

The repository is a TypeScript npm workspace: `packages/domain` owns runtime schemas and state invariants, `packages/api-spec` owns the public HTTP description, `apps/api` owns authentication, authorization, transport, orchestration, and persistence adapters, and `apps/web` owns the standalone user experience. Shared UI behavior belongs in `apps/web/src/components`, while the token and component CSS layers are kept separate from product-specific layouts. See the [design system](./design-system.md).

`apps/api/src/app.ts` is the composition root. Customer entity/membership routes and platform routes (notifications, integrations, status checks, and webhooks) live in `apps/api/src/routes` and receive their repository and orchestration dependencies explicitly. Agreement lifecycle and public-participant endpoints remain the next cohesive families to extract. Lifecycle decisions should first move into domain services with unit tests; route modules should preserve the TypeSpec boundary and avoid introducing a second source of domain truth.
