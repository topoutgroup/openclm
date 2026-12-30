import "@typespec/http";
import "@typespec/openapi3";

using TypeSpec.Http;

@service(#{ title: "Bytecrunch Contracts API" })
@server("http://localhost:3001", "Local development")
namespace Bytecrunch.Contracts;

model ContractsOAuth2 is OAuth2Auth<[
  {
    type: OAuth2FlowType.clientCredentials;
    tokenUrl: "http://localhost:8080/realms/bytecrunch/protocol/openid-connect/token";
    scopes: [
      "agreements:read",
      "agreements:write",
      "templates:read",
      "templates:write",
      "webhooks:manage",
    ];
  }
]>;

model IntegrationOAuth2 is OAuth2Auth<[
  {
    type: OAuth2FlowType.clientCredentials;
    tokenUrl: "http://localhost:3001/oauth/token";
    scopes: ["conditions:read", "signing_sessions:write"];
  }
]>;

enum AgreementStatus {
  draft,
  in_review,
  ready_for_signature,
  out_for_signature,
  partially_signed,
  executed,
  declined,
  voided,
  expired,
}

enum ParticipantRole { owner, reviewer, signatory }
enum ParticipantStatus { not_invited, invited, reviewed, signed, declined }
enum SuggestionStatus { open, accepted, rejected, countered }
enum RequirementOperator { all, any }
enum PartyRole { sender, counterparty }
enum PartyStatus { invited, onboarding, reviewing, ready, signing, executed }
enum SigningCapacity { authorized_representative, director, officer, personally, other }
enum ParticipantPermission { read, comment, suggest, sign, nominate_signatory }
enum EntityVerificationStatus { unconfirmed, confirmed, change_pending }
enum ReviewAssignee { sender, counterparty }

model ErrorResponse {
  error: string;
  message: string;
  issues?: string[];
}

model HealthResponse {
  status: "ok";
  version: string;
  storage: "memory" | "postgres";
}

model ReadinessResponse {
  status: "ready" | "not_ready";
  checks: {
    persistentStorage: boolean;
    storageReachable: boolean;
    artifactStorage: boolean;
    externalArtifactStorage: boolean;
    oidc: boolean;
    safeSigningConfiguration: boolean;
  };
}

model WordDocument {
  sha256: string;
  fileName: string;
  sizeBytes: int32;
}

/** The text keeps its unfilled fields. */
model AgreementDocument {
  ...WordDocument;
  text: string;
  /** The field values that the agreement's `content` was filled with. */
  values: Record<string>;
}

/** An unencrypted .docx file without macros or tracked changes, 15 MB at most. */
model UploadWordDocument {
  fileName: string;
  contentBase64: string;
}
/** `basedOnSha256` is the file the edit started from. If someone saved a newer one, the answer is 409. */
model SaveAgreementDocument { ...UploadWordDocument; basedOnSha256?: string; }

model Template {
  id: string;
  key: string;
  name: string;
  version: int32;
  description: string;
  /** For a Word template, the text of the document. */
  content: string;
  document: WordDocument | null;
  createdAt: utcDateTime;
}

model CreateTemplate {
  key: string;
  name: string;
  description?: string;
  /** Send either content or document. */
  content?: string;
  document?: UploadWordDocument;
}

model Participant {
  id: string;
  personId: string | null;
  externalSubjectId: string | null;
  externalPrincipalId: string | null;
  email: string;
  name: string;
  role: ParticipantRole;
  required: boolean;
  status: ParticipantStatus;
  signedAt: utcDateTime | null;
  signature: SignatureRecord | null;
  partyId: string | null;
  title: string | null;
  capacity: SigningCapacity | null;
  authorityConfirmed: boolean;
  onboardingCompletedAt: utcDateTime | null;
  permissions: ParticipantPermission[];
}

union SignatureInput {
  typed: { method: "typed"; typedName: string; imageDataUrl: null; },
  drawn: { method: "drawn"; typedName: string; imageDataUrl: string; },
}
model SignatureRecord {
  method: "typed" | "drawn";
  typedName: string;
  imageDataUrl: string | null;
  signedContentSha256: string;
  signedArtifactSha256: string | null;
  signingEnvelopeId: string | null;
  signedAt: utcDateTime;
  provider: "development_witness" | "platform_electronic_signature" | "external_provider";
  providerSignatureId: string | null;
  authenticationMethod: "development" | "oidc" | "oidc_mfa" | "invitation" | "email_code" | "passkey" | "integration_handoff" | "federated_oidc";
  authenticationIssuer: string | null;
  authenticationSubject: string | null;
  authenticationTime: utcDateTime | null;
  consentText: string;
  consentVersion: string;
}
model InvalidatedSignature { participantId: string; participantName: string; signature: SignatureRecord; invalidatedAt: utcDateTime; invalidatedByParticipantId: string; reason: "review_reopened" | "agreement_voided" | "agreement_declined"; }
model AgreementClosure { side: "sender" | "counterparty"; byName: string; reason: string | null; at: utcDateTime; }
model CloseAgreement { reason?: string; }
model SigningEnvelope { id: string; revision: int32; contentSha256: string; signingArtifactId: string; signingArtifactSha256: string; status: "active" | "invalidated" | "executed"; frozenAt: utcDateTime; invalidatedAt: utcDateTime | null; }

model CreateParticipant {
  email: string;
  name?: string;
  role: ParticipantRole;
  required: boolean;
  title?: string;
  permissions?: ParticipantPermission[];
}

model LegalEntity {
  id: string;
  externalId: string | null;
  legalName: string | null;
  businessAddress: string | null;
  registrationNumber: string | null;
  jurisdiction: string | null;
  verificationStatus: EntityVerificationStatus;
  proposedDetails: EntityDetails | null;
}

model EntityDetails { legalName: string; businessAddress: string | null; registrationNumber: string | null; jurisdiction: string | null; }

model AgreementParty {
  id: string;
  role: PartyRole;
  entity: LegalEntity;
  status: PartyStatus;
  minimumSignatures: int32;
}

model CreateLegalEntity {
  externalId?: string;
  legalName?: string;
  businessAddress?: string;
  registrationNumber?: string;
  jurisdiction?: string;
}

model CreateAgreementParty {
  role: PartyRole;
  entity: CreateLegalEntity;
  minimumSignatures?: int32;
  participants: CreateParticipant[];
}

model Suggestion {
  id: string;
  agreementId: string;
  authorSubjectId: string;
  originalText: string;
  replacementText: string;
  comment: string;
  anchor: RedlineAnchor | null;
  messages: ThreadMessage[];
  mentions: Mention[];
  reviewRound: int32;
  inResponseToSuggestionIds: string[];
  counteredBySuggestionId: string | null;
  status: SuggestionStatus;
  createdAt: utcDateTime;
  resolvedAt: utcDateTime | null;
}
model RedlineAnchor { start: int32; end: int32; revision: int32; prefix: string; suffix: string; }
model ThreadMessage { id: string; authorId: string; authorName: string; body: string; mentions: Mention[]; createdAt: utcDateTime; }
model Mention { participantId: string; displayName: string; }
model DocumentComment { id: string; authorId: string; authorName: string; body: string; status: "open" | "resolved"; messages: ThreadMessage[]; mentions: Mention[]; reviewRound: int32; createdAt: utcDateTime; resolvedAt: utcDateTime | null; }
model ReviewTurn { round: int32; assignedTo: ReviewAssignee; sentBy: string; message: string; sentAt: utcDateTime; returnedAt: utcDateTime | null; }

model Agreement {
  id: string;
  tenantId: string;
  externalId: string | null;
  title: string;
  templateKey: string;
  templateVersion: int32;
  status: AgreementStatus;
  revision: int32;
  content: string;
  contentSha256: string;
  document: AgreementDocument | null;
  /** The sender's unsent edits. Always null for a counterparty. */
  documentDraft: AgreementDocument | null;
  /** Values for the template's own fields, by name: `buyer` fills `{{custom.buyer}}`. */
  fields: Record<string>;
  /** The sender's unsent changes to the fields. Always null for a counterparty. */
  fieldsDraft: Record<string> | null;
  participants: Participant[];
  parties: AgreementParty[];
  suggestions: Suggestion[];
  documentComments: DocumentComment[];
  reviewRound: int32;
  reviewAssignedTo: ReviewAssignee | null;
  reviewHistory: ReviewTurn[];
  createdByParticipantId: string | null;
  integrationContext: IntegrationContext | null;
  metadata: Record<string>;
  createdAt: utcDateTime;
  updatedAt: utcDateTime;
  executedAt: utcDateTime | null;
  /** The sender's own tracking dates. Always null for a counterparty. */
  keyDates: KeyDates | null;
  signatureNotificationsSentAt: utcDateTime | null;
  invalidatedSignatures: InvalidatedSignature[];
  signingEnvelope: SigningEnvelope | null;
  closure: AgreementClosure | null;
  verificationCode: string | null;
  /** Goes up with every save. Send it in `If-Match` to be told when someone else changed the agreement first. */
  version: int32;
  /** Who in the company looks after the agreement; null means whoever created it. Always null for a counterparty. */
  ownerAccountId: string | null;
  /** Who in the company can open the agreement. A counterparty never sees the company's choice. */
  access: ContractAccess;
  /** Internal approval requests, oldest first. Always empty for a counterparty. */
  approvals: Approval[];
}

enum ContractVisibility { company, restricted }
/** With `restricted`, only the owner, the company's signers, people asked to approve, administrators and the listed accounts can open the contract. */
model ContractAccess { visibility: ContractVisibility; accountIds: string[]; }
model ContractRules {
  /** Someone on the approver list must approve the exact text before the company sends it for signature or signs it. */
  approvalRequired: boolean;
  approverAccountIds: string[];
  newContractVisibility: ContractVisibility;
}
enum ApprovalDecision { approved, changes_requested }
model Approver { accountId: string; name: string; email: string; decision: ApprovalDecision | null; note: string; decidedAt: utcDateTime | null; listed: boolean; }
/** Covers one exact text. Any later edit leaves it behind. */
model Approval { id: string; contentSha256: string; revision: int32; requestedBy: { accountId: string; name: string; }; requestedAt: utcDateTime; message: string; approvers: Approver[]; withdrawnAt: utcDateTime | null; }
model RequestApproval { @minItems(1) @maxItems(20) approverAccountIds: string[]; @maxLength(2000) message?: string; }
/** `note` is required when changes are requested. `contentSha256` is the text that was read. */
model DecideApproval { decision: ApprovalDecision; @maxLength(2000) note?: string; contentSha256: string; }
model ChangeOwner { accountId: string; }
model ChangeSigners { @minItems(1) @maxItems(10) accountIds: string[]; }
/** Someone in the company who can open contracts. */
model Colleague { accountId: string; name: string; email: string; canWrite: boolean; canSign: boolean; isAdministrator: boolean; }

model KeyDates { expiresOn: plainDate | null; renewsOn: plainDate | null; }
model UpdateKeyDates { expiresOn?: plainDate | null; renewsOn?: plainDate | null; }

model UploadContractPdf { fileName: string; contentBase64: string; }
/** What the company wants on one contract topic. */
model CompanyPosition {
  @maxLength(100) topic: string;
  /** What the company asks for. */
  @maxLength(2000) standard: string;
  /** What it can accept instead. */
  @maxLength(2000) fallback?: string | null;
  /** What it does not agree to. */
  @maxLength(2000) `never`?: string | null;
}
model CompanyPositions { positions: CompanyPosition[]; updatedBy: string | null; updatedAt: utcDateTime | null; }
/** Replaces the whole list. Send the `updatedAt` you last read; if someone changed the list since then, the answer is 409. */
model UpdateCompanyPositions { @maxItems(60) positions: CompanyPosition[]; updatedAt: utcDateTime | null; }
model ExternalContractFile { fileName: string; sha256: string; sizeBytes: int32; }
model ExternalContractInput {
  title: string;
  counterparty: string;
  /** Where it was signed, such as DocuSign or on paper. */
  platform: string;
  signedOn: plainDate;
  /** Web address of the contract on the other platform. */
  link?: url | null;
  reference?: string | null;
  notes?: string | null;
  expiresOn?: plainDate | null;
  renewsOn?: plainDate | null;
}
/** Needs a link, a PDF, or both. */
model CreateExternalContract { ...ExternalContractInput; file?: UploadContractPdf; }
/** Replaces every detail. Leave `file` out to keep the stored PDF, or send null to remove it. */
model UpdateExternalContract { ...ExternalContractInput; file?: UploadContractPdf | null; /** The `updatedAt` last read. If the record changed since then, the answer is 409. */ basedOnUpdatedAt?: utcDateTime; }
/** A contract signed outside this app. The app did not witness the signatures and never seals or verifies it. */
model ExternalContract {
  id: string;
  tenantId: string;
  title: string;
  counterparty: string;
  platform: string;
  signedOn: plainDate;
  link: url | null;
  reference: string | null;
  notes: string | null;
  ...KeyDates;
  file: ExternalContractFile | null;
  addedBy: string;
  createdAt: utcDateTime;
  updatedBy: string;
  updatedAt: utcDateTime;
  ownerAccountId: string | null;
  access: ContractAccess;
}

enum ContractKind { agreement, external }
model ContractRef { kind: ContractKind; id: string; }
model SelectedContracts { @minItems(1) @maxItems(500) contracts: ContractRef[]; }
model DeleteContracts { ...SelectedContracts; confirmation: "DELETE_PERMANENTLY"; }
/** `reason` says why a contract has to stay, and is null when it can be, or was, deleted. */
model ContractDeletionResult { ...ContractRef; title: string | null; reason: string | null; }
/** What is kept after a contract is deleted. */
model ContractDeletion {
  id: string;
  tenantId: string;
  kind: ContractKind;
  contractId: string;
  title: string;
  counterparty: string | null;
  status: AgreementStatus | null;
  signedOn: plainDate | null;
  fileSha256: string | null;
  deletedBy: string;
  deletedAt: utcDateTime;
}

model CreateAgreement {
  title: string;
  templateKey: string;
  externalId?: string;
  participants?: CreateParticipant[];
  parties?: CreateAgreementParty[];
  metadata?: Record<string>;
  fields?: Record<string>;
}

/** `base` holds the values the change started from, so a colleague's changes to other fields are kept. */
model UpdateAgreementFields { fields: Record<string>; base?: Record<string>; }

model CreateSuggestion {
  authorSubjectId: string;
  originalText: string;
  replacementText: string;
  comment?: string;
  anchor?: { start: int32; end: int32; };
}
model ExternalSuggestion {
  originalText: string;
  replacementText: string;
  comment?: string;
  anchor?: { start: int32; end: int32; };
}
model ThreadMessageInput { body: string; }
model UpdateSuggestion { replacementText: string; comment?: string; }
model UpdateDocumentComment { body: string; }
model SendReview { message?: string; }
/** `base` is the text the edit started from, so a colleague's changes elsewhere are kept. Overlapping edits answer 409. */
model UpdateReviewDraft { content: string; base?: string; }
model ReopenReview { invalidateSignatures: true; confirmation: "VOID_SIGNATURES_AND_REOPEN"; }

model ResolveSuggestion {
  resolution: "accepted" | "rejected";
}

model SignAgreement {
  participantId: string;
  intentConfirmed: true;
  signature?: SignatureInput;
  /** The text that was read. If the agreement changed since then, the answer is 409. */
  contentSha256?: string;
  @doc("Needed when the company requires its members to confirm with a passkey.")
  passkey?: VerifyPasskey;
}

enum AgreementConditionKind {
  subjectSigned: "subject_signed",
  agreementExecuted: "agreement_executed",
}

model AgreementCondition {
  kind: AgreementConditionKind;
  templateKey: string;
  minimumVersion?: int32;
}

model EvaluateConditions {
  integrationKey: string;
  subject: string;
  conditions: AgreementCondition[];
  operator?: RequirementOperator;
}

model ConditionResult {
  kind: AgreementConditionKind;
  templateKey: string;
  minimumVersion: int32;
  met: boolean;
  status?: AgreementStatus;
  agreementId?: string;
  templateVersion?: int32;
  signedAt?: utcDateTime | null;
  executedAt?: utcDateTime | null;
}

model ConditionEvaluation {
  decisionId: string;
  integrationKey: string;
  issuer: string;
  subject: string;
  met: boolean;
  operator: RequirementOperator;
  evaluatedAt: utcDateTime;
  conditions: ConditionResult[];
}

model CreateWebhook {
  url: url;
  events: string[];
}

model WebhookEndpoint {
  id: string;
  url: url;
  events: string[];
  @doc("A paused endpoint receives nothing, including retries.") enabled: boolean;
  @doc("False for endpoints made before each had its own signing secret. Rotate the secret to give it one.") hasOwnSecret: boolean;
  createdAt: utcDateTime;
}

@doc("Events are signed as HMAC-SHA256 of `{x-bytecrunch-timestamp}.{body}`, sent as `v1=<hex>` in x-bytecrunch-signature. The secret is shown only here.")
model WebhookEndpointWithSecret { ...WebhookEndpoint; signingSecret: string; }

model UpdateWebhook { url: url; events: string[]; enabled: boolean; }

model WebhookDelivery {
  id: string;
  tenantId: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  url: url;
  payload: string;
  status: "pending" | "sending" | "delivered" | "failed" | "dead_letter";
  attempts: int32;
  nextAttemptAt: utcDateTime;
  responseStatus: int32 | null;
  lastError: string | null;
  createdAt: utcDateTime;
  deliveredAt: utcDateTime | null;
}

model AgreementAuditEvent {
  id: string;
  tenantId: string;
  agreementId: string;
  type: string;
  revision: int32;
  status: AgreementStatus;
  contentSha256: string;
  eventSha256: string;
  /** Who acted, where recorded. */
  actorName?: string;
  detail?: string;
  createdAt: utcDateTime;
}

model AgreementArtifact {
  id: string;
  tenantId: string;
  agreementId: string;
  kind: "signing_snapshot" | "signing_pdf" | "executed_pdf" | "completion_certificate" | "completion_manifest" | "validation_report";
  revision: int32;
  contentSha256: string;
  artifactSha256: string;
  mediaType: string;
  fileName: string;
  retentionUntil: utcDateTime | null;
  legalHold: boolean;
  createdAt: utcDateTime;
}

model FileContentResponse {
  @header("content-type") contentType: string;
  @header("content-disposition") contentDisposition: string;
  @body body: bytes;
}
model ArtifactContentResponse {
  @header("content-type") contentType: string;
  @header("content-disposition") contentDisposition: string;
  @header("x-content-sha256") contentSha256: string;
  @body body: bytes;
}
model PublicVerification {
  schemaVersion: int32; status: "executed"; title: string; agreementId: string; revision: int32; executedAt: utcDateTime;
  contentSha256: string; parties: { role: PartyRole; legalName: string | null; }[];
  signers: { name: string; partyRole: PartyRole | null; signedAt: utcDateTime; }[];
  executedPdf: { sha256: string; downloadUrl: string; } | null;
  validation: Record<unknown> | null;
}

model Invitation {
  id: string;
  tenantId: string;
  agreementId: string;
  participantId: string;
  email: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: utcDateTime;
  createdAt: utcDateTime;
  acceptedAt: utcDateTime | null;
  acceptedByAccountId: string | null;
  recoverySentAt: utcDateTime | null;
  emailStatus?: EmailStatus;
}

/** What happened to the email. Failed sends are tried again until the link in them expires; `refused` means the address was turned down. */
enum EmailStatus { sending, retrying, sent, refused, failed }

model ExchangeInvitation { token: string; }
model ExchangeResult { accepted: true; }
model RecoveryRequired { accepted: false; verificationRequired: true; message: string; }
enum EntityRole { administrator, template_manager, contract_manager, signatory, viewer }
enum EntityPermission { entity_manage: "entity.manage", members_manage: "members.manage", templates_read: "templates.read", templates_write: "templates.write", agreements_read: "agreements.read", agreements_write: "agreements.write", agreements_sign: "agreements.sign" }
model EntityBranding {
  displayName: string | null;
  primaryColor: string;
  secondaryColor: string;
  @doc("Compact square company symbol used when space is constrained. Accepts PNG, JPEG, WebP, or safe self-contained SVG data URLs.")
  logoDataUrl: string | null;
  @doc("Complete horizontal company lockup containing its symbol and name. Accepts PNG, JPEG, WebP, or safe self-contained SVG data URLs.")
  markDataUrl: string | null;
}
@doc("Emails before a signed contract expires or renews. Leave daysBefore empty to send none.")
model DateReminders { @maxItems(6) daysBefore: int32[]; @minItems(1) roles: ("administrator" | "contract_manager")[]; }
@doc("Days after signatures were requested on which people who have not signed get a reminder. Empty turns them off.")
model SignerReminders { @maxItems(6) daysAfter: int32[]; }
model CustomerEntity { id: string; slug: string; legalName: string; businessAddress: string | null; registrationNumber: string | null; jurisdiction: string | null; branding: EntityBranding; @doc("Members must confirm with a passkey, or be signed in with two factors, to sign.") requireStrongSigning: boolean; dateReminders: DateReminders; signerReminders: SignerReminders; contractRules: ContractRules; createdAt: utcDateTime; }
model CreateCustomerEntity { slug: string; legalName: string; businessAddress?: string; registrationNumber?: string; jurisdiction?: string; }
enum PluginKey { google_drive: "google-drive", enterprise_oidc: "enterprise-oidc", participant_oidc: "participant-oidc" }
model PluginField { key: string; label: string; kind: "text" | "url" | "email" | "password" | "textarea" | "string_list"; required: boolean; secret: boolean; help: string; }
model PluginManifest { key: PluginKey; name: string; description: string; capability: "executed_agreement_export" | "identity_provider" | "participant_identity_provider"; fields: PluginField[]; }
model PluginInstallation { id: string; entityId: string; pluginKey: PluginKey; status: "configured" | "enabled" | "disabled" | "error"; configuration: Record<unknown>; configuredSecretFields: string[]; lastCheckedAt: utcDateTime | null; lastError: string | null; createdAt: utcDateTime; updatedAt: utcDateTime; }
model ConfigurePluginInstallation { configuration: Record<unknown>; enabled?: boolean; }
model EntityMembershipRecord { id: string; accountId: string; entityId: string; roles: EntityRole[]; permissions: EntityPermission[]; status: "invited" | "active" | "suspended"; createdAt: utcDateTime; }
model EntityMembership is EntityMembershipRecord { entity: CustomerEntity; }
model CurrentAccount { id: string; email: string; name: string; activeEntityId: string | null; entities: EntityMembership[]; scopes: string[]; @doc("Whether this account may manage installation settings.") installationOwner: boolean; @doc("True for an installation owner until first-run setup is finished.") setupRequired: boolean; }
model InstallationSettings { @doc("Shown wherever a company has not set its own name.") @minLength(1) @maxLength(60) productName: string; @doc("Shown on the sign-in page.") logoDataUrl: string | null; @doc("Square symbol, also the browser tab icon.") iconDataUrl: string | null; accentColor: string; secondaryColor: string; supportEmail: string | null; footerText: string | null; @doc("Where users can get the source code of this version.") sourceUrl: url; }
model PublicInstallation { ...InstallationSettings; environment: "development" | "test" | "staging" | "production"; }
model UpdateInstallationSettings { @minLength(1) @maxLength(60) productName: string; logoDataUrl?: string | null; iconDataUrl?: string | null; accentColor?: string; secondaryColor?: string; supportEmail?: string | null; @minLength(1) @maxLength(160) footerText?: string | null; sourceUrl?: url; }
model EmailSettings { host: string; port: int32; security: "starttls" | "tls" | "none"; username: string; from: string; }
model EmailSettingsView { ...EmailSettings; passwordSet: boolean; }
model UpdateEmailSettings { ...EmailSettings; @doc("Omit to keep the saved password for the same server and user.") password?: string; }
model SigningSettings { @doc("Shown in a PDF reader's signature panel.") @minLength(1) @maxLength(120) sealName: string; @maxLength(120) sealLocation: string; @maxLength(320) sealContact: string; @doc("Recorded on each new file as the earliest date it may be deleted. Nothing is deleted automatically.") @minValue(1) @maxValue(36500) retentionDays: int32; }
model PasskeySummary { id: string; name: string; createdAt: utcDateTime; lastUsedAt: utcDateTime | null; }
model PasskeyOverview { passkeys: PasskeySummary[]; @doc("Whether this person can already confirm who they are.") canConfirm: boolean; strongSignIn: boolean; canSetUpAuthenticator: boolean; signInAgainPath: string | null; }
model SigningPrompt { required: boolean; hasPasskey: boolean; prompt: PasskeyOptions | null; }
model Confirmation { @doc("An answer to the prompt from /v1/passkeys/confirm. Not needed after a two-factor sign-in.") proof?: VerifyPasskey; }
model UpdateSigningRule { ...Confirmation; requireStrongSigning: boolean; }
model UpdateEntityProfile { legalName: string; businessAddress: string | null; registrationNumber: string | null; jurisdiction: string | null; }
model InstallationOwner { email: string; @doc("Owners set on the server cannot be removed through the API.") source: "server" | "app"; addedBy: string | null; addedAt: utcDateTime | null; }
model InstallationChange { field: string; before: string | null; after: string | null; }
model InstallationAuditEvent { id: string; type: "settings.updated" | "owner.added" | "owner.removed" | "email.updated" | "signing.updated" | "setup.completed"; actorAccountId: string; actorEmail: string; changes: InstallationChange[]; createdAt: utcDateTime; }
model Installation { settings: InstallationSettings; owners: InstallationOwner[]; history: InstallationAuditEvent[]; email: EmailSettingsView | null; emailFromServer: boolean; @doc("The server's own SMTP variables, used until settings are saved in the app.") serverEmail: { host: string; port: int32; from: string; } | null; signing: SigningSettings | null; @doc("The server's own values, used until signing settings are saved in the app.") serverSigning: SigningSettings; setupCompletedAt: utcDateTime | null; }
model AddInstallationOwner { email: string; }
model EntityContext { @header("x-bytecrunch-entity-id") entityId?: string; }
model AccountSummary { id: string; email: string; displayName: string; createdAt: utcDateTime; @doc("Set when only this company's SSO vouches for the email.") companySsoEntityId?: string; }
model EntityMember { membership: EntityMembershipRecord; account: AccountSummary; }
model EntityMemberInvitation { id: string; entityId: string; email: string; roles: EntityRole[]; status: "pending" | "accepted" | "revoked" | "expired"; invitedByAccountId: string; acceptedByAccountId: string | null; expiresAt: utcDateTime; createdAt: utcDateTime; acceptedAt: utcDateTime | null; emailStatus?: EmailStatus; invitationUrl?: url; }
model EntityMemberList { members: EntityMember[]; invitations: EntityMemberInvitation[]; }
model InviteEntityMember { email: string; roles: EntityRole[]; }
model UpdateEntityMember { roles: EntityRole[]; }
/** `done` means the sign-in server handled the request. It does not say whether the address already had an account. */
enum AccountRequestState { none, working, done, failed }
model EntityMemberInvitationPreview { entityName: string; emailHint: string; roles: EntityRole[]; expiresAt: utcDateTime; @doc("Whether the sign-in server can create an account for the invited person.") canCreateAccount: boolean; accountRequest: AccountRequestState; }
model MemberAccountRequested { accountRequest: AccountRequestState; }
model RecipientInboxItem { accessId: string; tenantId: string; entityName: string; agreementId: string; title: string; agreementStatus: AgreementStatus; participantId: string; participantName: string; participantRole: ParticipantRole; participantStatus: ParticipantStatus; action: "review" | "sign" | "approve" | "waiting" | "complete"; updatedAt: utcDateTime; }
model RequestRecipientCode { email: string; }
model RecipientCodeRequested { accepted: true; requestId: string; expiresAt: utcDateTime; developmentCode?: string; }
model VerifyRecipientCode { requestId: string; code: string; }
model RecipientAuthenticated { accepted: true; account: AccountSummary; }
model OpenRecipientAgreement { accessId: string; }
model PasskeyOptions { requestId: string; options: Record<unknown>; }
model VerifyPasskey { requestId: string; response: Record<unknown>; }
model PasskeyCredential { id: string; accountId: string; counter: int32; transports: string[]; deviceType: "singleDevice" | "multiDevice"; backedUp: boolean; name: string; createdAt: utcDateTime; lastUsedAt: utcDateTime | null; }
model OnboardParticipant {
  name: string;
  title: string;
  capacity: SigningCapacity;
  authorityConfirmed: boolean;
  entity: {
    legalName: string;
    businessAddress?: string;
    registrationNumber?: string;
    jurisdiction?: string;
  };
}
model NominateSignatory {
  name: string;
  email: string;
  title?: string;
}

model IntegrationContext { integrationId: string; integrationKey: string; identityIssuer: string; externalSubject: string; externalPrincipalId: string | null; personId: string; returnUrl: url; }
model Integration {
  id: string; tenantId: string; key: string; name: string;
  mappingStrategy: "host_asserted" | "shared_oidc" | "account_linking";
  allowedRedirectUris: url[]; allowedOrigins: url[]; identityProviderKey: "participant-oidc" | null;
  clientId: string | null; scopes: ("conditions:read" | "signing_sessions:write")[]; createdAt: utcDateTime;
}
model CreateIntegration {
  key: string; name: string; mappingStrategy: "host_asserted" | "shared_oidc" | "account_linking";
  allowedRedirectUris: url[]; allowedOrigins?: url[]; identityProviderKey?: "participant-oidc";
  scopes?: ("conditions:read" | "signing_sessions:write")[];
}
model IntegrationCredential { integration: Integration; clientSecret: string; }
model IntegrationTokenRequest { grant_type: "client_credentials"; scope?: string; client_id?: string; client_secret?: string; }
model IntegrationTokenResponse { access_token: string; token_type: "Bearer"; expires_in: int32; scope: string; }
model CreateIntegrationSession {
  integrationKey: string; subject: string; email: string; displayName?: string; templateKey: string;
  title?: string; returnUrl: url; metadata?: Record<string>; fields?: Record<string>;
}
model IntegrationSessionResult { agreementId: string; expiresAt: utcDateTime; handoffUrl: url; }
model ExchangeIntegrationResult { accepted: true; returnUrl: url; }
model IntegrationAuthenticationRequired { accepted: false; authenticationRequired: true; authenticationUrl: url; }
model Notification { id: string; tenantId: string; recipientPersonId: string; recipientEmail: string; type: string; title: string; body: string; agreementId: string | null; externalContractId: string | null; threadId: string | null; actorName: string; readAt: utcDateTime | null; createdAt: utcDateTime; }
model NotificationDelivery {
  id: string; notificationId: string; recipientEmail: string; subject: string; body: string; actionUrl: url;
  status: "pending" | "sending" | "delivered" | "failed" | "dead_letter"; attempts: int32;
  nextAttemptAt: utcDateTime; lastError: string | null; createdAt: utcDateTime; deliveredAt: utcDateTime | null;
}
model ExternalView {
  agreement: Agreement;
  participant: Participant;
  party: AgreementParty | null;
  requiredEntityFields: "businessAddress"[];
  branding: EntityBranding | null;
}

@route("/health")
interface HealthOperations {
  @get get(): HealthResponse;
  @get @route("/ready") ready(): ReadinessResponse;
}

@route("/v1/me")
@useAuth(ContractsOAuth2)
interface AccountOperations { @get get(@header("x-bytecrunch-entity-id") entityId?: string): CurrentAccount | ErrorResponse; }

@route("/v1/my-work")
@useAuth(ContractsOAuth2)
interface PersonalWorkOperations { @get list(): RecipientInboxItem[] | ErrorResponse; }

@route("/v1/entities")
@useAuth(ContractsOAuth2)
interface EntityOperations { @post create(@body body: CreateCustomerEntity): CustomerEntity | ErrorResponse; }

@route("/v1/entity/branding")
@useAuth(ContractsOAuth2)
interface EntityBrandingOperations { @put update(...EntityContext, @body body: EntityBranding): CustomerEntity | ErrorResponse; }

@route("/v1/entity/date-reminders")
@useAuth(ContractsOAuth2)
interface EntityDateReminderOperations { @put update(...EntityContext, @body body: DateReminders): CustomerEntity | ErrorResponse; }

@route("/v1/entity/signer-reminders")
@useAuth(ContractsOAuth2)
interface EntitySignerReminderOperations { @put update(...EntityContext, @body body: SignerReminders): CustomerEntity | ErrorResponse; }

@route("/v1/entity/signing")
@useAuth(ContractsOAuth2)
interface EntitySigningOperations { @put update(...EntityContext, @body body: UpdateSigningRule): CustomerEntity | ErrorResponse; }

@doc("How the company handles its contracts: required approval and who sees new ones. Administrators only.")
@route("/v1/entity/contract-rules")
@useAuth(ContractsOAuth2)
interface EntityContractRulesOperations { @put update(...EntityContext, @body body: ContractRules): CustomerEntity | ErrorResponse; }

@doc("People in the company who can be chosen as owner, signer, approver or reader.")
@route("/v1/colleagues")
@useAuth(ContractsOAuth2)
interface ColleagueOperations { @get list(...EntityContext): Colleague[] | ErrorResponse; }

@doc("The company's negotiating positions. Every member can read them, administrators change them, and the other party never sees them.")
@route("/v1/entity/positions")
@useAuth(ContractsOAuth2)
interface EntityPositionOperations {
  @get get(...EntityContext): CompanyPositions | ErrorResponse;
  @put update(...EntityContext, @body body: UpdateCompanyPositions): CompanyPositions | ErrorResponse;
}

@doc("The signed-in person's own passkeys for signing. Browser sessions only; API tokens are refused.")
@route("/v1/passkeys")
@useAuth(ContractsOAuth2)
interface MemberPasskeyOperations {
  @get list(...EntityContext): PasskeyOverview | ErrorResponse;
  @post add(...EntityContext, @body body: VerifyPasskey): { @statusCode statusCode: 201; @body overview: PasskeyOverview; } | ErrorResponse;
  @post @route("/confirm") confirm(...EntityContext): { prompt: PasskeyOptions | null; } | ErrorResponse;
  @post @route("/options") options(...EntityContext, @body body: Confirmation): PasskeyOptions | ErrorResponse;
  @post @route("/{id}/remove") remove(...EntityContext, @path id: string, @body body: Confirmation): PasskeyOverview | ErrorResponse;
}

@route("/v1/installation")
@useAuth(ContractsOAuth2)
interface InstallationOperations {
  @get get(): Installation | ErrorResponse;
  @put @route("/settings") updateSettings(@body body: UpdateInstallationSettings): Installation | ErrorResponse;
  @put @route("/email") updateEmail(@body body: UpdateEmailSettings): Installation | ErrorResponse;
  @delete @route("/email") removeEmail(): Installation | ErrorResponse;
  @put @route("/signing") updateSigning(@body body: SigningSettings): Installation | ErrorResponse;
  @delete @route("/signing") removeSigning(): Installation | ErrorResponse;
  @post @route("/email/test") testEmail(): { sentTo: string; } | ErrorResponse;
  @post @route("/setup/complete") completeSetup(): Installation | ErrorResponse;
  @post @route("/owners") addOwner(@body body: AddInstallationOwner): { @statusCode statusCode: 201; @body installation: Installation; } | ErrorResponse;
  @delete @route("/owners/{email}") removeOwner(@path email: string): Installation | ErrorResponse;
}

@route("/v1/plugin-catalog")
@useAuth(ContractsOAuth2)
interface PluginCatalogOperations { @get list(...EntityContext): PluginManifest[] | ErrorResponse; }

@route("/v1/plugin-installations")
@useAuth(ContractsOAuth2)
interface PluginInstallationOperations {
  @get list(...EntityContext): PluginInstallation[] | ErrorResponse;
  @put @route("/{pluginKey}") configure(...EntityContext, @path pluginKey: PluginKey, @body body: ConfigurePluginInstallation): PluginInstallation | ErrorResponse;
  @post @route("/{pluginKey}/test") test(...EntityContext, @path pluginKey: PluginKey): PluginInstallation | ErrorResponse;
  @delete @route("/{pluginKey}") remove(...EntityContext, @path pluginKey: PluginKey): { removed: true; operationId: string; } | ErrorResponse;
}

@route("/v1/entity-members")
@useAuth(ContractsOAuth2)
interface EntityMemberOperations {
  @get list(...EntityContext): EntityMemberList | ErrorResponse;
  @post @route("/invitations") invite(...EntityContext, @body body: InviteEntityMember): EntityMemberInvitation | ErrorResponse;
  @patch @route("/{membershipId}") update(...EntityContext, @path membershipId: string, @body body: UpdateEntityMember): EntityMembershipRecord | ErrorResponse;
  @post @route("/{membershipId}/reset-passkeys") resetPasskeys(...EntityContext, @path membershipId: string, @body body: Confirmation): { removed: int32; } | ErrorResponse;
  @delete @route("/{membershipId}") suspend(...EntityContext, @path membershipId: string): EntityMembershipRecord | ErrorResponse;
}

@route("/v1/entity-member-invitations")
@useAuth(ContractsOAuth2)
interface EntityMemberInvitationOperations { @post @route("/accept") accept(@body body: ExchangeInvitation): { membership: EntityMembershipRecord; entity: CustomerEntity; } | ErrorResponse; }

@route("/v1/templates")
@useAuth(ContractsOAuth2)
interface TemplateOperations {
  @get list(...EntityContext): Template[];
  @post create(...EntityContext, @body body: CreateTemplate): Template | ErrorResponse;

  @get @route("/{templateId}/document")
  document(...EntityContext, @path templateId: string): FileContentResponse | ErrorResponse;
}

@route("/v1/agreements")
@useAuth(ContractsOAuth2)
interface AgreementOperations {
  @get list(...EntityContext): Agreement[];
  @post create(...EntityContext, @body body: CreateAgreement): Agreement | ErrorResponse;

  @get @route("/{agreementId}")
  get(...EntityContext, @path agreementId: string): Agreement | ErrorResponse;

  @get @route("/{agreementId}/audit-events")
  auditEvents(...EntityContext, @path agreementId: string): AgreementAuditEvent[] | ErrorResponse;

  @get @route("/{agreementId}/artifacts")
  artifacts(...EntityContext, @path agreementId: string): AgreementArtifact[] | ErrorResponse;

  @get @route("/{agreementId}/artifacts/{artifactId}/content")
  artifactContent(...EntityContext, @path agreementId: string, @path artifactId: string): ArtifactContentResponse | ErrorResponse;

  /** The unfilled Word file, including the sender's unsent edits. */
  @get @route("/{agreementId}/document")
  document(...EntityContext, @path agreementId: string): FileContentResponse | ErrorResponse;

  @put @route("/{agreementId}/document")
  saveDocument(...EntityContext, @path agreementId: string, @body body: SaveAgreementDocument): Agreement | ErrorResponse;

  @delete @route("/{agreementId}/document/draft")
  discardDocumentDraft(...EntityContext, @path agreementId: string): Agreement | ErrorResponse;

  /** The filled Word file with every open suggestion as a tracked change. */
  @get @route("/{agreementId}/redlines")
  redlines(...EntityContext, @path agreementId: string): FileContentResponse | ErrorResponse;

  /** Compares an edited copy of the Word file with the agreement. The differences in wording replace your own unsent suggestions; a colleague's stay, and the answer is 409 if the copy changes the same words. The file is not stored. */
  @put @route("/{agreementId}/redlines")
  saveRedlines(...EntityContext, @path agreementId: string, @body body: UploadWordDocument): Agreement | ErrorResponse;

  /** Replaces the custom field values of a Word agreement. During review the change stays private until it is sent. */
  @put @route("/{agreementId}/fields")
  saveFields(...EntityContext, @path agreementId: string, @body body: UpdateAgreementFields): Agreement | ErrorResponse;

  /** Sets the expiry and renewal dates the sender tracks. Allowed at any time, including after signing. */
  @put @route("/{agreementId}/key-dates")
  saveKeyDates(...EntityContext, @path agreementId: string, @body body: UpdateKeyDates): Agreement | ErrorResponse;

  /** The current PDF of a Word agreement. */
  @get @route("/{agreementId}/preview")
  preview(...EntityContext, @path agreementId: string): FileContentResponse | ErrorResponse;

  @post @route("/{agreementId}/finalize")
  finalize(...EntityContext, @path agreementId: string): Agreement | ErrorResponse;

  @post @route("/{agreementId}/review")
  startReview(@path agreementId: string): Agreement | ErrorResponse;

  @post @route("/{agreementId}/send-review")
  sendReview(@path agreementId: string, @body body: SendReview): Agreement | ErrorResponse;

  @post @route("/{agreementId}/suggestions")
  suggest(@path agreementId: string, @body body: CreateSuggestion): Agreement | ErrorResponse;

  @put @route("/{agreementId}/review-draft")
  saveReviewDraft(@path agreementId: string, @body body: UpdateReviewDraft): Agreement | ErrorResponse;

  @patch @route("/{agreementId}/suggestions/{suggestionId}")
  updateSuggestion(@path agreementId: string, @path suggestionId: string, @body body: UpdateSuggestion): Agreement | ErrorResponse;

  @delete @route("/{agreementId}/suggestions/{suggestionId}")
  removeSuggestion(@path agreementId: string, @path suggestionId: string): Agreement | ErrorResponse;

  @post @route("/{agreementId}/suggestions/{suggestionId}/resolve")
  resolveSuggestion(
    @path agreementId: string,
    @path suggestionId: string,
    @body body: ResolveSuggestion,
  ): Agreement | ErrorResponse;

  @post @route("/{agreementId}/suggestions/{suggestionId}/messages")
  replySuggestion(@path agreementId: string, @path suggestionId: string, @body body: ThreadMessageInput): Agreement | ErrorResponse;

  @post @route("/{agreementId}/comments")
  comment(@path agreementId: string, @body body: ThreadMessageInput): Agreement | ErrorResponse;

  @patch @route("/{agreementId}/comments/{commentId}")
  updateComment(@path agreementId: string, @path commentId: string, @body body: UpdateDocumentComment): Agreement | ErrorResponse;

  @delete @route("/{agreementId}/comments/{commentId}")
  removeComment(@path agreementId: string, @path commentId: string): Agreement | ErrorResponse;

  @post @route("/{agreementId}/comments/{commentId}/resolve")
  resolveComment(@path agreementId: string, @path commentId: string): Agreement | ErrorResponse;

  @post @route("/{agreementId}/send-for-signature")
  sendForSignature(@path agreementId: string): Agreement | ErrorResponse;

  @doc("Cancels an agreement that is not fully signed. Signatures already given stop counting. This cannot be undone.")
  @post @route("/{agreementId}/void")
  voidAgreement(@path agreementId: string, @body body: CloseAgreement): Agreement | ErrorResponse;

  @doc("Takes a sent agreement back to correct it. Signatures already given stop counting.")
  @post @route("/{agreementId}/reopen")
  reopenAgreement(@path agreementId: string, @body body: ReopenReview): Agreement | ErrorResponse;

  @post @route("/{agreementId}/prepare-for-signature")
  prepareForSignature(@path agreementId: string): Agreement | ErrorResponse;

  @post @route("/{agreementId}/sign/passkey")
  signingPrompt(@path agreementId: string): SigningPrompt | ErrorResponse;

  @post @route("/{agreementId}/sign")
  sign(@path agreementId: string, @body body: SignAgreement): Agreement | ErrorResponse;

  @get @route("/{agreementId}/invitations")
  listInvitations(@path agreementId: string): Invitation[];

  @post @route("/{agreementId}/participants/{participantId}/invite")
  invite(@path agreementId: string, @path participantId: string): Invitation | ErrorResponse;

  @post @route("/{agreementId}/parties/{partyId}/accept-entity")
  acceptEntity(@path agreementId: string, @path partyId: string): Agreement | ErrorResponse;

  /** Hands the agreement to a colleague. Owner and administrators only. */
  @put @route("/{agreementId}/owner")
  changeOwner(...EntityContext, @path agreementId: string, @body body: ChangeOwner): Agreement | ErrorResponse;

  /** Owner and administrators only. */
  @put @route("/{agreementId}/access")
  changeAccess(...EntityContext, @path agreementId: string, @body body: ContractAccess): Agreement | ErrorResponse;

  /** Chooses who signs for the company. Refused once anyone has signed. */
  @put @route("/{agreementId}/signers")
  changeSigners(...EntityContext, @path agreementId: string, @body body: ChangeSigners): Agreement | ErrorResponse;

  @post @route("/{agreementId}/approval")
  requestApproval(...EntityContext, @path agreementId: string, @body body: RequestApproval): Agreement | ErrorResponse;

  @delete @route("/{agreementId}/approval")
  withdrawApproval(...EntityContext, @path agreementId: string): Agreement | ErrorResponse;

  /** Only for the people who were asked. The answer is final for this request. */
  @post @route("/{agreementId}/approval/decision")
  decideApproval(...EntityContext, @path agreementId: string, @body body: DecideApproval): Agreement | ErrorResponse;
}

/** Contracts signed outside this app, kept as a record. */
@route("/v1/external-contracts")
@useAuth(ContractsOAuth2)
interface ExternalContractOperations {
  @get list(...EntityContext): ExternalContract[] | ErrorResponse;
  @post create(...EntityContext, @body body: CreateExternalContract): { @statusCode statusCode: 201; @body contract: ExternalContract; } | ErrorResponse;
  @get @route("/{contractId}") get(...EntityContext, @path contractId: string): ExternalContract | ErrorResponse;
  @put @route("/{contractId}") update(...EntityContext, @path contractId: string, @body body: UpdateExternalContract): ExternalContract | ErrorResponse;
  /** Deletes the record and its PDF for good. Administrators only. */
  @delete @route("/{contractId}") remove(...EntityContext, @path contractId: string): { removed: true; } | ErrorResponse;
  /** Owner and administrators only. */
  @put @route("/{contractId}/owner") changeOwner(...EntityContext, @path contractId: string, @body body: ChangeOwner): ExternalContract | ErrorResponse;
  /** Owner and administrators only. */
  @put @route("/{contractId}/access") changeAccess(...EntityContext, @path contractId: string, @body body: ContractAccess): ExternalContract | ErrorResponse;
  @get @route("/{contractId}/file") file(...EntityContext, @path contractId: string): FileContentResponse | ErrorResponse;
}

/** Work on many contracts at once, both agreements and contracts signed elsewhere. */
@route("/v1/contracts")
@useAuth(ContractsOAuth2)
interface ContractOperations {
  /** A ZIP with a folder for each contract and a contracts.csv that lists them all. */
  @post @route("/export") export(...EntityContext, @body body: SelectedContracts): FileContentResponse | ErrorResponse;
  /** Says which contracts could be deleted, and changes nothing. Administrators only. */
  @post @route("/delete/check") checkDeletion(...EntityContext, @body body: SelectedContracts): ContractDeletionResult[] | ErrorResponse;
  /** Deletes for good every contract that may be deleted. The answer covers each one. Administrators only. */
  @post @route("/delete") delete(...EntityContext, @body body: DeleteContracts): ContractDeletionResult[] | ErrorResponse;
  /** The 200 most recent deletions. Administrators only. */
  @get @route("/deletions") deletions(...EntityContext): ContractDeletion[] | ErrorResponse;
}

@route("/v1/integrations")
@useAuth(ContractsOAuth2)
interface IntegrationOperations {
  @get list(): Integration[];
  @post create(@body body: CreateIntegration): IntegrationCredential | ErrorResponse;
  @post @route("/{integrationKey}/rotate-secret") rotateSecret(@path integrationKey: string): IntegrationCredential | ErrorResponse;
}

@route("/oauth/token")
interface IntegrationTokenOperations { @post issue(@body body: IntegrationTokenRequest): IntegrationTokenResponse | ErrorResponse; }

@route("/integration/v1/signing-sessions")
@useAuth(IntegrationOAuth2)
interface MachineSigningSessionOperations { @post create(@body body: CreateIntegrationSession): IntegrationSessionResult | ErrorResponse; }

@route("/integration/v1/conditions")
@useAuth(IntegrationOAuth2)
interface MachineConditionOperations { @post @route("/evaluate") evaluate(@body body: EvaluateConditions): ConditionEvaluation | ErrorResponse; }

@route("/v1/notifications")
@useAuth(ContractsOAuth2)
interface NotificationOperations {
  @get list(): Notification[];
  @post @route("/{notificationId}/read") read(@path notificationId: string): Notification | ErrorResponse;
  @post @route("/read-all") readAll(): { updated: int32; };
}

@route("/v1/notification-deliveries")
@useAuth(ContractsOAuth2)
interface NotificationDeliveryOperations {
  @get list(@query limit?: int32): NotificationDelivery[];
  @post @route("/{deliveryId}/replay") replay(@path deliveryId: string): NotificationDelivery | ErrorResponse;
}

@route("/v1/webhooks")
@useAuth(ContractsOAuth2)
interface WebhookOperations {
  @get list(): WebhookEndpoint[];
  @post create(@body body: CreateWebhook): { @statusCode statusCode: 201; @body endpoint: WebhookEndpointWithSecret; } | ErrorResponse;
  @put @route("/{webhookId}") update(@path webhookId: string, @body body: UpdateWebhook): WebhookEndpoint | ErrorResponse;
  @delete @route("/{webhookId}") remove(@path webhookId: string): { removed: true; } | ErrorResponse;
  @post @route("/{webhookId}/rotate-secret") rotateSecret(@path webhookId: string): WebhookEndpointWithSecret | ErrorResponse;
  @doc("Queues a webhook.test event for this endpoint.") @post @route("/{webhookId}/test") test(@path webhookId: string): WebhookDelivery | ErrorResponse;
}

@route("/v1/webhook-deliveries")
@useAuth(ContractsOAuth2)
interface WebhookDeliveryOperations {
  @get list(@query limit?: int32): WebhookDelivery[];
  @post @route("/{deliveryId}/replay") replay(@path deliveryId: string): WebhookDelivery | ErrorResponse;
}

@route("/public")
interface ExternalParticipantOperations {
  @get @route("/verify/{code}")
  verify(@path code: string): PublicVerification | ErrorResponse;

  @get @route("/verify/{code}/document")
  verifiedDocument(@path code: string): ArtifactContentResponse | ErrorResponse;
  @post @route("/recipient-auth/request")
  requestRecipientCode(@body body: RequestRecipientCode): RecipientCodeRequested | ErrorResponse;

  @post @route("/recipient-auth/verify")
  verifyRecipientCode(@body body: VerifyRecipientCode): RecipientAuthenticated | ErrorResponse;

  @post @route("/recipient-auth/passkey/options")
  recipientPasskeyOptions(): PasskeyOptions | ErrorResponse;

  @post @route("/recipient-auth/passkey/verify")
  verifyRecipientPasskey(@body body: VerifyPasskey): RecipientAuthenticated | ErrorResponse;

  @get @route("/recipient/inbox")
  recipientInbox(): RecipientInboxItem[] | ErrorResponse;

  @get @route("/recipient/passkeys")
  listRecipientPasskeys(): PasskeyCredential[] | ErrorResponse;

  @post @route("/recipient/passkeys/registration/options")
  recipientPasskeyRegistrationOptions(): PasskeyOptions | ErrorResponse;

  @post @route("/recipient/passkeys/registration/verify")
  verifyRecipientPasskeyRegistration(@body body: VerifyPasskey): PasskeyCredential | ErrorResponse;

  @delete @route("/recipient/passkeys/{credentialId}")
  deleteRecipientPasskey(@path credentialId: string): { ok: true; } | ErrorResponse;

  @post @route("/recipient/open")
  openRecipientAgreement(@body body: OpenRecipientAgreement): { opened: true; } | ErrorResponse;

  @post @route("/recipient/logout")
  logoutRecipient(): { ok: true; } | ErrorResponse;

  @get @route("/installation")
  installation(): PublicInstallation;

  @get @route("/entity-member-invitations/preview")
  previewEntityMemberInvitation(@query token: string): EntityMemberInvitationPreview | ErrorResponse;

  /** Emails the invited address a link to choose a password, if it has no account yet. */
  @post @route("/entity-member-invitations/account")
  requestMemberAccount(@body body: ExchangeInvitation): { @statusCode statusCode: 202; @body body: MemberAccountRequested } | ErrorResponse;

  @post @route("/invitations/exchange")
  exchange(@body body: ExchangeInvitation): ExchangeResult | RecoveryRequired | ErrorResponse;

  @post @route("/access/exchange")
  exchangeAccess(@body body: ExchangeInvitation): ExchangeResult | ErrorResponse;

  @post @route("/integration-sessions/exchange")
  exchangeIntegration(@body body: ExchangeInvitation): ExchangeIntegrationResult | IntegrationAuthenticationRequired | ErrorResponse;

  @get @route("/session")
  session(): ExternalView | ErrorResponse;

  /** The current PDF of a Word agreement. */
  @get @route("/session/preview")
  sessionPreview(): FileContentResponse | ErrorResponse;

  /** The filled Word file with every open suggestion as a tracked change. */
  @get @route("/session/redlines")
  sessionRedlines(): FileContentResponse | ErrorResponse;

  /** Compares an edited copy of the Word file with the agreement. The differences in wording replace your own unsent suggestions; a colleague's stay, and the answer is 409 if the copy changes the same words. The file is not stored. */
  @put @route("/session/redlines")
  saveSessionRedlines(@body body: UploadWordDocument): ExternalView | ErrorResponse;

  @get @route("/session/artifacts")
  sessionArtifacts(): AgreementArtifact[] | ErrorResponse;

  @get @route("/session/artifacts/{artifactId}/content")
  sessionArtifactContent(@path artifactId: string): ArtifactContentResponse | ErrorResponse;

  @post @route("/session/finalize")
  finalizeSession(): ExternalView | ErrorResponse;

  @post @route("/session/onboarding")
  onboard(@body body: OnboardParticipant): ExternalView | ErrorResponse;

  @post @route("/session/suggestions")
  suggest(@body body: ExternalSuggestion): ExternalView | ErrorResponse;

  @put @route("/session/review-draft")
  saveReviewDraft(@body body: UpdateReviewDraft): ExternalView | ErrorResponse;

  @patch @route("/session/suggestions/{suggestionId}")
  updateSuggestion(@path suggestionId: string, @body body: UpdateSuggestion): ExternalView | ErrorResponse;

  @delete @route("/session/suggestions/{suggestionId}")
  removeSuggestion(@path suggestionId: string): ExternalView | ErrorResponse;

  @post @route("/session/suggestions/{suggestionId}/messages")
  replySuggestion(@path suggestionId: string, @body body: ThreadMessageInput): ExternalView | ErrorResponse;

  @post @route("/session/suggestions/{suggestionId}/resolve")
  resolveSuggestion(@path suggestionId: string, @body body: ResolveSuggestion): ExternalView | ErrorResponse;

  @post @route("/session/comments")
  comment(@body body: ThreadMessageInput): ExternalView | ErrorResponse;

  @patch @route("/session/comments/{commentId}")
  updateComment(@path commentId: string, @body body: UpdateDocumentComment): ExternalView | ErrorResponse;

  @delete @route("/session/comments/{commentId}")
  removeComment(@path commentId: string): ExternalView | ErrorResponse;

  @post @route("/session/return-review")
  returnReview(@body body: SendReview): ExternalView | ErrorResponse;

  @post @route("/session/approve-for-signature")
  approveForSignature(): ExternalView | ErrorResponse;

  @post @route("/session/reopen-review")
  reopenReview(@body body: ReopenReview): ExternalView | ErrorResponse;

  @doc("Turns the agreement down for this side. This cannot be undone.")
  @post @route("/session/decline")
  decline(@body body: CloseAgreement): ExternalView | ErrorResponse;

  @post @route("/session/sign/passkey")
  signingPrompt(): SigningPrompt | ErrorResponse;

  @post @route("/session/sign")
  sign(@body body: { intentConfirmed: true; signature?: SignatureInput; passkey?: VerifyPasskey; contentSha256?: string; }): ExternalView | ErrorResponse;

  @post @route("/session/nominate")
  nominate(@body body: NominateSignatory): ExternalView | ErrorResponse;
}
