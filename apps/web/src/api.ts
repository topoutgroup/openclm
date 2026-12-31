import { z } from "zod";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import {
  AgreementSchema,
  AgreementPartySchema,
  CreateAgreementSchema,
  CreateSuggestionSchema,
  TemplateSchema,
  ParticipantSchema,
  NotificationSchema,
  CustomerEntitySchema,
  EntityMembershipViewSchema,
  EntityMembershipSchema,
  EntityMemberInvitationSchema,
  AccountSchema,
  EntityRoleSchema,
  EmailStatusSchema,
  PublicPluginInstallationSchema,
  PublicIntegrationSchema,
  PluginKeySchema,
  RecipientInboxItemSchema,
  RequiredEntityFieldSchema,
  type Agreement,
  type AgreementFields,
  type CreateAgreement,
  type CreateTemplate,
  type UploadWordDocument,
  type CreateSuggestion,
  type SignatureInput,
  type EntityBranding,
  InstallationViewSchema,
  PublicInstallationSchema,
  UpdateInstallationSettingsSchema,
  type PasskeyProof,
  type DateReminders,
  type SignerReminders,
  type SigningSettings,
  type UpdateEmailSettings,
  ContractDeletionResultSchema,
  ContractDeletionSchema,
  type ContractRef,
  ExternalContractSchema,
  type CreateExternalContract,
  CompanyPositionsSchema,
  ColleagueSchema,
  type ContractAccess,
  type DecideApproval,
  type UpdateContractRules,
  type UpdateCompanyPositions,
  type UpdateExternalContract,
  type KeyDates,
  type CreateWebhook,
  type UpdateWebhook,
  WebhookDeliverySchema,
  WebhookEndpointSchema,
  WebhookEndpointWithSecretSchema,
} from "@bytecrunch/contracts-domain";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3001";
const UserSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string(),
  activeEntityId: z.string().nullable(),
  entities: z.array(EntityMembershipViewSchema),
  scopes: z.array(z.string()),
  installationOwner: z.boolean(),
  setupRequired: z.boolean(),
});
const ExternalViewSchema = z.object({
  agreement: AgreementSchema,
  participant: ParticipantSchema,
  party: AgreementPartySchema.nullable(),
  requiredEntityFields: z.array(RequiredEntityFieldSchema),
  branding: CustomerEntitySchema.shape.branding.nullable(),
});
const EntityMemberListSchema = z.object({
  members: z.array(
    z.object({ membership: EntityMembershipSchema, account: AccountSchema }),
  ),
  invitations: z.array(EntityMemberInvitationSchema.omit({ tokenHash: true, signInAccount: true }).extend({ emailStatus: EmailStatusSchema.optional() })),
});
const PasskeySchema = z.object({
  id: z.string(),
  accountId: z.string(),
  counter: z.number(),
  transports: z.array(z.string()),
  deviceType: z.enum(["singleDevice", "multiDevice"]),
  backedUp: z.boolean(),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
const PasskeyOptionsSchema = z.object({
  requestId: z.string(),
  options: z.record(z.string(), z.unknown()),
});
const PasskeyOverviewSchema = z.object({
  passkeys: z.array(z.object({ id: z.string(), name: z.string(), createdAt: z.string(), lastUsedAt: z.string().nullable() })),
  canConfirm: z.boolean(), strongSignIn: z.boolean(), canSetUpAuthenticator: z.boolean(), signInAgainPath: z.string().nullable(),
});
export type PasskeyOverview = z.infer<typeof PasskeyOverviewSchema>;
const SigningPromptSchema = z.object({ required: z.boolean(), hasPasskey: z.boolean(), prompt: PasskeyOptionsSchema.nullable() });
export type SigningPrompt = z.infer<typeof SigningPromptSchema>;
export type PasskeyPrompt = z.infer<typeof PasskeyOptionsSchema>;
const AccountRequestSchema = z.enum(["none", "working", "done", "failed"]);
const InvitationResponseSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  agreementId: z.string(),
  participantId: z.string(),
  email: z.string().email(),
  status: z.enum(["pending", "accepted", "revoked", "expired"]),
  expiresAt: z.string(),
  createdAt: z.string(),
  acceptedAt: z.string().nullable(),
  emailStatus: EmailStatusSchema.optional(),
});
const AgreementArtifactSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  agreementId: z.string(),
  kind: z.enum(["signing_snapshot", "signing_pdf", "executed_pdf", "completion_certificate", "completion_manifest", "validation_report"]),
  revision: z.number().int().positive(),
  contentSha256: z.string().length(64),
  artifactSha256: z.string().length(64),
  mediaType: z.string(),
  fileName: z.string(),
  createdAt: z.string(),
});
export type User = z.infer<typeof UserSchema>;
export type ExternalView = z.infer<typeof ExternalViewSchema>;
export type EntityMemberList = z.infer<typeof EntityMemberListSchema>;
export type EntityRole = z.infer<typeof EntityRoleSchema>;
export type RecipientInboxItem = z.infer<typeof RecipientInboxItemSchema>;
export type Passkey = z.infer<typeof PasskeySchema>;
export type AgreementArtifact = z.infer<typeof AgreementArtifactSchema>;
const PluginManifestSchema = z.object({
  key: PluginKeySchema, name: z.string(), description: z.string(), capability: z.enum(['executed_agreement_export', 'identity_provider', 'participant_identity_provider']),
  fields: z.array(z.object({ key: z.string(), label: z.string(), kind: z.enum(['text', 'url', 'email', 'password', 'textarea', 'string_list']), required: z.boolean(), secret: z.boolean(), help: z.string() })),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export type PluginInstallation = z.infer<typeof PublicPluginInstallationSchema>;
export type Integration = z.infer<typeof PublicIntegrationSchema>;
const IntegrationCredentialSchema = z.object({ integration: PublicIntegrationSchema, clientSecret: z.string().min(1) });
const PublicVerificationSchema = z.object({
  schemaVersion: z.number(), status: z.literal('executed'), title: z.string(), agreementId: z.string(), revision: z.number(), executedAt: z.string(), contentSha256: z.string(),
  parties: z.array(z.object({ role: z.enum(['sender', 'counterparty']), legalName: z.string().nullable() })),
  signers: z.array(z.object({ name: z.string(), partyRole: z.enum(['sender', 'counterparty']).nullable(), signedAt: z.string() })),
  executedPdf: z.object({ sha256: z.string(), downloadUrl: z.string() }).nullable(),
  validation: z.object({ documentIntegrityValid: z.boolean(), cmsSignatureValid: z.boolean(), byteRangeValid: z.boolean(), certificateTrust: z.string(), profile: z.string(), limitations: z.array(z.string()) }).passthrough().nullable(),
});
export type PublicVerification = z.infer<typeof PublicVerificationSchema>;

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const activeEntityId = localStorage.getItem("bc-contracts-active-entity");
  const response = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(activeEntityId ? { "x-bytecrunch-entity-id": activeEntityId } : {}),
      ...init?.headers,
    },
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ message: z.string(), error: z.string().optional() }).safeParse(data);
    if (error.success && error.data.error === "agreement_changed") throw new ContractChangedError(error.data.message);
    throw new Error(
      error.success
        ? error.data.message
        : `Request failed with ${response.status}`,
    );
  }
  return schema.parse(data);
}

async function fetchFile(path: string, body?: unknown): Promise<{ blob: Blob; fileName?: string }> {
  const activeEntityId = localStorage.getItem("bc-contracts-active-entity");
  const response = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(activeEntityId ? { "x-bytecrunch-entity-id": activeEntityId } : {}) },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const error = z
      .object({ message: z.string() })
      .safeParse(await response.json().catch(() => undefined));
    throw new Error(
      error.success
        ? error.data.message
        : `Download failed with ${response.status}`,
    );
  }
  const fileName = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1];
  return { blob: await response.blob(), ...(fileName ? { fileName } : {}) };
}

async function download(path: string, body?: unknown): Promise<void> {
  const { blob, fileName = "agreement-artifact" } = await fetchFile(path, body);
  saveFile(blob, fileName);
}

export function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Someone else saved the contract first, so nothing of this request was stored. */
export class ContractChangedError extends Error {}
/** Tells the server which version a decision was based on. */
const ifVersion = (version: number) => ({ headers: { "if-match": `"${version}"` } });

export async function toUpload(document: Blob, fileName: string): Promise<UploadWordDocument> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.readAsDataURL(document);
  });
  return { fileName, contentBase64: dataUrl.slice(dataUrl.indexOf(",") + 1) };
}

export const api = {
  loginUrl: `${API_URL}/auth/login`,
  signInAgainUrl: (path: string, returnTo: string, setUpAuthenticator = false) => `${API_URL}${path}?${new URLSearchParams({ returnTo, ...(setUpAuthenticator ? { setup: "authenticator" } : { again: "1" }) })}`,
  loginUrlFor: (returnTo: string) =>
    `${API_URL}/auth/login?returnTo=${encodeURIComponent(returnTo)}`,
  entitySsoUrl: (entitySlug: string) => `${API_URL}/auth/sso/${encodeURIComponent(entitySlug)}`,
  verifyAgreement: (code: string) => request(`/public/verify/${encodeURIComponent(code)}`, PublicVerificationSchema),
  downloadVerifiedAgreement: (code: string) => download(`/public/verify/${encodeURIComponent(code)}/document`),
  me: () => request("/v1/me", UserSchema),
  publicInstallation: () => request("/public/installation", PublicInstallationSchema),
  installation: () => request("/v1/installation", InstallationViewSchema),
  updateInstallationSettings: (settings: z.input<typeof UpdateInstallationSettingsSchema>) => request("/v1/installation/settings", InstallationViewSchema, { method: "PUT", body: JSON.stringify(settings) }),
  addInstallationOwner: (email: string) => request("/v1/installation/owners", InstallationViewSchema, { method: "POST", body: JSON.stringify({ email }) }),
  removeInstallationOwner: (email: string) => request(`/v1/installation/owners/${encodeURIComponent(email)}`, InstallationViewSchema, { method: "DELETE" }),
  myWork: () => request("/v1/my-work", z.array(RecipientInboxItemSchema)),
  selectEntity: (entityId: string) => {
    localStorage.setItem("bc-contracts-active-entity", entityId);
  },
  createEntity: (input: {
    slug: string;
    legalName: string;
    businessAddress?: string;
    registrationNumber?: string;
    jurisdiction?: string;
  }) =>
    request("/v1/entities", CustomerEntitySchema, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  companyPositions: () => request("/v1/entity/positions", CompanyPositionsSchema),
  colleagues: () => request("/v1/colleagues", z.array(ColleagueSchema)),
  saveContractRules: (rules: UpdateContractRules) => request("/v1/entity/contract-rules", CustomerEntitySchema, { method: "PUT", body: JSON.stringify(rules) }),
  changeOwner: (id: string, accountId: string, version: number) => request(`/v1/agreements/${id}/owner`, AgreementSchema, { method: "PUT", body: JSON.stringify({ accountId }), ...ifVersion(version) }),
  changeAccess: (id: string, access: ContractAccess, version: number) => request(`/v1/agreements/${id}/access`, AgreementSchema, { method: "PUT", body: JSON.stringify(access), ...ifVersion(version) }),
  changeSigners: (id: string, accountIds: string[], version: number) => request(`/v1/agreements/${id}/signers`, AgreementSchema, { method: "PUT", body: JSON.stringify({ accountIds }), ...ifVersion(version) }),
  requestApproval: (id: string, approverAccountIds: string[], message: string, version: number) => request(`/v1/agreements/${id}/approval`, AgreementSchema, { method: "POST", body: JSON.stringify({ approverAccountIds, message }), ...ifVersion(version) }),
  withdrawApproval: (id: string) => request(`/v1/agreements/${id}/approval`, AgreementSchema, { method: "DELETE" }),
  decideApproval: (id: string, input: DecideApproval) => request(`/v1/agreements/${id}/approval/decision`, AgreementSchema, { method: "POST", body: JSON.stringify(input) }),
  changeExternalContractOwner: (id: string, accountId: string) => request(`/v1/external-contracts/${id}/owner`, ExternalContractSchema, { method: "PUT", body: JSON.stringify({ accountId }) }),
  changeExternalContractAccess: (id: string, access: ContractAccess) => request(`/v1/external-contracts/${id}/access`, ExternalContractSchema, { method: "PUT", body: JSON.stringify(access) }),
  saveCompanyPositions: (input: UpdateCompanyPositions) => request("/v1/entity/positions", CompanyPositionsSchema, { method: "PUT", body: JSON.stringify(input) }),
  updateDateReminders: (reminders: DateReminders) => request("/v1/entity/date-reminders", CustomerEntitySchema, { method: "PUT", body: JSON.stringify(reminders) }),
  updateSignerReminders: (reminders: SignerReminders) => request("/v1/entity/signer-reminders", CustomerEntitySchema, { method: "PUT", body: JSON.stringify(reminders) }),
  updateEntityProfile: (profile: { legalName: string; businessAddress: string | null; registrationNumber: string | null; jurisdiction: string | null }) =>
    request("/v1/entity/profile", CustomerEntitySchema, { method: "PUT", body: JSON.stringify(profile) }),
  updateEmailSettings: (settings: UpdateEmailSettings) => request("/v1/installation/email", InstallationViewSchema, { method: "PUT", body: JSON.stringify(settings) }),
  removeEmailSettings: () => request("/v1/installation/email", InstallationViewSchema, { method: "DELETE" }),
  updateSigningSettings: (settings: SigningSettings) => request("/v1/installation/signing", InstallationViewSchema, { method: "PUT", body: JSON.stringify(settings) }),
  removeSigningSettings: () => request("/v1/installation/signing", InstallationViewSchema, { method: "DELETE" }),
  testEmail: () => request("/v1/installation/email/test", z.object({ sentTo: z.string() }), { method: "POST" }),
  completeSetup: () => request("/v1/installation/setup/complete", InstallationViewSchema, { method: "POST" }),
  updateEntityBranding: (branding: EntityBranding) =>
    request("/v1/entity/branding", CustomerEntitySchema, {
      method: "PUT",
      body: JSON.stringify(branding),
    }),
  pluginCatalog: () => request('/v1/plugin-catalog', z.array(PluginManifestSchema)),
  pluginInstallations: () => request('/v1/plugin-installations', z.array(PublicPluginInstallationSchema)),
  configurePlugin: (pluginKey: z.infer<typeof PluginKeySchema>, configuration: Record<string, unknown>, enabled = true) => request(`/v1/plugin-installations/${pluginKey}`, PublicPluginInstallationSchema, { method: 'PUT', body: JSON.stringify({ configuration, enabled }) }),
  testPlugin: (pluginKey: z.infer<typeof PluginKeySchema>) => request(`/v1/plugin-installations/${pluginKey}/test`, PublicPluginInstallationSchema, { method: 'POST' }),
  removePlugin: (pluginKey: z.infer<typeof PluginKeySchema>) => request(`/v1/plugin-installations/${pluginKey}`, z.object({ removed: z.literal(true), operationId: z.string() }), { method: 'DELETE' }),
  integrations: () => request('/v1/integrations', z.array(PublicIntegrationSchema)),
  createIntegration: (input: { key: string; name: string; mappingStrategy: 'host_asserted' | 'shared_oidc'; allowedRedirectUris: string[]; identityProviderKey?: 'participant-oidc'; scopes?: Array<'conditions:read' | 'signing_sessions:write'> }) => request('/v1/integrations', IntegrationCredentialSchema, { method: 'POST', body: JSON.stringify(input) }),
  rotateIntegrationSecret: (key: string) => request(`/v1/integrations/${encodeURIComponent(key)}/rotate-secret`, IntegrationCredentialSchema, { method: 'POST' }),
  webhooks: () => request('/v1/webhooks', z.array(WebhookEndpointSchema)),
  createWebhook: (input: CreateWebhook) => request('/v1/webhooks', WebhookEndpointWithSecretSchema, { method: 'POST', body: JSON.stringify(input) }),
  updateWebhook: (id: string, input: UpdateWebhook) => request(`/v1/webhooks/${encodeURIComponent(id)}`, WebhookEndpointSchema, { method: 'PUT', body: JSON.stringify(input) }),
  removeWebhook: (id: string) => request(`/v1/webhooks/${encodeURIComponent(id)}`, z.object({ removed: z.literal(true) }), { method: 'DELETE' }),
  rotateWebhookSecret: (id: string) => request(`/v1/webhooks/${encodeURIComponent(id)}/rotate-secret`, WebhookEndpointWithSecretSchema, { method: 'POST' }),
  testWebhook: (id: string) => request(`/v1/webhooks/${encodeURIComponent(id)}/test`, WebhookDeliverySchema, { method: 'POST' }),
  webhookDeliveries: () => request('/v1/webhook-deliveries?limit=30', z.array(WebhookDeliverySchema)),
  replayWebhookDelivery: (id: string) => request(`/v1/webhook-deliveries/${encodeURIComponent(id)}/replay`, WebhookDeliverySchema, { method: 'POST' }),
  participantOidcCallbackUrl: () => new URL('/auth/participant-callback', API_URL).toString(),
  entityMembers: () => request("/v1/entity-members", EntityMemberListSchema),
  inviteEntityMember: (input: { email: string; roles: EntityRole[] }) =>
    request(
      "/v1/entity-members/invitations",
      EntityMemberInvitationSchema.omit({ tokenHash: true, signInAccount: true }).extend({
        emailStatus: EmailStatusSchema.optional(),
        invitationUrl: z.string().url().optional(),
      }),
      { method: "POST", body: JSON.stringify(input) },
    ),
  updateEntityMember: (membershipId: string, roles: EntityRole[]) =>
    request(`/v1/entity-members/${membershipId}`, EntityMembershipSchema, {
      method: "PATCH",
      body: JSON.stringify({ roles }),
    }),
  suspendEntityMember: (membershipId: string) =>
    request(`/v1/entity-members/${membershipId}`, EntityMembershipSchema, {
      method: "DELETE",
    }),
  previewEntityMemberInvitation: (token: string) =>
    request(
      `/public/entity-member-invitations/preview?token=${encodeURIComponent(token)}`,
      z.object({
        entityName: z.string(),
        emailHint: z.string(),
        roles: z.array(EntityRoleSchema),
        expiresAt: z.string(),
        canCreateAccount: z.boolean(),
        accountRequest: AccountRequestSchema,
      }),
    ),
  requestMemberAccount: (token: string) =>
    request("/public/entity-member-invitations/account", z.object({ accountRequest: AccountRequestSchema }), { method: "POST", body: JSON.stringify({ token }) }),
  acceptEntityMemberInvitation: (token: string) =>
    request(
      "/v1/entity-member-invitations/accept",
      z.object({
        membership: EntityMembershipSchema,
        entity: CustomerEntitySchema,
      }),
      { method: "POST", body: JSON.stringify({ token }) },
    ),
  requestRecipientCode: (email: string) =>
    request(
      "/public/recipient-auth/request",
      z.object({
        accepted: z.literal(true),
        requestId: z.string(),
        expiresAt: z.string(),
        developmentCode: z.string().optional(),
      }),
      { method: "POST", body: JSON.stringify({ email }) },
    ),
  verifyRecipientCode: (requestId: string, code: string) =>
    request(
      "/public/recipient-auth/verify",
      z.object({ accepted: z.literal(true), account: AccountSchema }),
      { method: "POST", body: JSON.stringify({ requestId, code }) },
    ),
  recipientPasskeyOptions: () =>
    request("/public/recipient-auth/passkey/options", PasskeyOptionsSchema, {
      method: "POST",
    }),
  verifyRecipientPasskey: (
    requestId: string,
    response: AuthenticationResponseJSON,
  ) =>
    request(
      "/public/recipient-auth/passkey/verify",
      z.object({ accepted: z.literal(true), account: AccountSchema }),
      { method: "POST", body: JSON.stringify({ requestId, response }) },
    ),
  recipientInbox: () =>
    request("/public/recipient/inbox", z.array(RecipientInboxItemSchema)),
  recipientPasskeys: () =>
    request("/public/recipient/passkeys", z.array(PasskeySchema)),
  recipientPasskeyRegistrationOptions: () =>
    request(
      "/public/recipient/passkeys/registration/options",
      PasskeyOptionsSchema,
      { method: "POST" },
    ),
  verifyRecipientPasskeyRegistration: (
    requestId: string,
    response: RegistrationResponseJSON,
  ) =>
    request("/public/recipient/passkeys/registration/verify", PasskeySchema, {
      method: "POST",
      body: JSON.stringify({ requestId, response }),
    }),
  deleteRecipientPasskey: (credentialId: string) =>
    request(
      `/public/recipient/passkeys/${encodeURIComponent(credentialId)}`,
      z.object({ ok: z.literal(true) }),
      { method: "DELETE" },
    ),
  openRecipientAgreement: (accessId: string) =>
    request("/public/recipient/open", z.object({ opened: z.literal(true) }), {
      method: "POST",
      body: JSON.stringify({ accessId }),
    }),
  /** Ends this session, then leaves for the sign-in page, by way of the identity provider when it has a session to end. */
  signOut: async () => {
    const { continueUrl } = await request("/auth/logout", z.object({ ok: z.literal(true), continueUrl: z.string().url().nullable() }), { method: "POST" });
    localStorage.removeItem("bc-contracts-active-entity");
    window.location.assign(continueUrl ?? "/");
  },
  logoutRecipient: () =>
    request("/public/recipient/logout", z.object({ ok: z.literal(true) }), {
      method: "POST",
    }),
  templates: () => request("/v1/templates", z.array(TemplateSchema)),
  createTemplate: (input: CreateTemplate) =>
    request("/v1/templates", TemplateSchema, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  exportContracts: (contracts: ContractRef[]) => download("/v1/contracts/export", { contracts }),
  checkContractDeletion: (contracts: ContractRef[]) => request("/v1/contracts/delete/check", z.array(ContractDeletionResultSchema), { method: "POST", body: JSON.stringify({ contracts }) }),
  deleteContracts: (contracts: ContractRef[]) => request("/v1/contracts/delete", z.array(ContractDeletionResultSchema), { method: "POST", body: JSON.stringify({ contracts, confirmation: "DELETE_PERMANENTLY" }) }),
  contractDeletions: () => request("/v1/contracts/deletions", z.array(ContractDeletionSchema)),
  externalContracts: () => request("/v1/external-contracts", z.array(ExternalContractSchema)),
  createExternalContract: (input: CreateExternalContract) => request("/v1/external-contracts", ExternalContractSchema, { method: "POST", body: JSON.stringify(input) }),
  updateExternalContract: (id: string, input: UpdateExternalContract) => request(`/v1/external-contracts/${id}`, ExternalContractSchema, { method: "PUT", body: JSON.stringify(input) }),
  deleteExternalContract: (id: string) => request(`/v1/external-contracts/${id}`, z.object({ removed: z.literal(true) }), { method: "DELETE" }),
  externalContractFile: async (id: string) => (await fetchFile(`/v1/external-contracts/${id}/file`)).blob,
  downloadExternalContract: (id: string) => download(`/v1/external-contracts/${id}/file`),
  saveKeyDates: (id: string, dates: KeyDates) => request(`/v1/agreements/${id}/key-dates`, AgreementSchema, { method: "PUT", body: JSON.stringify(dates) }),
  agreements: () => request("/v1/agreements", z.array(AgreementSchema)),
  agreement: (id: string) => request(`/v1/agreements/${id}`, AgreementSchema),
  agreementArtifacts: (id: string) =>
    request(`/v1/agreements/${id}/artifacts`, z.array(AgreementArtifactSchema)),
  templateDocument: async (templateId: string) => (await fetchFile(`/v1/templates/${templateId}/document`)).blob,
  agreementDocument: async (agreementId: string) => (await fetchFile(`/v1/agreements/${agreementId}/document`)).blob,
  agreementPreview: async (agreementId: string) => (await fetchFile(`/v1/agreements/${agreementId}/preview`)).blob,
  saveAgreementDocument: (agreementId: string, document: UploadWordDocument & { basedOnSha256: string }) =>
    request(`/v1/agreements/${agreementId}/document`, AgreementSchema, { method: "PUT", body: JSON.stringify(document) }),
  /** The Word file with open suggestions as tracked changes. */
  agreementRedlines: (agreementId: string) => fetchFile(`/v1/agreements/${agreementId}/redlines`),
  saveAgreementRedlines: (agreementId: string, document: UploadWordDocument) =>
    request(`/v1/agreements/${agreementId}/redlines`, AgreementSchema, { method: "PUT", body: JSON.stringify(document) }),
  saveAgreementFields: (agreementId: string, fields: AgreementFields, base: AgreementFields) =>
    request(`/v1/agreements/${agreementId}/fields`, AgreementSchema, { method: "PUT", body: JSON.stringify({ fields, base }) }),
  discardAgreementDocumentDraft: (agreementId: string) =>
    request(`/v1/agreements/${agreementId}/document/draft`, AgreementSchema, { method: "DELETE" }),
  externalPreview: async () => (await fetchFile("/public/session/preview")).blob,
  downloadAgreementArtifact: (agreementId: string, artifactId: string) =>
    download(`/v1/agreements/${agreementId}/artifacts/${artifactId}/content`),
  downloadSigningPdf: async (agreementId: string) => {
    const artifacts = await request(`/v1/agreements/${agreementId}/artifacts`, z.array(AgreementArtifactSchema)); const artifact = artifacts.find((item) => item.kind === 'signing_pdf');
    if (!artifact) throw new Error('The frozen signing PDF is unavailable.'); return download(`/v1/agreements/${agreementId}/artifacts/${artifact.id}/content`);
  },
  createAgreement: (input: CreateAgreement) =>
    request("/v1/agreements", AgreementSchema, {
      method: "POST",
      body: JSON.stringify(CreateAgreementSchema.parse(input)),
    }),
  startReview: (id: string) =>
    request(`/v1/agreements/${id}/review`, AgreementSchema, { method: "POST" }),
  sendReview: (id: string, version: number, message = "") =>
    request(`/v1/agreements/${id}/send-review`, AgreementSchema, {
      method: "POST",
      ...ifVersion(version),
      body: JSON.stringify({ message }),
    }),
  saveReviewDraft: (id: string, content: string, base: string) =>
    request(`/v1/agreements/${id}/review-draft`, AgreementSchema, {
      method: "PUT",
      body: JSON.stringify({ content, base }),
    }),
  addSuggestion: (id: string, input: CreateSuggestion) =>
    request(`/v1/agreements/${id}/suggestions`, AgreementSchema, {
      method: "POST",
      body: JSON.stringify(CreateSuggestionSchema.parse(input)),
    }),
  updateSuggestion: (
    agreementId: string,
    suggestionId: string,
    input: { replacementText: string; comment: string },
  ) =>
    request(
      `/v1/agreements/${agreementId}/suggestions/${suggestionId}`,
      AgreementSchema,
      { method: "PATCH", body: JSON.stringify(input) },
    ),
  removeSuggestion: (agreementId: string, suggestionId: string) =>
    request(
      `/v1/agreements/${agreementId}/suggestions/${suggestionId}`,
      AgreementSchema,
      { method: "DELETE" },
    ),
  resolveSuggestion: (
    agreementId: string,
    suggestionId: string,
    resolution: "accepted" | "rejected",
  ) =>
    request(
      `/v1/agreements/${agreementId}/suggestions/${suggestionId}/resolve`,
      AgreementSchema,
      { method: "POST", body: JSON.stringify({ resolution }) },
    ),
  replySuggestion: (agreementId: string, suggestionId: string, body: string) =>
    request(
      `/v1/agreements/${agreementId}/suggestions/${suggestionId}/messages`,
      AgreementSchema,
      { method: "POST", body: JSON.stringify({ body }) },
    ),
  addDocumentComment: (agreementId: string, body: string) =>
    request(`/v1/agreements/${agreementId}/comments`, AgreementSchema, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),
  updateDocumentComment: (
    agreementId: string,
    commentId: string,
    body: string,
  ) =>
    request(
      `/v1/agreements/${agreementId}/comments/${commentId}`,
      AgreementSchema,
      { method: "PATCH", body: JSON.stringify({ body }) },
    ),
  removeDocumentComment: (agreementId: string, commentId: string) =>
    request(
      `/v1/agreements/${agreementId}/comments/${commentId}`,
      AgreementSchema,
      { method: "DELETE" },
    ),
  resolveDocumentComment: (agreementId: string, commentId: string) =>
    request(
      `/v1/agreements/${agreementId}/comments/${commentId}/resolve`,
      AgreementSchema,
      { method: "POST" },
    ),
  sendForSignature: (id: string, version: number) =>
    request(`/v1/agreements/${id}/send-for-signature`, AgreementSchema, {
      method: "POST",
      ...ifVersion(version),
    }),
  voidAgreement: (id: string, reason: string) =>
    request(`/v1/agreements/${id}/void`, AgreementSchema, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  reopenAgreement: (id: string) =>
    request(`/v1/agreements/${id}/reopen`, AgreementSchema, {
      method: "POST",
      body: JSON.stringify({
        invalidateSignatures: true,
        confirmation: "VOID_SIGNATURES_AND_REOPEN",
      }),
    }),
  prepareForSignature: (id: string, version: number) =>
    request(`/v1/agreements/${id}/prepare-for-signature`, AgreementSchema, {
      method: "POST",
      ...ifVersion(version),
    }),
  acceptEntity: (agreementId: string, partyId: string) =>
    request(
      `/v1/agreements/${agreementId}/parties/${partyId}/accept-entity`,
      AgreementSchema,
      { method: "POST" },
    ),
  sign: (
    agreementId: string,
    participantId: string,
    contentSha256: string,
    signature: SignatureInput,
    passkey?: PasskeyProof,
  ) =>
    request(`/v1/agreements/${agreementId}/sign`, AgreementSchema, {
      method: "POST",
      body: JSON.stringify({ participantId, contentSha256, intentConfirmed: true, signature, passkey }),
    }),
  signingPrompt: (agreementId: string) => request(`/v1/agreements/${agreementId}/sign/passkey`, SigningPromptSchema, { method: "POST" }),
  externalSigningPrompt: () => request("/public/session/sign/passkey", SigningPromptSchema, { method: "POST" }),
  passkeys: () => request("/v1/passkeys", PasskeyOverviewSchema),
  passkeyConfirmation: () => request("/v1/passkeys/confirm", z.object({ prompt: PasskeyOptionsSchema.nullable() }), { method: "POST" }),
  passkeyOptions: (proof?: PasskeyProof) => request("/v1/passkeys/options", PasskeyOptionsSchema, { method: "POST", body: JSON.stringify({ proof }) }),
  addPasskey: (requestId: string, response: unknown) => request("/v1/passkeys", PasskeyOverviewSchema, { method: "POST", body: JSON.stringify({ requestId, response }) }),
  removePasskey: (id: string, proof?: PasskeyProof) => request(`/v1/passkeys/${encodeURIComponent(id)}/remove`, PasskeyOverviewSchema, { method: "POST", body: JSON.stringify({ proof }) }),
  updateSigningRule: (requireStrongSigning: boolean, proof?: PasskeyProof) => request("/v1/entity/signing", CustomerEntitySchema, { method: "PUT", body: JSON.stringify({ requireStrongSigning, proof }) }),
  resetMemberPasskeys: (membershipId: string, proof?: PasskeyProof) => request(`/v1/entity-members/${encodeURIComponent(membershipId)}/reset-passkeys`, z.object({ removed: z.number() }), { method: "POST", body: JSON.stringify({ proof }) }),
  invitations: (agreementId: string) => request(`/v1/agreements/${agreementId}/invitations`, z.array(InvitationResponseSchema)),
  invite: (agreementId: string, participantId: string) =>
    request(
      `/v1/agreements/${agreementId}/participants/${participantId}/invite`,
      InvitationResponseSchema,
      { method: "POST" },
    ),
  exchangeInvitation: (token: string) =>
    request(
      "/public/invitations/exchange",
      z.union([
        z.object({ accepted: z.literal(true) }),
        z.object({
          accepted: z.literal(false),
          verificationRequired: z.literal(true),
          message: z.string(),
        }),
      ]),
      { method: "POST", body: JSON.stringify({ token }) },
    ),
  exchangeAccess: (token: string) =>
    request(
      "/public/access/exchange",
      z.object({ accepted: z.literal(true) }),
      { method: "POST", body: JSON.stringify({ token }) },
    ),
  exchangeIntegrationSession: (token: string) =>
    request(
      "/public/integration-sessions/exchange",
      z.union([
        z.object({ accepted: z.literal(true), returnUrl: z.string().url() }),
        z.object({ accepted: z.literal(false), authenticationRequired: z.literal(true), authenticationUrl: z.string().url() }),
      ]),
      { method: "POST", body: JSON.stringify({ token }) },
    ),
  externalSession: () => request("/public/session", ExternalViewSchema),
  externalArtifacts: () =>
    request("/public/session/artifacts", z.array(AgreementArtifactSchema)),
  downloadExternalArtifact: (artifactId: string) =>
    download(`/public/session/artifacts/${artifactId}/content`),
  onboardExternal: (input: {
    name: string;
    title: string;
    capacity: string;
    authorityConfirmed: boolean;
    entity: {
      legalName: string;
      businessAddress?: string;
      registrationNumber?: string;
      jurisdiction?: string;
    };
  }) =>
    request("/public/session/onboarding", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  externalSuggest: (input: {
    originalText: string;
    replacementText: string;
    comment: string;
    anchor?: { start: number; end: number };
  }) =>
    request("/public/session/suggestions", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  externalRedlines: () => fetchFile("/public/session/redlines"),
  externalSaveRedlines: (document: UploadWordDocument) =>
    request("/public/session/redlines", ExternalViewSchema, { method: "PUT", body: JSON.stringify(document) }),
  externalSaveReviewDraft: (content: string, base: string) =>
    request("/public/session/review-draft", ExternalViewSchema, {
      method: "PUT",
      body: JSON.stringify({ content, base }),
    }),
  externalUpdateSuggestion: (
    suggestionId: string,
    input: { replacementText: string; comment: string },
  ) =>
    request(`/public/session/suggestions/${suggestionId}`, ExternalViewSchema, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  externalRemoveSuggestion: (suggestionId: string) =>
    request(`/public/session/suggestions/${suggestionId}`, ExternalViewSchema, {
      method: "DELETE",
    }),
  externalResolveSuggestion: (
    suggestionId: string,
    resolution: "accepted" | "rejected",
  ) =>
    request(
      `/public/session/suggestions/${suggestionId}/resolve`,
      ExternalViewSchema,
      { method: "POST", body: JSON.stringify({ resolution }) },
    ),
  externalReplySuggestion: (suggestionId: string, body: string) =>
    request(
      `/public/session/suggestions/${suggestionId}/messages`,
      ExternalViewSchema,
      { method: "POST", body: JSON.stringify({ body }) },
    ),
  externalDocumentComment: (body: string) =>
    request("/public/session/comments", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),
  externalUpdateDocumentComment: (commentId: string, body: string) =>
    request(`/public/session/comments/${commentId}`, ExternalViewSchema, {
      method: "PATCH",
      body: JSON.stringify({ body }),
    }),
  externalRemoveDocumentComment: (commentId: string) =>
    request(`/public/session/comments/${commentId}`, ExternalViewSchema, {
      method: "DELETE",
    }),
  returnReview: (message = "") =>
    request("/public/session/return-review", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  approveExternalForSignature: () =>
    request("/public/session/approve-for-signature", ExternalViewSchema, {
      method: "POST",
    }),
  reopenExternalReview: () =>
    request("/public/session/reopen-review", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify({
        invalidateSignatures: true,
        confirmation: "VOID_SIGNATURES_AND_REOPEN",
      }),
    }),
  declineExternal: (reason: string) =>
    request("/public/session/decline", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  externalSign: (contentSha256: string, signature: SignatureInput, passkey?: PasskeyProof) =>
    request("/public/session/sign", ExternalViewSchema, {
      method: "POST",
      body: JSON.stringify({ contentSha256, intentConfirmed: true, signature, passkey }),
    }),
  downloadExternalSigningPdf: async () => {
    const artifacts = await request('/public/session/artifacts', z.array(AgreementArtifactSchema)); const artifact = artifacts.find((item) => item.kind === 'signing_pdf');
    if (!artifact) throw new Error('The frozen signing PDF is unavailable.'); return download(`/public/session/artifacts/${artifact.id}/content`);
  },
  nominateSignatory: (input: { name: string; email: string; title?: string }) =>
    request(
      "/public/session/nominate",
      ExternalViewSchema.extend({
        nominatedInvitation: InvitationResponseSchema,
      }).or(ExternalViewSchema),
      { method: "POST", body: JSON.stringify(input) },
    ),
  notifications: () =>
    request("/v1/notifications", z.array(NotificationSchema)),
  readNotification: (id: string) =>
    request(`/v1/notifications/${id}/read`, NotificationSchema, {
      method: "POST",
    }),
  readAllNotifications: () =>
    request("/v1/notifications/read-all", z.object({ updated: z.number() }), {
      method: "POST",
    }),
};

export function statusLabel(status: Agreement["status"]): string {
  if (status === "voided") return "cancelled";
  return status.replaceAll("_", " ");
}
