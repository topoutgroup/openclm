# Identity and access roadmap

ByteCrunch operates and may host the CLM. It is not a parent workspace and is not automatically a party to customer agreements. A customer legal entity is the tenant, data boundary, template owner, and selectable contracting context. One global human account may be a member of several customer entities.

## Core records

| Record | Responsibility |
| --- | --- |
| `Account` | One human across the ByteCrunch installation |
| `AuthIdentity` | A verified way to authenticate that account, keyed by provider + issuer + subject |
| `CustomerEntity` | A paying or self-hosted customer legal entity and tenant |
| `EntityMembership` | The roles and permissions an account has for one customer entity |
| `EntityMemberInvitation` | A seven-day invitation to join one customer entity with an explicit role set |
| `AgreementParty` | An immutable snapshot of a contracting party for one agreement |
| `Participant` | A person's transactional role in one agreement |
| `AgreementAccess` | Durable account access to one participant assignment |
| `Invitation` | A short-lived bootstrap token used to claim an assignment |
| `AccessChallenge` | A short-lived, single-use return/recovery credential |
| `ExternalPrincipal` | A participant identity proven by a specific provider and stable `issuer + subject` |
| `Integration` | An entity-owned machine client, redirect allowlist, scopes, and participant identity strategy |
| `IntegrationSession` | A ten-minute, one-time bridge from an integrating backend into one participant assignment |

Customer entity membership must never be inferred from agreement onboarding. A recipient may confirm that they represent Acme for one agreement without becoming an Acme tenant administrator. Likewise, application permission to sign enables the signing action but does not itself establish legal authority to bind an entity.

## Member flow

1. Authenticate with OIDC; later versions may also support passkeys and verified email.
2. Resolve the global account by the stable authentication identity.
3. Resolve active customer-entity memberships.
4. Automatically use the only entity or restore the last authorized choice.
5. Show the company selector in the header, or in the menu on small screens, only to accounts that belong to several entities.
6. Authorize the chosen membership and permission on the server for every operation.

A verified SSO user with no memberships can create their first independent customer entity and becomes its administrator. This is customer onboarding for the hosted or self-hosted product; it does not create a ByteCrunch subsidiary or place the customer beneath a ByteCrunch workspace. A user arriving through an entity invitation accepts that scoped membership instead.

The first administrator uses the deployment's platform identity provider to create the entity, apply branding, and optionally configure enterprise OIDC. Enterprise OIDC is then reached through `/auth/sso/{entity-slug}`. Its issuer, client, endpoint overrides, encrypted client secret, and allowed verified-email domains belong to that entity. A successful entity callback grants contract-manager and signatory roles when needed; it never grants administrator. The original platform identity remains a recovery path if the customer provider is unavailable.

Company administrators control their own OIDC issuer and signing keys, so the email address and issuer it asserts are trusted only inside that company. A company SSO session therefore reaches one entity only: it cannot switch to the account's other entities, see their work in the action inbox, accept their invitations, create another entity, use the bootstrap rules, or open the Installation page. Its `AuthIdentity` is keyed by the entity as well as issuer and subject. A member of several entities signs in with the platform identity provider to move between them.

Company SSO uses a person's installation-wide `Account` only if they already belong to that company. Otherwise it creates an account that exists for that company alone, marked with `companySsoEntityId`. To let such a person also use the platform sign-in, invite their email address from **People**.

API bearer tokens need a verified email (`email_verified: true`) before they can find or create an account. Tokens without an email claim, such as those of machine clients, get an account of their own.

Templates, agreements, sender details, members, and policies follow the active entity. The template library therefore shows and versions only templates owned by the selected customer entity; publishing an edit creates a new immutable version rather than changing agreements already in progress. For platform sign-ins, the personal action inbox spans memberships so an entity switch cannot hide a required signature.

## Customer-entity invitation flow

1. An administrator opens **People**, enters the recipient's email, and selects one or more role bundles.
2. The server invalidates an older pending invitation for the same entity and email, stores only a token hash, and sends a seven-day link.
3. Opening the link previews the customer entity, masked recipient address, roles, and expiry without consuming it.
4. The recipient signs in through the configured OIDC provider. The callback requires a verified email claim and returns to the invitation. With the bundled Keycloak, someone without an account chooses **Create your account** first (see below).
5. Explicit acceptance requires an exact match with the verified invited email, creates or reactivates only that entity membership, and consumes the invitation.
6. Administrators may edit role bundles or suspend entity access. The server prevents removal or suspension of the final active administrator.

**Accounts for invited people.** Open registration stays off in the bundled Keycloak. The API has no rights there either: it only lists who asked for an account, at `GET /internal/sign-in-server/accounts`, and the `keycloak-mcp` service, which has those rights, reads that list every five seconds. It creates the user without a password and with an unverified email, and Keycloak emails a link to choose a password. Opening that link is what verifies the address, because the administrator who sent the invitation may know the invitation link too. Someone who already has a password or a linked identity is sent nothing and signs in as usual, and the page does not reveal which of the two applies. This needs a working email server and `OPENCLM_API_URL` on that service. With another identity provider, create the account there.

An entity invitation grants application access only. It does not prove that the member has legal authority to bind the entity; signing capacity and intent are captured separately per agreement.

## Recipient flow

1. The sender creates an agreement participant and sends an invitation. The link goes only to the participant's email address. The API never returns it to the sender or to a participant who nominates a signatory. In local development with no email server, the link is written to the server log; a deployed server never logs it.
2. A GET displays the invitation landing experience but does not consume the token.
3. Explicit exchange creates or resolves an account, grants `AgreementAccess`, links the participant, and consumes the invitation. It opens that one agreement only, because a link can be forwarded. The inbox and passkeys need an emailed code, an emailed return link or an existing passkey.
4. The recipient reviews and signs in an agreement-scoped session.
5. If the browser/session is lost, reopening the accepted invitation sends a fresh 15-minute access email.
6. The fresh link is consumed once and restores access through the durable assignment.

Recipients can also open `/inbox` and request a six-digit email code. The request response does not reveal whether an account or assignment exists. Challenges expire after ten minutes, lock after five failed attempts, are throttled per address, and are stored as keyed hashes rather than plaintext codes. Successful verification creates an eight-hour account-level recipient session. Selecting an inbox item then creates the existing agreement-scoped participant session, preserving the narrow authorization boundary.

After verified email access, a recipient can enroll one or more discoverable WebAuthn passkeys. Registration and authentication require authenticator user verification, validate the expected relying-party ID and origin, persist credential counters, and never store private-key material. Authentication is username-less: the signed credential identifies the account, then the server creates the same narrow recipient session. An emailed return link also creates this inbox session; an original invitation does not.

Passkeys added in this inbox never count towards a company's signing rule (see **Two-factor or passkey signing**), because a mailbox alone can add them. Credential revocation history remains future work. Production deployments must set `WEBAUTHN_RP_ID` to their registrable host and `WEBAUTHN_ORIGIN` to the exact HTTPS browser origin; localhost works without HTTPS for local development.

## Integrated participant flow

Three identities must not be conflated:

1. The ByteCrunch platform/operator identity authenticates hosted-service administrators and recovery operators.
2. Entity workforce SSO authenticates employees who manage that entity's templates, agreements, members, and branding.
3. Participant OIDC authenticates customers or counterparties arriving from an integrated product. It creates agreement access, not entity membership.

For `shared_oidc`, an entity administrator enables **Customer identity (OIDC)** with a dedicated confidential authorization-code client and creates a separate API client for the product backend. The backend obtains a five-minute machine token using client credentials, then requests a signing handoff using the subject already present in its authenticated server session. Contracts redirects the browser to the customer provider with state, nonce, and PKCE and accepts the handoff only when the signed ID token has the configured issuer and audience and its `sub` exactly matches the requested subject. The resulting `(issuer, subject)` is the durable identity; verified email and display name are attributes that may change.

Condition checks use the same API client and subject. The server resolves that subject only within the client entity and configured issuer. Unknown subjects return `met: false`, never a person lookup or agreement list. The response is non-cacheable and includes a decision ID for correlation. The host application decides whether that result unlocks a feature; Contracts contains no feature- or data-room-specific authorization policy.

This direct federation avoids a user-visible account-linking ceremony when the same Cognito session already authenticates the host. Explicit account linking remains reserved for future migrations where two genuinely independent identities must be joined with proof from both sessions.

## Roles and permissions

Initial role bundles are administrator, template manager, contract manager, signatory, and viewer. Runtime permissions are explicit: entity/member management, template read/write, agreement read/write, and agreement signing. Entity-scoped route families enforce these membership permissions, and administrators can invite members and assign multiple bundles. A staff signature additionally requires the signer to be one of the people chosen to sign the agreement for the company, linked to the authenticated account; entity-level signing permission cannot be used to sign as another participant. Custom roles, invitation revoke/resend controls, recent-authentication policy, and broader resource-level authorization coverage remain future milestones.

## Contracts inside the company

These rules apply to the company that owns a contract. The counterparty sees none of it. Contracts signed elsewhere follow the same owner and access rules.

- **Owner.** Whoever creates a contract looks after it and gets its notifications. The owner or an administrator can hand it to a colleague who can edit contracts. If the owner leaves the company, administrators get the notifications.
- **Who signs.** Anyone who can edit the contract can choose one or more colleagues with signing permission, until the first signature. After that, the contract has to be reopened for changes. All of them must sign.
- **Access.** Every member with `agreements.read` sees a contract unless the owner or an administrator limits it. A limited contract is open to its owner, its signers, the people asked to approve it, the people listed and administrators. For everyone else the API answers 404, as if it did not exist. Reading a contract does not allow editing it; that still needs `agreements.write`.
- **Approval.** Anyone who can edit a contract can ask up to 20 colleagues to approve it. Everyone asked must approve before the company can send the contract for signature or sign it. An approval covers one exact text: any later edit cancels it. Nobody can approve a request they made, and an answer is final. The requester, the owner or an administrator can withdraw a request.
- **Company rules.** Under **Settings, Contract rules**, administrators can require approval by someone on a list for every contract, and make new contracts limited by default. Both are off to begin with, and changing them does not change who sees existing contracts.

The counterparty can still open signing and sign before the company has approved. The company's own signature waits for the approval.

### Two people saving at once

Every agreement has a `version` that goes up with each save. A save based on an older version is refused with 409 (`agreement_changed`), so nobody overwrites a colleague's change without seeing it. Text and field edits also send the copy they started from: changes in different places are combined, and only overlapping ones are refused. API clients can send `If-Match: "<version>"` on any `/v1/agreements/{id}` request to act only on the version they read. Without it, single requests work as before.

## Installation owners

Installation owners manage settings that apply to every company on the deployment, such as the product name. The role is separate from company administrator and grants no access to any company's agreements.

Name the first owners in `INSTALLATION_OWNER_EMAILS` (comma-separated). They can add more owners under **Installation** in the app. Owners named on the server cannot be removed in the app, so the variable is also the recovery path if every other owner has left. Every change is stored with the person who made it.

Owner access requires a verified email from the deployment's own identity provider. Company SSO sessions never receive it, because company administrators control that provider's issuer and keys. Sessions created before this feature was deployed must sign in again.

## Product brand

Under **Installation**, an owner sets the product name, horizontal logo, square symbol (also the browser tab icon), two colours, support email, footer text and source code link. They apply to sign-in, the recipient inbox, onboarding, passkey prompts and emails that belong to no company. A company's own name, colours and square symbol (as the tab icon) still win inside its workspace, on the agreements and invitations it sends, and on its completion certificates.

These values are readable without signing in, because the sign-in page needs them. The source code link stays visible because the AGPL requires offering users the source of the version you run; change it if you run a modified copy.

**Emails and PDFs** carry the logo too: the wide logo if there is one, otherwise the square symbol next to the name. A company with any branding of its own never gets the installation's logo. In a signed PDF the logo is on the completion record and the certificate, not on the contract pages, which stay exactly as they were signed. Logos are converted to PNG on the server, and one that would vanish against the background gets a contrasting panel. One upload is enough: SVG stays SVG on screen. An SVG with live text depends on fonts that the server and other visitors may not have, so the browser turns it into a large PNG when it is picked. One saved through the API with live text shows the name instead in emails and PDFs.

**The bundled Keycloak sign-in pages** use the theme in `infra/keycloak/theme/openclm`, which reads the brand from `API_URL` in the visitor's browser, so a change shows without a restart. If the API does not answer, they show the last known brand or the realm's `displayName`. `infra/keycloak/enable-mcp.mjs` switches the theme on for an existing realm, unless an administrator already chose another one. If you run your own Keycloak, copy the theme to its `themes` folder and set `API_URL` for it.

**The bundled Keycloak's own emails**, such as password resets, and the name in authenticator apps and passkey prompts, follow the same settings. With `OPENCLM_API_URL` set, `enable-mcp.mjs` keeps running and copies the product name, logo, colour, support email and email server from the app to the realm, usually within 30 seconds of a change. Keycloak needs its own copy of the email password and stores it in its database without encrypting it, unlike the app. A name, email theme or email server that an administrator set by hand in Keycloak is left alone; clear it there to follow the app again. The logo in these emails is a linked image, because Keycloak cannot attach one, so some mail programs show the name until images are allowed. Authenticator entries that people already have keep their old name.

The script reads these settings from `/internal/sign-in-server`, which needs the OIDC client secret and refuses requests that came through a proxy.

New signed PDFs and certificates show each signer's email address. Documents that are already sealed are not changed.

## First-run setup

An installation owner sees a setup screen until it is finished: company details, brand, email server and invitations. Set `INSTALLATION_OWNER_EMAILS` before the first start so that only you can complete it. It can be run again from **Installation**.

Email settings can be changed later under **Installation**, which also sends a test message to you. Settings saved in the app take priority over `SMTP_HOST` and its companions, which the form uses as its starting point; **Use server settings** goes back to them. The password is encrypted with `PLUGIN_ENCRYPTION_KEY` and is never returned by the API. A deployed server now starts without `SMTP_HOST`; until email is set up, anything that needs to send fails with a message saying so.

The sign-in accounts live in the identity provider. The bundled Keycloak realm contains demo users with public passwords: remove them before real use.

## Seal and retention settings

Under **Installation**, an owner can change the name, location and contact written into each PDF seal, and how many days signed files are kept. Until they save, the server's `PDF_SEAL_NAME`, `PDF_SEAL_LOCATION`, `PDF_SEAL_CONTACT` and `ARTIFACT_RETENTION_DAYS` apply; **Use server settings** goes back to them. Changes affect new documents only. The certificate, its password and its own name stay on the server.

## Two-factor or passkey signing

A company administrator can turn on **Require 2FA or a passkey to sign** under **Settings, Signing**. It covers the company's own active members when they sign its agreements, whether from the workspace or from an emailed link. Everyone else signs as before.

A member meets the rule in one of two ways:

- **Passkey.** They add one under **Settings, Signing** and confirm with it for each signature. The confirmation is tied to that agreement, person, revision and content, and works once. The signature record says `passkey` with the time.
- **Two-factor sign-in.** The identity provider reports it in the standard `amr` claim: `mfa`, `hwk`, `swk` or `sc`, or a password or PIN together with a one-time code or biometric. The signature record says `oidc_mfa`. The setup script in `infra/keycloak/enable-mcp.mjs` makes the bundled Keycloak report it. A provider that sends no `amr` claim is treated as single-factor. This way covers the workspace only; an emailed link always asks for the passkey.

Adding the first passkey rests on the person's ordinary sign-in, so turn the rule on and have members add theirs promptly. After that, adding or removing a passkey, or changing the rule, needs an existing passkey or a two-factor sign-in, and the member gets an email about each passkey change. Someone who lost their device can sign in with two factors, or an administrator can use **Reset passkeys** under **People** (an installation owner, if the person also belongs to another company). API and assistant tokens cannot manage passkeys or meet the rule. A passkey added through company SSO counts for that company only.

## Signing assurance

Signing must bind explicit intent and claimed capacity to an immutable document hash. Production evidence should record the signer account and participant, customer entity and party snapshot, authentication method and age, consent text, UTC time, document hash, and relevant audit events. Any document change invalidates attached signatures.

Development uses an ephemeral witness and self-signed seal. Production platform mode records the authenticated human ceremony and applies a PAdES-B-B organizational seal with a deployment-owned certificate. It is not represented as AES/QES, signer-owned certificate identity, or long-term validation. Higher-assurance signatures belong behind a QTSP/provider boundary and require jurisdiction-specific review.
