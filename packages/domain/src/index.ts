import { z } from 'zod';

// One presentation contract drives both the browser document and the frozen PDF.
// Geometry is expressed in CSS pixels; PDF renderers convert at 96 px = 72 pt.
export const DOCUMENT_PRESENTATION = Object.freeze({
  paperBackground: '#f8f6f1',
  text: '#242424',
  muted: '#777777',
  signatureInk: '#111111',
  signedRule: '#2d805f',
  paperWidthPx: 794,
  paddingPx: 72,
  bodyFontSizePx: 16,
  lineHeight: 1.75,
  signatureGapPx: 42,
  signatureBlockHeightPx: 320,
});

export function formatDocumentDate(value: string): string {
  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(value));
}

export const AgreementStatusSchema = z.enum([
  'draft',
  'in_review',
  'ready_for_signature',
  'out_for_signature',
  'partially_signed',
  'executed',
  'declined',
  'voided',
  'expired',
]);
export type AgreementStatus = z.infer<typeof AgreementStatusSchema>;

export const SuggestionStatusSchema = z.enum(['open', 'accepted', 'rejected', 'countered']);
export const ParticipantRoleSchema = z.enum(['owner', 'reviewer', 'signatory']);
export const ParticipantStatusSchema = z.enum(['not_invited', 'invited', 'reviewed', 'signed', 'declined']);
export const PartyRoleSchema = z.enum(['sender', 'counterparty']);
export const PartyStatusSchema = z.enum(['invited', 'onboarding', 'reviewing', 'ready', 'signing', 'executed']);
export const SigningCapacitySchema = z.enum(['authorized_representative', 'director', 'officer', 'personally', 'other']);
export const ParticipantPermissionSchema = z.enum(['read', 'comment', 'suggest', 'sign', 'nominate_signatory']);
export const EntityVerificationStatusSchema = z.enum(['unconfirmed', 'confirmed', 'change_pending']);
export const ReviewAssigneeSchema = z.enum(['sender', 'counterparty']);
export const MentionSchema = z.object({ participantId: z.string().min(1), displayName: z.string().min(1).max(160) });
export type Mention = z.infer<typeof MentionSchema>;
export const SignatureInputSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('typed'), typedName: z.string().min(2).max(160), imageDataUrl: z.null().default(null) }),
  z.object({ method: z.literal('drawn'), typedName: z.string().min(2).max(160), imageDataUrl: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(300_000) }),
]);
export type SignatureInput = z.infer<typeof SignatureInputSchema>;
export const SignatureRecordSchema = z.object({
  method: z.enum(['typed', 'drawn']), typedName: z.string().min(2).max(160), imageDataUrl: z.string().nullable(),
  signedContentSha256: z.string().length(64), signedAt: z.string().datetime(),
  signedArtifactSha256: z.string().length(64).nullable().default(null),
  signingEnvelopeId: z.string().min(1).nullable().default(null),
  provider: z.enum(['development_witness', 'platform_electronic_signature', 'external_provider']).default('development_witness'),
  providerSignatureId: z.string().min(1).nullable().default(null),
  // 'oidc_mfa' is a sign-in the identity provider reported as two-factor or passkey.
  authenticationMethod: z.enum(['development', 'oidc', 'oidc_mfa', 'invitation', 'email_code', 'passkey', 'integration_handoff', 'federated_oidc']).default('development'),
  authenticationIssuer: z.string().min(1).max(500).nullable().default(null),
  authenticationSubject: z.string().min(1).max(255).nullable().default(null),
  authenticationTime: z.string().datetime().nullable().default(null),
  consentText: z.string().min(1).max(1000).default('I intend to sign this agreement electronically and adopt this mark as my signature.'),
  consentVersion: z.string().min(1).max(40).default('2026-08-30'),
});
export type SignatureRecord = z.infer<typeof SignatureRecordSchema>;
/** Why signatures stopped counting: the text was reopened, the sender cancelled, or the other side declined. */
export const InvalidationReasonSchema = z.enum(['review_reopened', 'agreement_voided', 'agreement_declined']);
export type InvalidationReason = z.infer<typeof InvalidationReasonSchema>;
export const InvalidatedSignatureSchema = z.object({
  participantId: z.string().min(1), participantName: z.string().min(1).max(160), signature: SignatureRecordSchema,
  invalidatedAt: z.string().datetime(), invalidatedByParticipantId: z.string().min(1), reason: InvalidationReasonSchema,
});
export type InvalidatedSignature = z.infer<typeof InvalidatedSignatureSchema>;

export const SignatureEvidenceSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), agreementId: z.string().min(1), participantId: z.string().min(1),
  personId: z.string().min(1).nullable(), partyId: z.string().min(1).nullable(), revision: z.number().int().positive(),
  contentSha256: z.string().length(64), status: z.enum(['active', 'invalidated']), signature: SignatureRecordSchema,
  supersedesEvidenceId: z.string().min(1).nullable(),
  invalidatedAt: z.string().datetime().nullable(), invalidatedByParticipantId: z.string().min(1).nullable(),
  invalidationReason: InvalidationReasonSchema.nullable(), createdAt: z.string().datetime(),
});
export type SignatureEvidence = z.infer<typeof SignatureEvidenceSchema>;

export const SigningEnvelopeSchema = z.object({
  id: z.string().min(1), revision: z.number().int().positive(), contentSha256: z.string().length(64),
  signingArtifactId: z.string().min(1), signingArtifactSha256: z.string().length(64),
  status: z.enum(['active', 'invalidated', 'executed']), frozenAt: z.string().datetime(),
  invalidatedAt: z.string().datetime().nullable().default(null),
});
export type SigningEnvelope = z.infer<typeof SigningEnvelopeSchema>;

export const ThreadMessageSchema = z.object({
  id: z.string().min(1), authorId: z.string().min(1), authorName: z.string().min(1).max(160),
  body: z.string().min(1).max(4000), createdAt: z.string().datetime(),
  mentions: z.array(MentionSchema).default([]),
});
export type ThreadMessage = z.infer<typeof ThreadMessageSchema>;

export const LegalEntitySchema = z.object({
  id: z.string().min(1),
  externalId: z.string().max(255).nullable(),
  legalName: z.string().min(1).max(240).nullable(),
  businessAddress: z.string().min(1).max(500).nullable().default(null),
  registrationNumber: z.string().max(100).nullable(),
  jurisdiction: z.string().max(100).nullable(),
  verificationStatus: EntityVerificationStatusSchema.default('unconfirmed'),
  proposedDetails: z.object({
    legalName: z.string().min(1).max(240),
    businessAddress: z.string().min(1).max(500).nullable().default(null),
    registrationNumber: z.string().max(100).nullable(),
    jurisdiction: z.string().max(100).nullable(),
  }).nullable().default(null),
});
export type LegalEntity = z.infer<typeof LegalEntitySchema>;

// A customer entity is both the tenant/security boundary and the legal person
// whose templates and agreements are being managed. ByteCrunch operates the
// platform; it is not a parent workspace for customer entities.
export const EntityRoleSchema = z.enum(['administrator', 'template_manager', 'contract_manager', 'signatory', 'viewer']);
export type EntityRole = z.infer<typeof EntityRoleSchema>;
export const EntityPermissionSchema = z.enum([
  'entity.manage', 'members.manage', 'templates.read', 'templates.write',
  'agreements.read', 'agreements.write', 'agreements.sign',
]);
export type EntityPermission = z.infer<typeof EntityPermissionSchema>;
export const ENTITY_ROLE_PERMISSIONS: Readonly<Record<EntityRole, readonly EntityPermission[]>> = {
  administrator: ['entity.manage', 'members.manage', 'templates.read', 'templates.write', 'agreements.read', 'agreements.write', 'agreements.sign'],
  template_manager: ['templates.read', 'templates.write', 'agreements.read'],
  contract_manager: ['templates.read', 'agreements.read', 'agreements.write'],
  signatory: ['templates.read', 'agreements.read', 'agreements.sign'],
  viewer: ['templates.read', 'agreements.read'],
};
export function permissionsForEntityRoles(roles: readonly EntityRole[]): EntityPermission[] {
  return [...new Set(roles.flatMap((role) => ENTITY_ROLE_PERMISSIONS[role]))];
}
function safeSvgDataUrl(value: string): boolean {
  const match = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match) return true;
  try {
    const svg = atob(match[1]!);
    if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg)) return false;
    if (/<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|iframe|object|embed|audio|video)\b|\bon[a-z]+\s*=|javascript:/i.test(svg)) return false;
    for (const reference of svg.matchAll(/\b(?:href|src)\s*=\s*(["'])(.*?)\1/gi)) {
      if (!reference[2]?.trim().startsWith('#')) return false;
    }
    for (const reference of svg.matchAll(/url\s*\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
      if (!reference[1]?.trim().startsWith('#')) return false;
    }
    return !/@import\b/i.test(svg);
  } catch {
    return false;
  }
}

const BrandImageDataUrlSchema = z.string()
  .max(400_000, 'Brand images must be smaller than 300 KB.')
  .regex(/^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/, 'Use a PNG, JPEG, WebP, or SVG image.')
  .refine(safeSvgDataUrl, 'SVG brand images may only contain self-contained, inactive vector content.')
  .nullable();
export const DEFAULT_PRIMARY_COLOR = '#ed650f';
export const DEFAULT_SECONDARY_COLOR = '#05a9ef';
const BrandColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const EntityBrandingSchema = z.object({
  displayName: z.string().min(1).max(120).nullable().default(null),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#ed650f'),
  secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#05a9ef'),
  // The logo is the compact square symbol; the mark is the complete horizontal
  // company lockup. Field names stay stable for stored/API compatibility.
  logoDataUrl: BrandImageDataUrlSchema.default(null),
  markDataUrl: BrandImageDataUrlSchema.default(null),
});
export type EntityBranding = z.infer<typeof EntityBrandingSchema>;
export const UpdateEntityBrandingSchema = EntityBrandingSchema;
/** Emails before a signed contract expires or renews. No days means no reminders. */
export const DateRemindersSchema = z.strictObject({
  daysBefore: z.array(z.number().int().min(1).max(365)).max(6).default([60, 30, 7]).transform((days) => [...new Set(days)].sort((a, b) => b - a)),
  roles: z.array(z.enum(['administrator', 'contract_manager'])).min(1).default(['administrator', 'contract_manager']).transform((roles) => [...new Set(roles)]),
});
export type DateReminders = z.infer<typeof DateRemindersSchema>;
/** Emails to people who have not signed, counted from the day signatures were requested. No days means no reminders. */
export const SignerRemindersSchema = z.strictObject({
  daysAfter: z.array(z.number().int().min(1).max(90)).max(6).default([3, 7, 14]).transform((days) => [...new Set(days)].sort((a, b) => a - b)),
});
export type SignerReminders = z.infer<typeof SignerRemindersSchema>;
/** Who in the company can open a contract. `restricted` keeps it to its owner, its signers, its approvers, the people listed and administrators. */
export const ContractVisibilitySchema = z.enum(['company', 'restricted']);
export type ContractVisibility = z.infer<typeof ContractVisibilitySchema>;
export const ContractAccessSchema = z.object({ visibility: ContractVisibilitySchema.default('company'), accountIds: z.array(z.string().min(1)).max(200).default([]) });
export type ContractAccess = z.infer<typeof ContractAccessSchema>;
export const ContractRulesSchema = z.object({
  // Someone on the list must approve the exact text before the company sends it for signature or signs it.
  approvalRequired: z.boolean().default(false),
  approverAccountIds: z.array(z.string().min(1)).max(50).default([]),
  newContractVisibility: ContractVisibilitySchema.default('company'),
});
export type ContractRules = z.infer<typeof ContractRulesSchema>;
export const UpdateContractRulesSchema = z.strictObject({
  approvalRequired: z.boolean(), approverAccountIds: z.array(z.string().min(1)).max(50), newContractVisibility: ContractVisibilitySchema,
}).refine((value) => !value.approvalRequired || value.approverAccountIds.length > 0, { path: ['approverAccountIds'], message: 'Choose at least one person who can approve.' });
export type UpdateContractRules = z.infer<typeof UpdateContractRulesSchema>;

export const CustomerEntitySchema = z.object({
  id: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  legalName: z.string().min(1).max(240),
  businessAddress: z.string().max(500).nullable().default(null),
  registrationNumber: z.string().max(100).nullable().default(null),
  jurisdiction: z.string().max(100).nullable().default(null),
  branding: EntityBrandingSchema.default({ displayName: null, primaryColor: '#ed650f', secondaryColor: '#05a9ef', logoDataUrl: null, markDataUrl: null }),
  // The company's own members must confirm with a passkey, or have signed in with two factors, to sign.
  requireStrongSigning: z.boolean().default(false),
  dateReminders: DateRemindersSchema.prefault({}),
  signerReminders: SignerRemindersSchema.prefault({}),
  contractRules: ContractRulesSchema.prefault({}),
  createdAt: z.string().datetime(),
});
export type CustomerEntity = z.infer<typeof CustomerEntitySchema>;

export const DEFAULT_PRODUCT_NAME = 'ByteCrunch Contracts';
const SourceUrlSchema = z.string().trim().url().max(500).regex(/^https?:\/\//i, 'Use a web address that starts with https://.');
export const InstallationSettingsSchema = z.object({
  productName: z.string().trim().min(1).max(60).default(DEFAULT_PRODUCT_NAME),
  // The logo is the sign-in lockup; the icon is the square symbol, also used as the tab icon.
  logoDataUrl: BrandImageDataUrlSchema.default(null),
  iconDataUrl: BrandImageDataUrlSchema.default(null),
  accentColor: BrandColorSchema.default(DEFAULT_PRIMARY_COLOR),
  secondaryColor: BrandColorSchema.default(DEFAULT_SECONDARY_COLOR),
  supportEmail: z.string().email().max(320).nullable().default(null),
  footerText: z.string().trim().min(1).max(160).nullable().default(null),
  // The AGPL requires offering users the source of the version they are using.
  sourceUrl: SourceUrlSchema.default('https://github.com/topoutgroup/openclm'),
});
export type InstallationSettings = z.infer<typeof InstallationSettingsSchema>;

/** A company's own name and colours win; anything it left at the default follows the installation. */
export function effectiveBrand(settings: InstallationSettings, branding?: EntityBranding | null): { name: string; accentColor: string; secondaryColor: string } {
  const own = (color: string | undefined, untouched: string) => (color && color.toLowerCase() !== untouched ? color : undefined);
  return {
    name: branding?.displayName ?? settings.productName,
    accentColor: own(branding?.primaryColor, DEFAULT_PRIMARY_COLOR) ?? settings.accentColor,
    secondaryColor: own(branding?.secondaryColor, DEFAULT_SECONDARY_COLOR) ?? settings.secondaryColor,
  };
}
/**
 * The logo to show next to `effectiveBrand().name`. A company with any branding of its own never gets the
 * installation's logo, so two brands are not mixed. A lockup contains the name; a symbol needs it beside it.
 */
export function effectiveLogo(settings: InstallationSettings, branding?: EntityBranding | null): { dataUrl: string; kind: 'lockup' | 'symbol' } | null {
  const own = Boolean(branding?.displayName || branding?.markDataUrl || branding?.logoDataUrl);
  const [lockup, symbol] = own ? [branding?.markDataUrl, branding?.logoDataUrl] : [settings.logoDataUrl, settings.iconDataUrl];
  if (lockup) return { dataUrl: lockup, kind: 'lockup' };
  return symbol ? { dataUrl: symbol, kind: 'symbol' } : null;
}
export const UpdateInstallationSettingsSchema = z.strictObject({
  productName: z.string().trim().min(1).max(60),
  logoDataUrl: BrandImageDataUrlSchema.optional(),
  iconDataUrl: BrandImageDataUrlSchema.optional(),
  accentColor: BrandColorSchema.optional(),
  secondaryColor: BrandColorSchema.optional(),
  supportEmail: z.string().trim().email().max(320).nullable().optional(),
  footerText: z.string().trim().min(1).max(160).nullable().optional(),
  sourceUrl: SourceUrlSchema.optional(),
});
const emailFields = {
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  security: z.enum(['starttls', 'tls', 'none']),
  username: z.string().trim().max(320),
  from: z.string().trim().min(3).max(320).regex(/^[^\r\n]+$/),
};
export const UpdateEmailSettingsSchema = z.strictObject({ ...emailFields, password: z.string().max(500).optional() });
export type UpdateEmailSettings = z.infer<typeof UpdateEmailSettingsSchema>;
export const StoredEmailSettingsSchema = z.object({ ...emailFields, passwordCiphertext: z.string().nullable() });
export type StoredEmailSettings = z.infer<typeof StoredEmailSettingsSchema>;
export const EmailSettingsViewSchema = z.object({ ...emailFields, passwordSet: z.boolean() });
/** Written into each sealed PDF, and the retention recorded on each new file. */
export const SigningSettingsSchema = z.strictObject({
  sealName: z.string().trim().min(1).max(120),
  sealLocation: z.string().trim().max(120),
  sealContact: z.string().trim().max(320),
  retentionDays: z.number().int().min(1).max(36_500),
});
export type SigningSettings = z.infer<typeof SigningSettingsSchema>;
export const PublicInstallationSchema = InstallationSettingsSchema.extend({
  /** What the server is running as, so the app can mark anything that is not the live one. */
  environment: z.enum(['development', 'test', 'staging', 'production']),
});
export const InstallationOwnerSchema = z.object({
  email: z.string().email(),
  addedBy: z.string().email(),
  addedAt: z.string().datetime(),
});
export const AddInstallationOwnerSchema = z.strictObject({ email: z.string().trim().toLowerCase().pipe(z.string().email()) });
export const InstallationRecordSchema = z.object({
  settings: InstallationSettingsSchema.prefault({}),
  owners: z.array(InstallationOwnerSchema).default([]),
  email: StoredEmailSettingsSchema.nullable().default(null),
  signing: SigningSettingsSchema.nullable().default(null),
  setupCompletedAt: z.string().datetime().nullable().default(null),
});
export type InstallationRecord = z.infer<typeof InstallationRecordSchema>;
export const InstallationAuditEventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['settings.updated', 'owner.added', 'owner.removed', 'email.updated', 'signing.updated', 'setup.completed']),
  actorAccountId: z.string().min(1),
  actorEmail: z.string().email(),
  changes: z.array(z.object({ field: z.string().min(1), before: z.string().nullable(), after: z.string().nullable() })),
  createdAt: z.string().datetime(),
});
export type InstallationAuditEvent = z.infer<typeof InstallationAuditEventSchema>;
export const InstallationViewSchema = z.object({
  settings: InstallationSettingsSchema,
  owners: z.array(z.object({
    email: z.string().email(),
    // Owners named on the server cannot be removed in the app, which keeps a
    // recovery path when every owner added in the app has left.
    source: z.enum(['server', 'app']),
    addedBy: z.string().email().nullable(),
    addedAt: z.string().datetime().nullable(),
  })),
  history: z.array(InstallationAuditEventSchema),
  email: EmailSettingsViewSchema.nullable(),
  /** True when the server's own SMTP variables are used because nothing is saved in the app. */
  emailFromServer: z.boolean(),
  /** The server's own SMTP variables, used until settings are saved in the app. */
  serverEmail: z.object({ host: z.string(), port: z.number(), from: z.string() }).nullable(),
  signing: SigningSettingsSchema.nullable(),
  /** The server's own values, used until signing settings are saved in the app. */
  serverSigning: SigningSettingsSchema,
  setupCompletedAt: z.string().datetime().nullable(),
});
export type InstallationView = z.infer<typeof InstallationViewSchema>;
export const CreateCustomerEntitySchema = CustomerEntitySchema.pick({
  slug: true, legalName: true, businessAddress: true, registrationNumber: true, jurisdiction: true,
}).partial({ businessAddress: true, registrationNumber: true, jurisdiction: true });

export const UpdateEntityProfileSchema = z.strictObject({
  legalName: CustomerEntitySchema.shape.legalName,
  businessAddress: CustomerEntitySchema.shape.businessAddress,
  registrationNumber: CustomerEntitySchema.shape.registrationNumber,
  jurisdiction: CustomerEntitySchema.shape.jurisdiction,
});
export type UpdateEntityProfile = z.infer<typeof UpdateEntityProfileSchema>;

export const AccountSchema = z.object({
  id: z.string().min(1), email: z.string().email(), displayName: z.string().min(1).max(160), createdAt: z.string().datetime(),
  // Set when only this company's SSO vouches for the email. Such an account is
  // separate from the installation-wide account with the same address.
  companySsoEntityId: z.string().min(1).optional(),
});
export type Account = z.infer<typeof AccountSchema>;
export const AuthIdentitySchema = z.object({
  id: z.string().min(1), accountId: z.string().min(1), provider: z.enum(['dev', 'oidc', 'email']),
  issuer: z.string().min(1), subject: z.string().min(1), emailVerified: z.boolean(), createdAt: z.string().datetime(),
});
export type AuthIdentity = z.infer<typeof AuthIdentitySchema>;
export const EntityMembershipSchema = z.object({
  id: z.string().min(1), accountId: z.string().min(1), entityId: z.string().min(1),
  roles: z.array(EntityRoleSchema).min(1), permissions: z.array(EntityPermissionSchema),
  status: z.enum(['invited', 'active', 'suspended']), createdAt: z.string().datetime(),
});
export type EntityMembership = z.infer<typeof EntityMembershipSchema>;
export const EntityMembershipViewSchema = EntityMembershipSchema.extend({ entity: CustomerEntitySchema });
export type EntityMembershipView = z.infer<typeof EntityMembershipViewSchema>;
export const EntityMemberViewSchema = z.object({ membership: EntityMembershipSchema, account: AccountSchema });
export type EntityMemberView = z.infer<typeof EntityMemberViewSchema>;
export const InviteEntityMemberSchema = z.object({ email: z.string().email(), roles: z.array(EntityRoleSchema).min(1) });
export const UpdateEntityMemberSchema = z.object({ roles: z.array(EntityRoleSchema).min(1) });
export const EntityMemberInvitationSchema = z.object({
  id: z.string().min(1), entityId: z.string().min(1), email: z.string().email(), roles: z.array(EntityRoleSchema).min(1),
  tokenHash: z.string().length(64), status: z.enum(['pending', 'accepted', 'revoked', 'expired']),
  invitedByAccountId: z.string().min(1), acceptedByAccountId: z.string().min(1).nullable(),
  expiresAt: z.string().datetime(), createdAt: z.string().datetime(), acceptedAt: z.string().datetime().nullable(),
  // The person asked for an account on the bundled sign-in server, which `infra/keycloak/enable-mcp.mjs` creates.
  signInAccount: z.object({ status: z.enum(['requested', 'done']), requestedAt: z.string().datetime() }).optional(),
});
export type EntityMemberInvitation = z.infer<typeof EntityMemberInvitationSchema>;

export const AgreementAccessSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), agreementId: z.string().min(1),
  participantId: z.string().min(1), accountId: z.string().min(1), status: z.enum(['active', 'revoked']),
  grantedAt: z.string().datetime(), lastAccessedAt: z.string().datetime().nullable().default(null),
});
export type AgreementAccess = z.infer<typeof AgreementAccessSchema>;
export const AccessChallengeSchema = z.object({
  id: z.string().min(1), accountId: z.string().min(1), agreementAccessId: z.string().min(1),
  tokenHash: z.string().length(64), status: z.enum(['pending', 'accepted', 'expired']),
  expiresAt: z.string().datetime(), createdAt: z.string().datetime(), acceptedAt: z.string().datetime().nullable(),
});
export type AccessChallenge = z.infer<typeof AccessChallengeSchema>;
export const RecipientLoginChallengeSchema = z.object({
  id: z.string().min(1), accountId: z.string().min(1).nullable(), email: z.string().email(), codeHash: z.string().length(64),
  status: z.enum(['pending', 'accepted', 'expired', 'locked']), attempts: z.number().int().nonnegative().max(5),
  expiresAt: z.string().datetime(), createdAt: z.string().datetime(), acceptedAt: z.string().datetime().nullable(),
});
export type RecipientLoginChallenge = z.infer<typeof RecipientLoginChallengeSchema>;
export const PasskeyCredentialSchema = z.object({
  id: z.string().min(1), accountId: z.string().min(1), publicKey: z.string().min(1), counter: z.number().int().nonnegative(),
  transports: z.array(z.string()).default([]), deviceType: z.enum(['singleDevice', 'multiDevice']), backedUp: z.boolean(),
  name: z.string().min(1).max(100), createdAt: z.string().datetime(), lastUsedAt: z.string().datetime().nullable(),
  // Only a passkey added from a signed-in workspace proves a member's identity for signing.
  // One added in the recipient inbox rests on access to the mailbox alone.
  addedFrom: z.enum(['recipient_inbox', 'workspace']).default('recipient_inbox'),
  // Set when added from a company SSO session: that company vouches for it, so it counts there only.
  companySsoEntityId: z.string().min(1).nullable().default(null),
});
export type PasskeyCredential = z.infer<typeof PasskeyCredentialSchema>;
export const PasskeyChallengeSchema = z.object({
  id: z.string().min(1), accountId: z.string().min(1).nullable(), purpose: z.enum(['registration', 'authentication', 'member_registration', 'member_confirmation', 'signing']), challenge: z.string().min(20),
  // What a 'signing' challenge confirms. It is useless for any other agreement or revision.
  signing: z.object({ agreementId: z.string().min(1), participantId: z.string().min(1), revision: z.number().int().positive(), contentSha256: z.string().length(64) }).nullable().default(null),
  status: z.enum(['pending', 'accepted', 'expired']), attempts: z.number().int().nonnegative().max(5), expiresAt: z.string().datetime(), createdAt: z.string().datetime(),
});
export type PasskeyChallenge = z.infer<typeof PasskeyChallengeSchema>;
/** An answer to a passkey prompt, with the request it answers. */
export const PasskeyProofSchema = z.object({ requestId: z.string().min(1), response: z.looseObject({ id: z.string().min(1) }) });
export type PasskeyProof = z.infer<typeof PasskeyProofSchema>;
export const RecipientInboxItemSchema = z.object({
  accessId: z.string().min(1), tenantId: z.string().min(1), entityName: z.string().min(1), agreementId: z.string().min(1),
  title: z.string().min(1), agreementStatus: AgreementStatusSchema, participantId: z.string().min(1), participantName: z.string().min(1),
  participantRole: ParticipantRoleSchema, participantStatus: ParticipantStatusSchema, action: z.enum(['review', 'sign', 'approve', 'waiting', 'complete']),
  updatedAt: z.string().datetime(),
});
export type RecipientInboxItem = z.infer<typeof RecipientInboxItemSchema>;

export const AgreementPartySchema = z.object({
  id: z.string().min(1),
  role: PartyRoleSchema,
  entity: LegalEntitySchema,
  status: PartyStatusSchema,
  minimumSignatures: z.number().int().nonnegative(),
});
export type AgreementParty = z.infer<typeof AgreementPartySchema>;

// A stored Word file. Bytes live in the document store, addressed by digest.
export const WordDocumentSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
});
export type WordDocument = z.infer<typeof WordDocumentSchema>;

export const MAX_WORD_DOCUMENT_BYTES = 15 * 1024 * 1024;
export const UploadWordDocumentSchema = z.object({
  fileName: z.string().min(1).max(255).regex(/\.docx$/i, 'Upload a Word document in .docx format.'),
  contentBase64: z.base64().min(1).max(Math.ceil(MAX_WORD_DOCUMENT_BYTES / 3) * 4),
});
export type UploadWordDocument = z.infer<typeof UploadWordDocumentSchema>;
/** `basedOnSha256` is the file the editor opened, so that a colleague's newer one is not replaced unseen. */
export const SaveAgreementDocumentSchema = UploadWordDocumentSchema.extend({ basedOnSha256: z.string().length(64).optional() });
export type SaveAgreementDocument = z.infer<typeof SaveAgreementDocumentSchema>;

export const TEMPLATE_VARIABLES = [
  '{{sender.legal_name}}', '{{sender.business_address}}', '{{counterparty.legal_name}}', '{{counterparty.business_address}}', '{{signature_blocks}}',
] as const;

/** Fields for documents that have their own signature lines. Only Word documents support them. */
export const WORD_SIGNATURE_VARIABLES = [
  '{{sender.signature}}', '{{sender.signatory_name}}', '{{sender.signatory_title}}', '{{sender.signatory_email}}', '{{sender.signature_date}}',
  '{{counterparty.signature}}', '{{counterparty.signatory_name}}', '{{counterparty.signatory_title}}', '{{counterparty.signatory_email}}', '{{counterparty.signature_date}}',
] as const;

export const TemplateSchema = z.object({
  id: z.string().min(1),
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1).max(160),
  version: z.number().int().positive(),
  description: z.string().max(500).default(''),
  // For Word templates this is the text extracted from the document.
  content: z.string().min(1),
  document: WordDocumentSchema.nullable().default(null),
  createdAt: z.string().datetime(),
});
export type Template = z.infer<typeof TemplateSchema>;

export const CUSTOM_FIELD = /\{\{custom\.([a-z0-9_]{1,80})\}\}/g;
export const AgreementFieldsSchema = z.record(z.string().regex(/^[a-z0-9_]{1,80}$/), z.string().max(4000));
export type AgreementFields = z.infer<typeof AgreementFieldsSchema>;
/** `base` holds the values the editor started from, so that a colleague's change to another field is kept. */
export const UpdateAgreementFieldsSchema = z.object({ fields: AgreementFieldsSchema, base: AgreementFieldsSchema.optional() });

/** Turns a name such as "Proposal due date" into the field `{{custom.proposal_due_date}}`. */
export function customFieldFor(name: string): string | null {
  const key = name.normalize('NFKD').replace(/['’\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+/, '').slice(0, 80).replace(/_+$/, '');
  return key ? `{{custom.${key}}}` : null;
}

/** The template's own fields, in the order they appear. */
export function customFieldsIn(text: string): Array<{ key: string; label: string }> {
  return [...new Set([...text.matchAll(CUSTOM_FIELD)].map((match) => match[1]!))].map((key) => {
    const label = key.replaceAll('_', ' ').trim();
    return { key, label: label ? label[0]!.toUpperCase() + label.slice(1) : key };
  });
}

/** Names what is still blank: custom fields without a value, and lines left to fill in by hand. */
export function findBlanks(text: string, fields: AgreementFields = {}): string[] {
  const blanks = customFieldsIn(text).filter(({ key }) => !fields[key]?.trim()).map(({ label }) => label);
  for (const line of text.split('\n')) {
    // A line of nothing but underscores is a divider.
    if (/^[\s_]*$/.test(line)) continue;
    let end = 0;
    for (const match of line.matchAll(/_{4,}/g)) {
      const label = line.slice(end, match.index).trim().replace(/[\s:]+$/, '').split(/[.,;:]\s+/).at(-1)!.split(/\s+/).slice(-8).join(' ');
      // Signature lines are meant to be blank until someone signs.
      if (end > 0 || !/^(?:signed|signature|by|(?:printed? )?name|title|date)$/i.test(label)) blanks.push(label.replace(/^[^\p{L}\p{N}]+/u, '') || 'Unnamed blank');
      end = match.index + match[0].length;
    }
  }
  return blanks;
}

export const RequiredEntityFieldSchema = z.enum(['businessAddress']);
export type RequiredEntityField = z.infer<typeof RequiredEntityFieldSchema>;

export function requiredEntityFieldsForTemplate(content: string, partyRole: 'sender' | 'counterparty'): RequiredEntityField[] {
  return content.includes(`{{${partyRole}.business_address}}`) ? ['businessAddress'] : [];
}

export const ParticipantSchema = z.object({
  id: z.string().min(1),
  personId: z.string().min(1).nullable().default(null),
  externalSubjectId: z.string().min(1).max(255).nullable().default(null),
  externalPrincipalId: z.string().min(1).nullable().default(null),
  email: z.string().email(),
  name: z.string().min(1).max(160),
  role: ParticipantRoleSchema,
  required: z.boolean(),
  status: ParticipantStatusSchema,
  signedAt: z.string().datetime().nullable(),
  signature: SignatureRecordSchema.nullable().default(null),
  partyId: z.string().nullable().default(null),
  title: z.string().max(160).nullable().default(null),
  capacity: SigningCapacitySchema.nullable().default(null),
  authorityConfirmed: z.boolean().default(false),
  onboardingCompletedAt: z.string().datetime().nullable().default(null),
  permissions: z.array(ParticipantPermissionSchema).default(['read']),
});
export type Participant = z.infer<typeof ParticipantSchema>;

export const PersonSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), email: z.string().email(),
  displayName: z.string().min(1).max(160), createdAt: z.string().datetime(),
});
export type Person = z.infer<typeof PersonSchema>;

export const IntegrationSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1).max(160), mappingStrategy: z.enum(['host_asserted', 'shared_oidc', 'account_linking']),
  allowedRedirectUris: z.array(z.string().url()).min(1), allowedOrigins: z.array(z.string().url()).default([]),
  identityProviderKey: z.enum(['participant-oidc']).nullable().default(null),
  clientId: z.string().min(1).max(255).nullable().default(null), clientSecretHash: z.string().length(64).nullable().default(null),
  scopes: z.array(z.enum(['conditions:read', 'signing_sessions:write'])).min(1).default(['conditions:read', 'signing_sessions:write']),
  createdAt: z.string().datetime(),
});
export type Integration = z.infer<typeof IntegrationSchema>;
export const PublicIntegrationSchema = IntegrationSchema.omit({ clientSecretHash: true });
export type PublicIntegration = z.infer<typeof PublicIntegrationSchema>;
export const CreateIntegrationSchema = IntegrationSchema.pick({ name: true, key: true, mappingStrategy: true, allowedRedirectUris: true, allowedOrigins: true, identityProviderKey: true, scopes: true }).partial({ allowedOrigins: true, identityProviderKey: true, scopes: true });

export const PluginKeySchema = z.enum(['google-drive', 'enterprise-oidc', 'participant-oidc']);
export type PluginKey = z.infer<typeof PluginKeySchema>;
export const PluginCapabilitySchema = z.enum(['executed_agreement_export', 'identity_provider', 'participant_identity_provider']);
export const PluginInstallationSchema = z.object({
  id: z.string().min(1), entityId: z.string().min(1), pluginKey: PluginKeySchema,
  status: z.enum(['configured', 'enabled', 'disabled', 'error']),
  configuration: z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string())])),
  configuredSecretFields: z.array(z.string()),
  secretCiphertext: z.string().min(1).nullable(),
  lastCheckedAt: z.string().datetime().nullable(), lastError: z.string().max(1000).nullable(),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
});
export type PluginInstallation = z.infer<typeof PluginInstallationSchema>;
export const PublicPluginInstallationSchema = PluginInstallationSchema.omit({ secretCiphertext: true });
export type PublicPluginInstallation = z.infer<typeof PublicPluginInstallationSchema>;
export const ConfigurePluginInstallationSchema = z.object({
  configuration: z.record(z.string(), z.unknown()),
  enabled: z.boolean().default(true),
});

export const IdentityLinkSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), integrationId: z.string().min(1), externalSubject: z.string().min(1).max(255),
  personId: z.string().min(1), email: z.string().email(), linkingMethod: z.enum(['host_asserted', 'shared_oidc', 'account_linking']), verifiedAt: z.string().datetime(),
});
export type IdentityLink = z.infer<typeof IdentityLinkSchema>;

export const ExternalPrincipalSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), identityProviderId: z.string().min(1),
  issuer: z.string().min(1).max(500), subject: z.string().min(1).max(255), personId: z.string().min(1),
  email: z.string().email(), displayName: z.string().min(1).max(160),
  verificationMethod: z.enum(['federated_oidc', 'host_asserted', 'account_linking']),
  verifiedAt: z.string().datetime(), authenticationTime: z.string().datetime().nullable().default(null),
});
export type ExternalPrincipal = z.infer<typeof ExternalPrincipalSchema>;

export const IntegrationSessionSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), integrationId: z.string().min(1), personId: z.string().min(1),
  externalSubject: z.string().min(1).max(255), agreementId: z.string().min(1), participantId: z.string().min(1), tokenHash: z.string().length(64),
  identityIssuer: z.string().min(1).max(500).default('urn:bytecrunch:legacy-subject'), externalPrincipalId: z.string().min(1).nullable().default(null),
  status: z.enum(['pending', 'authenticating', 'accepted', 'expired']), returnUrl: z.string().url(), expiresAt: z.string().datetime(), createdAt: z.string().datetime(), acceptedAt: z.string().datetime().nullable(),
});
export type IntegrationSession = z.infer<typeof IntegrationSessionSchema>;

export const CreateIntegrationSessionSchema = z.object({
  integrationKey: z.string().min(1), subject: z.string().min(1).max(255), email: z.string().email(), displayName: z.string().min(1).max(160).optional(),
  templateKey: z.string().min(1), title: z.string().min(1).max(200).optional(), returnUrl: z.string().url(), metadata: z.record(z.string(), z.string()).default({}),
  fields: AgreementFieldsSchema.default({}),
});

export const SuggestionSchema = z.object({
  id: z.string().min(1),
  agreementId: z.string().min(1),
  authorSubjectId: z.string().min(1),
  originalText: z.string(),
  replacementText: z.string(),
  comment: z.string().max(2000).default(''),
  anchor: z.object({
    start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), revision: z.number().int().positive(),
    prefix: z.string().max(80), suffix: z.string().max(80),
  }).nullable().default(null),
  messages: z.array(ThreadMessageSchema).default([]),
  mentions: z.array(MentionSchema).default([]),
  reviewRound: z.number().int().nonnegative().default(0),
  inResponseToSuggestionIds: z.array(z.string().min(1)).default([]),
  counteredBySuggestionId: z.string().min(1).nullable().default(null),
  status: SuggestionStatusSchema,
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

export const DocumentCommentSchema = z.object({
  id: z.string().min(1), authorId: z.string().min(1), authorName: z.string().min(1).max(160),
  body: z.string().min(1).max(4000), status: z.enum(['open', 'resolved']), messages: z.array(ThreadMessageSchema).default([]),
  createdAt: z.string().datetime(), resolvedAt: z.string().datetime().nullable(),
  mentions: z.array(MentionSchema).default([]),
  reviewRound: z.number().int().nonnegative().default(0),
});
export type DocumentComment = z.infer<typeof DocumentCommentSchema>;

export const ReviewTurnSchema = z.object({
  round: z.number().int().positive(), assignedTo: ReviewAssigneeSchema, sentBy: z.string().min(1),
  message: z.string().max(2000).default(''), sentAt: z.string().datetime(), returnedAt: z.string().datetime().nullable(),
});

// `text` keeps the unfilled placeholders so party details can be applied again.
// `values` are the ones used for the current content, which locates its fields again.
export const AgreementDocumentSchema = WordDocumentSchema.extend({ text: z.string().min(1), values: z.record(z.string(), z.string()).default({}) });
export type AgreementDocument = z.infer<typeof AgreementDocumentSchema>;

/** Calendar dates (YYYY-MM-DD) a contract holder wants to keep track of. They never change a contract's status. */
export const KeyDatesSchema = z.object({ expiresOn: z.iso.date().nullable().default(null), renewsOn: z.iso.date().nullable().default(null) });
export type KeyDates = z.infer<typeof KeyDatesSchema>;

/** Who ended an agreement that will not be signed, and why. Both sides can see it. */
export const AgreementClosureSchema = z.object({
  side: z.enum(['sender', 'counterparty']), byName: z.string().min(1).max(160), reason: z.string().max(1000).nullable(), at: z.string().datetime(),
});
export type AgreementClosure = z.infer<typeof AgreementClosureSchema>;
export const CloseAgreementSchema = z.object({ reason: z.string().trim().max(1000).optional() });
export const ApprovalDecisionSchema = z.enum(['approved', 'changes_requested']);
export const ApprovalSchema = z.object({
  id: z.string().min(1),
  // The exact text that was put forward. Any later edit leaves the approval behind.
  contentSha256: z.string().length(64),
  revision: z.number().int().positive(),
  requestedBy: z.object({ accountId: z.string().min(1), name: z.string().min(1).max(160) }),
  requestedAt: z.string().datetime(),
  message: z.string().max(2000).default(''),
  approvers: z.array(z.object({
    accountId: z.string().min(1), name: z.string().min(1).max(160), email: z.string().email(),
    decision: ApprovalDecisionSchema.nullable().default(null), note: z.string().max(2000).default(''), decidedAt: z.string().datetime().nullable().default(null),
    // Whether this person was on the company's approver list when they decided.
    listed: z.boolean().default(false),
  })).min(1).max(20),
  withdrawnAt: z.string().datetime().nullable().default(null),
});
export type Approval = z.infer<typeof ApprovalSchema>;
export const RequestApprovalSchema = z.strictObject({ approverAccountIds: z.array(z.string().min(1)).min(1).max(20), message: z.string().trim().max(2000).default('') });
export const DecideApprovalSchema = z.strictObject({ decision: ApprovalDecisionSchema, note: z.string().trim().max(2000).default(''), contentSha256: z.string().length(64) })
  .refine((value) => value.decision === 'approved' || value.note.length > 0, { path: ['note'], message: 'Say what needs to change.' });
export type DecideApproval = z.input<typeof DecideApprovalSchema>;
export const ChangeOwnerSchema = z.strictObject({ accountId: z.string().min(1) });
export const ChangeContractAccessSchema = z.strictObject({ visibility: ContractVisibilitySchema, accountIds: z.array(z.string().min(1)).max(200) });
export const ChangeSignersSchema = z.strictObject({ accountIds: z.array(z.string().min(1)).min(1).max(10) })
  .refine((value) => new Set(value.accountIds).size === value.accountIds.length, { path: ['accountIds'], message: 'Choose each person once.' });
/** Someone in the company, as shown when choosing an owner, signer, approver or reader. */
export const ColleagueSchema = z.object({ accountId: z.string().min(1), name: z.string().min(1), email: z.string().email(), canWrite: z.boolean(), canSign: z.boolean(), isAdministrator: z.boolean() });
export type Colleague = z.infer<typeof ColleagueSchema>;

export const AgreementSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  externalId: z.string().max(255).nullable(),
  title: z.string().min(1).max(200),
  templateKey: z.string().min(1),
  templateVersion: z.number().int().positive(),
  status: AgreementStatusSchema,
  revision: z.number().int().positive(),
  content: z.string().min(1),
  contentSha256: z.string().length(64),
  document: AgreementDocumentSchema.nullable().default(null),
  // The sender's unsent edits. The counterparty never sees these.
  documentDraft: AgreementDocumentSchema.nullable().default(null),
  // Values for the template's custom fields, and the sender's unsent changes to them.
  fields: AgreementFieldsSchema.default({}),
  fieldsDraft: AgreementFieldsSchema.nullable().default(null),
  participants: z.array(ParticipantSchema),
  parties: z.array(AgreementPartySchema).default([]),
  suggestions: z.array(SuggestionSchema),
  documentComments: z.array(DocumentCommentSchema).default([]),
  reviewRound: z.number().int().nonnegative().default(0),
  reviewAssignedTo: ReviewAssigneeSchema.nullable().default(null),
  reviewHistory: z.array(ReviewTurnSchema).default([]),
  createdByParticipantId: z.string().nullable().default(null),
  integrationContext: z.object({
    integrationId: z.string(), integrationKey: z.string(), identityIssuer: z.string().default('urn:bytecrunch:legacy-subject'), externalSubject: z.string(), externalPrincipalId: z.string().nullable().default(null), personId: z.string(), returnUrl: z.string().url(),
  }).nullable().default(null),
  metadata: z.record(z.string(), z.string()),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  executedAt: z.string().datetime().nullable(),
  // The sender's own tracking dates. Always null for a counterparty.
  keyDates: KeyDatesSchema.nullable().default(null),
  signatureNotificationsSentAt: z.string().datetime().nullable().default(null),
  invalidatedSignatures: z.array(InvalidatedSignatureSchema).default([]),
  signingEnvelope: SigningEnvelopeSchema.nullable().default(null),
  // Set when the sender cancelled the agreement or the other side declined it.
  closure: AgreementClosureSchema.nullable().default(null),
  verificationCode: z.string().min(32).nullable().default(null),
  // Goes up with every save. A save based on an older number is refused, so nobody overwrites a change unseen.
  version: z.number().int().nonnegative().default(0),
  // The company's own handling of the contract. The counterparty never sees these three.
  // Without an owner, whoever created the contract is responsible for it.
  ownerAccountId: z.string().min(1).nullable().default(null),
  access: ContractAccessSchema.prefault({}),
  approvals: z.array(ApprovalSchema).default([]),
});
export type Agreement = z.infer<typeof AgreementSchema>;

export const senderPartyOf = (agreement: Agreement) => agreement.parties.find((party) => party.role === 'sender');
/** Who in the company is responsible for the contract, or null for one made by an integration. */
export function ownerAccountIdOf(agreement: Agreement): string | null {
  return agreement.ownerAccountId ?? agreement.participants.find((item) => item.id === agreement.createdByParticipantId)?.personId ?? null;
}
/** The people who sign for the company that owns the contract. */
export function companySignersOf(agreement: Agreement): Participant[] {
  const party = senderPartyOf(agreement);
  return party ? agreement.participants.filter((item) => item.partyId === party.id && item.role === 'signatory') : [];
}
export function currentApproval(agreement: Agreement): Approval | undefined {
  return agreement.approvals.filter((item) => !item.withdrawnAt).at(-1);
}
export type ApprovalState = 'none' | 'pending' | 'approved' | 'changes_requested' | 'outdated';
/** Everyone asked must approve, and only the text they were asked about counts. */
export function approvalStateOf(agreement: Agreement): ApprovalState {
  const approval = currentApproval(agreement);
  if (!approval) return 'none';
  if (approval.contentSha256 !== agreement.contentSha256 || agreement.documentDraft || agreement.fieldsDraft) return 'outdated';
  if (approval.approvers.some((item) => item.decision === 'changes_requested')) return 'changes_requested';
  return approval.approvers.every((item) => item.decision === 'approved') ? 'approved' : 'pending';
}
/** Why the company may not send or sign this text yet, or null when it may. */
export function approvalBlock(agreement: Agreement, rules: ContractRules): string | null {
  const approval = currentApproval(agreement); const state = approvalStateOf(agreement);
  const names = (people: Approval['approvers']) => people.map((item) => item.name).join(', ');
  if (state === 'pending') return `Waiting for approval from ${names(approval!.approvers.filter((item) => !item.decision))}.`;
  if (state === 'changes_requested') return `${names(approval!.approvers.filter((item) => item.decision === 'changes_requested'))} asked for changes. Make them and ask for approval again, or withdraw the request.`;
  if (state === 'outdated') return 'The contract changed after approval was requested. Ask for approval again, or withdraw the request.';
  // An integration has nobody to ask, and only the other side signs those.
  if (!rules.approvalRequired || (agreement.integrationContext && !senderPartyOf(agreement))) return null;
  if (state === 'none') return 'Your company requires approval before a contract is sent for signature or signed. Ask for approval first.';
  return approval!.approvers.some((item) => item.listed || rules.approverAccountIds.includes(item.accountId)) ? null
    : 'Your company requires approval from one of the people on its approver list. Ask one of them.';
}
/** Whether someone in the company may open a contract that belongs to it. */
export function canReadContract(contract: { ownerAccountId: string | null; access: ContractAccess } | Agreement, person: { accountId: string; permissions: readonly EntityPermission[] }): boolean {
  if (contract.access.visibility === 'company' || person.permissions.includes('entity.manage') || contract.access.accountIds.includes(person.accountId)) return true;
  if (!('participants' in contract)) return contract.ownerAccountId === person.accountId;
  if (ownerAccountIdOf(contract) === person.accountId || currentApproval(contract)?.approvers.some((item) => item.accountId === person.accountId)) return true;
  const counterparties = new Set(contract.parties.filter((party) => party.role === 'counterparty').map((party) => party.id));
  return contract.participants.some((item) => item.personId === person.accountId && !(item.partyId && counterparties.has(item.partyId)));
}
/** Only the owner and administrators choose who can open a contract and who owns it. */
export function canManageContract(contract: { ownerAccountId: string | null } | Agreement, person: { accountId: string; permissions: readonly EntityPermission[] }): boolean {
  return person.permissions.includes('entity.manage') || ('participants' in contract ? ownerAccountIdOf(contract) : contract.ownerAccountId) === person.accountId;
}

export const CreateTemplateSchema = TemplateSchema.pick({
  key: true,
  name: true,
  description: true,
}).extend({
  content: z.string().min(1).optional(),
  document: UploadWordDocumentSchema.optional(),
}).refine((value) => (value.content === undefined) !== (value.document === undefined), {
  message: 'Provide either document text or a Word document.',
});
export type CreateTemplate = z.input<typeof CreateTemplateSchema>;

export const CreateParticipantSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(160).optional(),
  role: ParticipantRoleSchema,
  required: z.boolean(),
  externalSubjectId: z.string().min(1).max(255).optional(),
  title: z.string().max(160).optional(),
  permissions: z.array(ParticipantPermissionSchema).optional(),
});

export const CreateLegalEntitySchema = z.object({
  externalId: z.string().max(255).optional(),
  legalName: z.string().min(1).max(240).optional(),
  businessAddress: z.string().min(1).max(500).optional(),
  registrationNumber: z.string().max(100).optional(),
  jurisdiction: z.string().max(100).optional(),
});

export const CreateAgreementPartySchema = z.object({
  role: PartyRoleSchema,
  entity: CreateLegalEntitySchema,
  minimumSignatures: z.number().int().nonnegative().default(1),
  participants: z.array(CreateParticipantSchema).min(1),
}).superRefine((party, context) => {
  const signerCount = party.participants.filter((participant) => participant.role === 'signatory').length;
  if (party.minimumSignatures > signerCount) context.addIssue({ code: 'custom', path: ['minimumSignatures'], message: 'Cannot require more signatures than there are signatories.' });
  const emails = party.participants.map((participant) => participant.email.toLowerCase());
  if (new Set(emails).size !== emails.length) context.addIssue({ code: 'custom', path: ['participants'], message: 'Each participant email must be unique within a party.' });
});

export const CreateAgreementSchema = z.object({
  title: z.string().min(1).max(200),
  templateKey: z.string().min(1),
  externalId: z.string().max(255).optional(),
  participants: z.array(CreateParticipantSchema).default([]),
  parties: z.array(CreateAgreementPartySchema).default([]),
  metadata: z.record(z.string(), z.string()).default({}),
  fields: AgreementFieldsSchema.default({}),
}).refine((value) => value.participants.length > 0 || value.parties.length > 0, {
  message: 'At least one participant or legal party is required.',
});
export type CreateAgreement = z.infer<typeof CreateAgreementSchema>;

export const MAX_CONTRACT_PDF_BYTES = 15 * 1024 * 1024;
export const UploadContractPdfSchema = z.object({
  fileName: z.string().min(1).max(255).regex(/\.pdf$/i, 'Upload the signed contract as a PDF.'),
  contentBase64: z.base64().min(1).max(Math.ceil(MAX_CONTRACT_PDF_BYTES / 3) * 4),
});
export type UploadContractPdf = z.infer<typeof UploadContractPdfSchema>;

const ExternalContractDetailsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  counterparty: z.string().trim().min(1).max(240),
  /** Where it was signed, such as DocuSign or on paper. */
  platform: z.string().trim().min(1).max(100),
  signedOn: z.iso.date(),
  link: z.url({ protocol: /^https?$/, error: 'Use a web address that starts with https:// or http://.' }).max(2000).nullable().default(null),
  reference: z.string().trim().max(255).nullable().default(null),
  notes: z.string().trim().max(2000).nullable().default(null),
  ...KeyDatesSchema.shape,
});

/** A contract signed outside this app. It is a record only: the app did not witness the signatures and never seals or verifies it. */
export const ExternalContractSchema = ExternalContractDetailsSchema.extend({
  id: z.string().min(1), tenantId: z.string().min(1),
  file: z.object({ fileName: z.string().min(1).max(255), sha256: z.string().length(64), sizeBytes: z.number().int().positive() }).nullable(),
  addedBy: z.string().min(1), createdAt: z.string().datetime(),
  updatedBy: z.string().min(1), updatedAt: z.string().datetime(),
  // Empty for records added before contracts had owners; only administrators can then restrict them.
  ownerAccountId: z.string().min(1).nullable().default(null),
  access: ContractAccessSchema.prefault({}),
});
export type ExternalContract = z.infer<typeof ExternalContractSchema>;

export const MAX_CONTRACTS_PER_REQUEST = 500;
export const ContractKindSchema = z.enum(['agreement', 'external']);
const ContractRefSchema = z.object({ kind: ContractKindSchema, id: z.string().min(1).max(200) });
export type ContractRef = z.infer<typeof ContractRefSchema>;
/** Agreements made here and contracts signed elsewhere, picked together. */
export const SelectedContractsSchema = z.object({
  contracts: z.array(ContractRefSchema).min(1).max(MAX_CONTRACTS_PER_REQUEST)
    .refine((items) => new Set(items.map((item) => `${item.kind}:${item.id}`)).size === items.length, { message: 'Name each contract once.' }),
});
export type SelectedContracts = z.infer<typeof SelectedContractsSchema>;
export const DeleteContractsSchema = SelectedContractsSchema.extend({ confirmation: z.literal('DELETE_PERMANENTLY') });
/** `reason` says why a contract has to stay, and is null when it can be, or was, deleted. */
export const ContractDeletionResultSchema = ContractRefSchema.extend({ title: z.string().nullable(), reason: z.string().nullable() });
export type ContractDeletionResult = z.infer<typeof ContractDeletionResultSchema>;
/** What is kept after a contract is deleted: enough to show what it was and who removed it, and none of its content. */
export const ContractDeletionSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), kind: ContractKindSchema, contractId: z.string().min(1),
  title: z.string(), counterparty: z.string().nullable(),
  /** The agreement's last status. Null for a contract signed elsewhere. */
  status: AgreementStatusSchema.nullable(),
  signedOn: z.iso.date().nullable(),
  /** Digest of the signed PDF, so a copy held by someone else can still be recognised. */
  fileSha256: z.string().length(64).nullable(),
  deletedBy: z.string().min(1), deletedAt: z.string().datetime(),
});
export type ContractDeletion = z.infer<typeof ContractDeletionSchema>;

const positionText = z.string().trim().max(2000).nullable().default(null);
/** What the company wants on one contract topic. Internal: the other party must never see any of it. */
export const CompanyPositionSchema = z.object({
  topic: z.string().trim().min(1).max(100),
  /** What the company asks for. */
  standard: z.string().trim().min(1).max(2000),
  /** What it can accept instead. */
  fallback: positionText,
  /** What it does not agree to. */
  never: positionText,
});
export type CompanyPosition = z.infer<typeof CompanyPositionSchema>;
const CompanyPositionListSchema = z.array(CompanyPositionSchema).max(60).refine(
  (items) => new Set(items.map((item) => item.topic.toLowerCase())).size === items.length, { message: 'Use each topic once.' });
export const CompanyPositionsSchema = z.object({ positions: CompanyPositionListSchema, updatedBy: z.string().nullable(), updatedAt: z.string().datetime().nullable() });
export type CompanyPositions = z.infer<typeof CompanyPositionsSchema>;
/** Replaces the whole list. `updatedAt` is the value last read, so that nobody overwrites a colleague's change unseen. */
export const UpdateCompanyPositionsSchema = z.object({ positions: CompanyPositionListSchema, updatedAt: z.string().datetime().nullable() });
export type UpdateCompanyPositions = z.infer<typeof UpdateCompanyPositionsSchema>;

const endsAfterSigning = (value: { signedOn: string; expiresOn: string | null }) => !value.expiresOn || value.expiresOn >= value.signedOn;
const endsAfterSigningIssue = { path: ['expiresOn'], message: 'The expiry date cannot be before the signing date.' };
export const CreateExternalContractSchema = ExternalContractDetailsSchema.extend({ file: UploadContractPdfSchema.optional() })
  .refine((value) => value.link || value.file, { message: 'Add the signed PDF, a link to it, or both.' })
  .refine(endsAfterSigning, endsAfterSigningIssue);
export type CreateExternalContract = z.input<typeof CreateExternalContractSchema>;
/** Replaces every detail. Leave `file` out to keep the stored PDF, or send null to remove it. `basedOnUpdatedAt` is the value last read, so that nobody overwrites a colleague's change unseen. */
export const UpdateExternalContractSchema = ExternalContractDetailsSchema.extend({ file: UploadContractPdfSchema.nullable().optional(), basedOnUpdatedAt: z.string().datetime().optional() })
  .refine(endsAfterSigning, endsAfterSigningIssue);
export type UpdateExternalContract = z.input<typeof UpdateExternalContractSchema>;

export const CreateSuggestionSchema = z.object({
  authorSubjectId: z.string().min(1),
  originalText: z.string(),
  replacementText: z.string(),
  comment: z.string().max(2000).default(''),
  anchor: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).optional(),
});
export type CreateSuggestion = z.infer<typeof CreateSuggestionSchema>;

export const ResolveSuggestionSchema = z.object({
  resolution: z.enum(['accepted', 'rejected']),
});

export const UpdateSuggestionSchema = z.object({
  replacementText: z.string(),
  comment: z.string().max(2000).default(''),
});

export const UpdateDocumentCommentSchema = z.object({ body: z.string().min(1).max(4000) });

export const AddThreadMessageSchema = z.object({ body: z.string().min(1).max(4000) });
export const CreateDocumentCommentSchema = AddThreadMessageSchema;
export const SendReviewSchema = z.object({ message: z.string().max(2000).default('') });
// `base` is the text the person started from, so edits a colleague saved in the meantime are kept.
export const UpdateReviewDraftSchema = z.object({ content: z.string().min(1).max(500_000), base: z.string().max(500_000).optional() });
export const ReopenReviewSchema = z.object({ invalidateSignatures: z.literal(true), confirmation: z.literal('VOID_SIGNATURES_AND_REOPEN') });

export const NotificationTypeSchema = z.enum(['review.assigned', 'review.returned', 'redline.created', 'redline.replied', 'redline.resolved', 'comment.created', 'participant.mentioned', 'signature.requested', 'signature.reminder', 'signature.completed', 'signature.invalidated', 'agreement.executed', 'agreement.voided', 'agreement.declined', 'agreement.assigned', 'approval.requested', 'approval.decided', 'contract.expiring', 'contract.renewing']);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;
export const NotificationSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), recipientPersonId: z.string().min(1), recipientEmail: z.string().email(),
  type: NotificationTypeSchema, title: z.string().min(1).max(240), body: z.string().max(2000),
  // One of the two is set: an agreement made here, or a contract signed elsewhere.
  agreementId: z.string().min(1).nullable(), externalContractId: z.string().min(1).nullable().default(null),
  threadId: z.string().nullable(), actorName: z.string().min(1).max(160), readAt: z.string().datetime().nullable(), createdAt: z.string().datetime(),
});
export type Notification = z.infer<typeof NotificationSchema>;
export const NotificationOutboxSchema = z.object({
  // Whose brand the email carries. Older queued items have none.
  tenantId: z.string().min(1).nullable().default(null),
  id: z.string().min(1), notificationId: z.string().min(1), recipientEmail: z.string().email(), subject: z.string().min(1), body: z.string().min(1),
  actionUrl: z.string().url(), status: z.enum(['pending', 'sending', 'delivered', 'failed', 'dead_letter']), attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string().datetime(), lastError: z.string().nullable(), createdAt: z.string().datetime(), deliveredAt: z.string().datetime().nullable(),
});
export type NotificationOutbox = z.infer<typeof NotificationOutboxSchema>;

/** What the sender of an invitation is told about its email. */
export const EmailStatusSchema = z.enum(['sending', 'retrying', 'sent', 'refused', 'failed']);
export type EmailStatus = z.infer<typeof EmailStatusSchema>;
export const EmailOutboxSchema = z.object({
  id: z.string().min(1), kind: z.enum(['invitation', 'access', 'login_code', 'member_invitation', 'security']),
  // The invitation or challenge the email is for. It is not sent once that is no longer open.
  subjectId: z.string().min(1).nullable(),
  // Links and codes are credentials, so they are encrypted here and removed once the email is sent or given up.
  payloadCiphertext: z.string().min(1).nullable(),
  status: z.enum(['pending', 'sending', 'delivered', 'failed', 'dead_letter', 'cancelled']), refused: z.boolean().default(false),
  attempts: z.number().int().nonnegative(), nextAttemptAt: z.string().datetime(), expiresAt: z.string().datetime(),
  lastError: z.string().nullable(), createdAt: z.string().datetime(), deliveredAt: z.string().datetime().nullable(),
});
export type EmailOutbox = z.infer<typeof EmailOutboxSchema>;

export const WebhookDeliverySchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), endpointId: z.string().min(1),
  eventId: z.string().min(1), eventType: z.string().min(1), url: z.string().url(), payload: z.string().min(1),
  status: z.enum(['pending', 'sending', 'delivered', 'failed', 'dead_letter']), attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.string().datetime(), responseStatus: z.number().int().nullable(), lastError: z.string().nullable(),
  createdAt: z.string().datetime(), deliveredAt: z.string().datetime().nullable(),
});
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>;

export const AgreementAuditEventSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), agreementId: z.string().min(1), type: z.string().min(1),
  revision: z.number().int().positive(), status: AgreementStatusSchema, contentSha256: z.string().length(64),
  eventSha256: z.string().length(64), createdAt: z.string().datetime(),
  // Recorded for the company's own steps, such as approvals and handovers.
  actorName: z.string().min(1).max(160).nullable().default(null), detail: z.string().max(4000).nullable().default(null),
});
export type AgreementAuditEvent = z.infer<typeof AgreementAuditEventSchema>;

export const AgreementArtifactSchema = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), agreementId: z.string().min(1),
  kind: z.enum(['signing_snapshot', 'signing_pdf', 'executed_pdf', 'completion_certificate', 'completion_manifest', 'validation_report']), revision: z.number().int().positive(),
  contentSha256: z.string().length(64), artifactSha256: z.string().length(64), mediaType: z.string().min(1).max(120),
  fileName: z.string().min(1).max(255), storageDriver: z.enum(['database', 'filesystem']).default('database'),
  storageKey: z.string().min(1).nullable().default(null), contentBase64: z.string().min(1).nullable().default(null),
  retentionUntil: z.string().datetime().nullable().default(null), legalHold: z.boolean().default(false), createdAt: z.string().datetime(),
});
export type AgreementArtifact = z.infer<typeof AgreementArtifactSchema>;

/** The text the signer was shown. Signing is refused if it is no longer the current one. */
const SignedTextSchema = z.string().length(64).optional();
export const SignAgreementSchema = z.object({
  participantId: z.string().min(1),
  intentConfirmed: z.literal(true),
  signature: SignatureInputSchema.optional(),
  passkey: PasskeyProofSchema.optional(),
  contentSha256: SignedTextSchema,
});
export const ExternalSignAgreementSchema = z.object({ intentConfirmed: z.literal(true), signature: SignatureInputSchema.optional(), passkey: PasskeyProofSchema.optional(), contentSha256: SignedTextSchema });

export const OnboardParticipantSchema = z.object({
  name: z.string().min(1).max(160),
  title: z.string().min(1).max(160),
  capacity: SigningCapacitySchema,
  authorityConfirmed: z.boolean(),
  entity: z.object({
    legalName: z.string().min(1).max(240),
    businessAddress: z.string().min(1).max(500).optional(),
    registrationNumber: z.string().max(100).optional(),
    jurisdiction: z.string().max(100).optional(),
  }),
});

export const NominateSignatorySchema = z.object({
  name: z.string().min(1).max(160),
  email: z.string().email(),
  title: z.string().max(160).optional(),
});

export const InvitationStatusSchema = z.enum(['pending', 'accepted', 'revoked', 'expired']);
export const InvitationSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  agreementId: z.string().min(1),
  participantId: z.string().min(1),
  email: z.string().email(),
  tokenHash: z.string().length(64),
  status: InvitationStatusSchema,
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  acceptedAt: z.string().datetime().nullable(),
  acceptedByAccountId: z.string().min(1).nullable().default(null),
  recoverySentAt: z.string().datetime().nullable().default(null),
});
export type Invitation = z.infer<typeof InvitationSchema>;

const AgreementRequirementSchema = z.object({
  templateKey: z.string().min(1),
  minimumVersion: z.number().int().positive().default(1),
});

export const AgreementConditionSchema = AgreementRequirementSchema.extend({
  kind: z.enum(['subject_signed', 'agreement_executed']),
});
export type AgreementCondition = z.infer<typeof AgreementConditionSchema>;

export const EvaluateConditionsSchema = z.object({
  integrationKey: z.string().min(1).max(100),
  subject: z.string().min(1).max(255),
  conditions: z.array(AgreementConditionSchema).min(1).max(50),
  operator: z.enum(['all', 'any']).default('all'),
});
export type EvaluateConditions = z.infer<typeof EvaluateConditionsSchema>;

export const CreateWebhookSchema = z.object({
  url: z.string().url(),
  events: z.array(z.enum([
    'agreement.created',
    'agreement.sent_for_review',
    'agreement.suggestion.created',
    'agreement.suggestion.resolved',
    'agreement.ready_for_signature',
    'agreement.partially_signed',
    'agreement.executed',
    'agreement.signature_invalidated',
    'agreement.declined',
    'agreement.voided',
  ])).min(1),
});
export type CreateWebhook = z.infer<typeof CreateWebhookSchema>;
export const UpdateWebhookSchema = z.strictObject({ ...CreateWebhookSchema.shape, enabled: z.boolean() });
export type UpdateWebhook = z.infer<typeof UpdateWebhookSchema>;
export const WebhookEndpointSchema = z.object({
  id: z.string().min(1), url: z.string().url(), events: z.array(z.string()), enabled: z.boolean(), createdAt: z.string().datetime(),
  /** False for endpoints made before each had its own secret; those are signed with the server's shared one. */
  hasOwnSecret: z.boolean(),
});
export type PublicWebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;
/** Returned when the signing secret is made or replaced, and never again. */
export const WebhookEndpointWithSecretSchema = WebhookEndpointSchema.extend({ signingSecret: z.string().min(1) });

export function canTransition(from: AgreementStatus, to: AgreementStatus): boolean {
  const transitions: Record<AgreementStatus, AgreementStatus[]> = {
    draft: ['in_review', 'ready_for_signature', 'voided'],
    in_review: ['ready_for_signature', 'declined', 'voided'],
    ready_for_signature: ['out_for_signature', 'in_review', 'declined', 'voided'],
    out_for_signature: ['partially_signed', 'in_review', 'executed', 'declined', 'voided', 'expired'],
    partially_signed: ['executed', 'in_review', 'declined', 'voided', 'expired'],
    executed: [],
    declined: [],
    voided: [],
    expired: [],
  };
  return transitions[from].includes(to);
}

export function assertReadyForSignature(agreement: Agreement, completingReviewSide: 'sender' | 'counterparty' = 'sender'): void {
  if (agreement.documentDraft || agreement.fieldsDraft) throw new Error('Send your document changes to the counterparty before signing can begin.');
  if (agreement.suggestions.some((suggestion) => suggestion.status === 'open')) {
    throw new Error('All suggestions must be resolved before signing can begin.');
  }
  if (agreement.documentComments.some((comment) => comment.status === 'open')) throw new Error('All document-level feedback must be resolved before signing can begin.');
  const unresolvedAddress = ['{{sender.business_address}}', '{{counterparty.business_address}}'].find((placeholder) => agreement.content.includes(placeholder));
  if (unresolvedAddress) throw new Error(`A required business address is still missing (${unresolvedAddress}). Complete the associated entity details before signing.`);
  if (agreement.createdByParticipantId && agreement.status === 'in_review' && agreement.reviewAssignedTo !== completingReviewSide) throw new Error('The active reviewer must complete their review before signing can begin.');
  if (!agreement.participants.some((participant) => participant.role === 'signatory')) {
    throw new Error('At least one signatory is required.');
  }
  const unconfirmed = agreement.parties.find((party) => party.minimumSignatures > 0 && (!party.entity.legalName || party.entity.verificationStatus !== 'confirmed'));
  if (unconfirmed) throw new Error('Every signing entity must confirm its legal details before signing can begin.');
}

export function isExecutionComplete(agreement: Agreement): boolean {
  const partyRequirementsMet = agreement.parties.every((party) => {
    const signedForParty = agreement.participants.filter((participant) =>
      participant.partyId === party.id && participant.role === 'signatory' && participant.status === 'signed'
    ).length;
    return signedForParty >= party.minimumSignatures;
  });
  const unassignedRequirementsMet = agreement.participants
    .filter((participant) => participant.partyId === null && participant.role === 'signatory' && participant.required)
    .every((participant) => participant.status === 'signed');
  return partyRequirementsMet && unassignedRequirementsMet;
}

export function isPartySignatureComplete(agreement: Agreement, partyId: string): boolean {
  const party = agreement.parties.find((item) => item.id === partyId);
  if (!party) return false;
  return agreement.participants.filter((participant) => participant.partyId === partyId && participant.role === 'signatory' && participant.status === 'signed').length >= party.minimumSignatures;
}
