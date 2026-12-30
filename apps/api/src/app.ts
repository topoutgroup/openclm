import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { except } from 'hono/combine';
import { secureHeaders } from 'hono/secure-headers';
import { z, ZodError } from 'zod';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture, RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  AgreementSchema,
  AddThreadMessageSchema,
  CreateDocumentCommentSchema,
  CreateAgreementSchema,
  CreateSuggestionSchema,
  CreateTemplateSchema,
  AgreementAccessSchema,
  AccessChallengeSchema,
  RecipientLoginChallengeSchema,
  RecipientInboxItemSchema,
  PasskeyCredentialSchema,
  PasskeyChallengeSchema,
  ExternalSignAgreementSchema,
  InvitationSchema,
  KeyDatesSchema,
  NominateSignatorySchema,
  OnboardParticipantSchema,
  ResolveSuggestionSchema,
  ReopenReviewSchema,
  UpdateAgreementFieldsSchema,
  UpdateDocumentCommentSchema,
  UpdateSuggestionSchema,
  UpdateReviewDraftSchema,
  SaveAgreementDocumentSchema,
  UploadWordDocumentSchema,
  SignAgreementSchema,
  SendReviewSchema,
  requiredEntityFieldsForTemplate,
  approvalStateOf,
  assertReadyForSignature,
  CloseAgreementSchema,
  canReadContract,
  companySignersOf,
  currentApproval,
  ownerAccountIdOf,
  isExecutionComplete,
  isPartySignatureComplete,
  permissionsForEntityRoles,
  type Agreement,
  type AgreementFields,
  type AgreementStatus,
  type Suggestion,
  type RecipientInboxItem,
  senderPartyOf,
} from '@bytecrunch/contracts-domain';
import { authMiddleware, currentUser, registerAuthRoutes } from './auth.js';
import { identityIssuerKey, sessionCanReachEntity } from './session-scope.js';
import { config } from './config.js';
import { assertEmailReady } from './email.js';
import { sendQueued, withEmailStatus } from './email-queue.js';
import { sendParticipantInvitation } from './participant-invitations.js';
import { createInvitationToken, currentExternalSession, externalSessionMiddleware, hashInvitationToken, setExternalSession } from './external-auth.js';
import { ContractChangedError, hashAgreementContent, hashContent, knownFields, type Repository } from './repository.js';
import { agreementAccess, currentAgreement, personOf } from './contract-access.js';
import { assertApprovedToSign, assertCanOpenSigning, assertCounterpartyCanOpenSigning, contractRules, ownSigner, ownerRecipients } from './contract-signing.js';
import { registerContractManagementRoutes } from './routes/contract-management.js';
import { emitAgreementEvent } from './webhooks.js';
import { notifyParticipants } from './notifications.js';
import { registerPlatformRoutes } from './routes/platform.js';
import { registerEntityRoutes } from './routes/entities.js';
import { registerExternalContractRoutes } from './routes/external-contracts.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerPositionRoutes } from './routes/positions.js';
import { registerPluginRoutes } from './routes/plugins.js';
import { registerInstallationRoutes, registerPublicInstallationRoute } from './routes/installation.js';
import { clearRecipientSession, createRecipientLoginCode, currentRecipientSession, recipientSessionMiddleware, setRecipientSession, verifyRecipientLoginCode } from './recipient-auth.js';
import { ensureCompletionManifest, ensureSigningSnapshot, publicArtifact, readArtifactContent } from './artifacts.js';
import { artifactStorage } from './artifact-storage.js';
import { fileResponse } from './file-response.js';
import { DOCX_MEDIA_TYPE, agreementPdf, copyTemplate, createTemplate, fillDocument, fillText, documentVariables, readWordDocument, renderDocumentPdf, storeWordDocument } from './documents.js';
import { acceptWordSuggestion, assertWordSuggestion, rangesOverlap, redlinedDocument, suggestFromDocument, wordPassage } from './word-redlines.js';
import { assertDocumentConverter } from './document-converter.js';
import { LOGO_PATH, accountRequestState, registerSignInServerRoutes, signInServerCreatesAccounts } from './routes/sign-in-server.js';
import { rateLimit } from './rate-limit.js';
import { metricsMiddleware, renderMetrics } from './metrics.js';
import { signingProvider } from './signing.js';
import { assertAgreementOpen, isAgreementClosed, closeAgreement, reopenForReview, transition } from './agreement-lifecycle.js';
import { assertAgreementPrintable } from './pdf.js';
import { assertPrintable } from './pdf-text.js';
import { confirmSigner, createSigningPrompt, webauthnOrigin, webauthnRPID } from './strong-signing.js';
import { registerStrongSigningRoutes } from './routes/strong-signing.js';
import { enterpriseOidcConnection } from './integration-plugins.js';
import { registerIntegrationOAuthRoutes } from './integration-oauth.js';
import { registerIntegrationApiRoutes } from './routes/integration-api.js';

function isoNow(): string { return new Date().toISOString(); }

function assignReview(agreement: Agreement, assignedTo: 'sender' | 'counterparty', sentBy: string, message = ''): void {
  if (agreement.status === 'draft') transition(agreement, 'in_review');
  if (agreement.status !== 'in_review') throw new Error('This agreement is not in review.');
  const current = agreement.reviewHistory.at(-1); if (current && !current.returnedAt) current.returnedAt = isoNow();
  if ((agreement.documentDraft || agreement.fieldsDraft) && assignedTo === 'counterparty') {
    agreement.document = agreement.documentDraft ?? agreement.document; agreement.fields = agreement.fieldsDraft ?? agreement.fields; agreement.documentDraft = agreement.fieldsDraft = null; materializePartyVariables(agreement);
    for (const { anchor } of agreement.suggestions) if (anchor?.revision === agreement.revision) anchor.revision += 1;
    agreement.revision += 1;
  }
  agreement.reviewRound += 1; agreement.reviewAssignedTo = assignedTo;
  agreement.reviewHistory.push({ round: agreement.reviewRound, assignedTo, sentBy, message, sentAt: isoNow(), returnedAt: null }); agreement.updatedAt = isoNow();
}

function restoreCounteredParents(agreement: Agreement, suggestion: Suggestion): void {
  for (const parentId of suggestion.inResponseToSuggestionIds) {
    const parent = agreement.suggestions.find((candidate) => candidate.id === parentId);
    if (parent?.status === 'countered' && parent.counteredBySuggestionId === suggestion.id) { parent.status = 'open'; parent.resolvedAt = null; parent.counteredBySuggestionId = null; }
  }
}

type TrackedChange = { originalText: string; replacementText: string; anchor: { start: number; end: number } };
/** The text with every open redline applied: those of the other side, and unsent ones a colleague made in this turn. */
function projectedReview(agreement: Agreement) {
  const candidates = agreement.suggestions.filter((item) => item.status === 'open' && item.anchor?.revision === agreement.revision).sort((a, b) => a.anchor!.start - b.anchor!.start);
  const ranges: Array<{ suggestion: Suggestion; start: number; end: number }> = []; let cursor = 0; let content = '';
  for (const suggestion of candidates) {
    const anchor = suggestion.anchor!;
    if (anchor.start < cursor || agreement.content.slice(anchor.start, anchor.end) !== suggestion.originalText) continue;
    content += agreement.content.slice(cursor, anchor.start); const start = content.length; content += suggestion.replacementText;
    ranges.push({ suggestion, start, end: content.length }); cursor = anchor.end;
  }
  return { content: content + agreement.content.slice(cursor), ranges };
}

function anchoredSuggestion(agreement: Agreement, input: { originalText: string; replacementText: string; comment: string; anchor?: { start: number; end: number } | undefined }, authorSubjectId: string, ignoredOpenSuggestionIds = new Set<string>()): Suggestion {
  let start = input.anchor?.start ?? agreement.content.indexOf(input.originalText); let end = input.anchor?.end ?? start + input.originalText.length;
  if (start < 0 || end < start || agreement.content.slice(start, end) !== input.originalText) throw new Error('The selected text no longer matches this revision. Select it again.');
  if (agreement.document) ({ start, end, ...input } = { ...input, ...wordPassage(agreement, { start, end }, input.replacementText) });
  if (agreement.suggestions.some((item) => item.status === 'open' && !ignoredOpenSuggestionIds.has(item.id) && item.anchor?.revision === agreement.revision && rangesOverlap({ start, end }, item.anchor))) throw new Error('This selection overlaps another open redline. Resolve it first.');
  return { id: `sug_${randomUUID()}`, agreementId: agreement.id, authorSubjectId, originalText: input.originalText, replacementText: input.replacementText, comment: input.comment, anchor: { start, end, revision: agreement.revision, prefix: agreement.content.slice(Math.max(0, start - 40), start), suffix: agreement.content.slice(end, end + 40) }, messages: [], mentions: [], reviewRound: agreement.reviewRound, inResponseToSuggestionIds: [], counteredBySuggestionId: null, status: 'open' as const, createdAt: isoNow(), resolvedAt: null };
}

/** Applies the edits made since `base` to the current text. Refuses when someone else changed the same passage. */
function mergeDraft(agreement: Agreement, content: string, base: string | undefined): string {
  const current = projectedReview(agreement).content;
  if (base === undefined || base.trimEnd() === current.trimEnd() || content.trimEnd() === current.trimEnd()) return content;
  const ours = trackedChanges(base, content); const theirs = trackedChanges(base, current);
  if (ours.some((mine) => theirs.some((other) => rangesOverlap(mine.anchor, other.anchor)))) throw new ContractChangedError('Someone else changed the same passage while you were editing. Your last edit there was not saved.');
  return [...ours, ...theirs].sort((a, b) => b.anchor.start - a.anchor.start).reduce((text, change) => text.slice(0, change.anchor.start) + change.replacementText + text.slice(change.anchor.end), base);
}

function replaceTurnDraft(agreement: Agreement, input: { content: string; base?: string | undefined }, authorId: string, side: 'sender' | 'counterparty'): void {
  if (agreement.document) throw new Error('This agreement uses a Word document. Suggest changes in the document instead.');
  assertActiveReviewSide(agreement, side); const content = mergeDraft(agreement, input.content, input.base);
  const previous = agreement.suggestions.filter((item) => item.status === 'open' && item.reviewRound === agreement.reviewRound && item.authorSubjectId === authorId && item.anchor?.revision === agreement.revision);
  for (const item of previous) restoreCounteredParents(agreement, item);
  agreement.suggestions = agreement.suggestions.filter((item) => !previous.includes(item));
  const projection = projectedReview(agreement);
  if (content === projection.content) { agreement.updatedAt = isoNow(); return; }
  const changes = trackedChanges(projection.content, content); const used = new Set<string>();
  const retainIdentity = (suggestion: Suggestion, preferred?: Suggestion) => {
    const nearest = previous.filter((item) => !used.has(item.id)).map((item) => ({ item, distance: Math.max(0, suggestion.anchor!.start - item.anchor!.end, item.anchor!.start - suggestion.anchor!.end) })).sort((a, b) => a.distance - b.distance)[0];
    const match = preferred ?? (nearest && nearest.distance <= 24 ? nearest.item : undefined);
    if (match) { used.add(match.id); suggestion.id = match.id; suggestion.messages = match.messages; suggestion.mentions = match.mentions; suggestion.createdAt = match.createdAt; }
  };
  // An edit and the redlines it touches become one redline over their whole span, so no text is left out or repeated.
  const length = (change: TrackedChange) => change.replacementText.length - change.originalText.length;
  const growth = (range: (typeof projection.ranges)[number]) => range.suggestion.replacementText.length - range.suggestion.originalText.length;
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const groups: Array<{ start: number; end: number; changes: TrackedChange[]; ranges: typeof projection.ranges }> = [];
  for (const item of [...projection.ranges.map((range) => ({ range, change: undefined, start: range.start, end: range.end })), ...changes.map((change) => ({ range: undefined, change, ...change.anchor }))]) {
    const joined = groups.filter((group) => (item.change ? group.ranges : group.changes.map((change) => change.anchor)).some((other) => rangesOverlap(item, other)));
    for (const group of joined) groups.splice(groups.indexOf(group), 1);
    groups.push({ start: Math.min(item.start, ...joined.map((group) => group.start)), end: Math.max(item.end, ...joined.map((group) => group.end)), changes: [...joined.flatMap((group) => group.changes), ...(item.change ? [item.change] : [])], ranges: [...joined.flatMap((group) => group.ranges), ...(item.range ? [item.range] : [])] });
  }
  for (const group of groups.filter((item) => item.changes.length > 0).sort((x, y) => x.start - y.start)) {
    const earlier = sum(changes.filter((change) => !group.changes.includes(change) && change.anchor.end <= group.start).map(length));
    const replacementText = content.slice(group.start + earlier, group.end + earlier + sum(group.changes.map(length)));
    const before = sum(projection.ranges.filter((range) => !group.ranges.includes(range) && range.end <= group.start).map(growth));
    const anchor = { start: group.start - before, end: group.end - before - sum(group.ranges.map(growth)) }; const originalText = agreement.content.slice(anchor.start, anchor.end);
    // Typing the original text back does not decide a redline. That is done with its own buttons.
    if (replacementText === originalText) continue;
    const parents = group.ranges.map((range) => range.suggestion); const incoming = parents.filter((parent) => parent.reviewRound < agreement.reviewRound); const unsent = parents.filter((parent) => !incoming.includes(parent));
    const suggestion = anchoredSuggestion(agreement, { originalText, replacementText, comment: '', anchor }, authorId, new Set(parents.map((parent) => parent.id)));
    retainIdentity(suggestion, previous.find((item) => incoming.some((parent) => item.inResponseToSuggestionIds.includes(parent.id))));
    suggestion.inResponseToSuggestionIds = [...new Set([...incoming.map((parent) => parent.id), ...unsent.flatMap((parent) => parent.inResponseToSuggestionIds)])];
    // A colleague's unsent redline is edited further: the new one takes its place and keeps its discussion.
    if (unsent.length) { suggestion.messages = [...unsent.flatMap((parent) => parent.messages), ...suggestion.messages]; suggestion.comment = unsent.map((parent) => parent.comment).filter(Boolean).join('\n') || suggestion.comment; }
    for (const answered of agreement.suggestions) if (unsent.some((parent) => parent.id === answered.counteredBySuggestionId)) answered.counteredBySuggestionId = suggestion.id;
    for (const parent of incoming) { parent.status = 'countered'; parent.resolvedAt = isoNow(); parent.counteredBySuggestionId = suggestion.id; }
    agreement.suggestions = [...agreement.suggestions.filter((item) => !unsent.includes(item)), suggestion];
  }
  agreement.updatedAt = isoNow();
}

function trackedChanges(before: string, after: string): TrackedChange[] {
  const beforeTokens = before.match(/\s+|[^\s]+/g) ?? []; const afterTokens = after.match(/\s+|[^\s]+/g) ?? [];
  if (beforeTokens.length * afterTokens.length > 2_000_000) return [singleTrackedChange(before, after)];
  const table = Array.from({ length: beforeTokens.length + 1 }, () => new Uint32Array(afterTokens.length + 1));
  for (let i = beforeTokens.length - 1; i >= 0; i--) for (let j = afterTokens.length - 1; j >= 0; j--) table[i]![j] = beforeTokens[i] === afterTokens[j] ? 1 + table[i + 1]![j + 1]! : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const changes: TrackedChange[] = []; let i = 0; let j = 0; let offset = 0; let active: (typeof changes)[number] | undefined;
  const flush = () => { if (active) { while (active.originalText && active.replacementText && /\s/.test(active.originalText.at(-1)!) && active.originalText.at(-1) === active.replacementText.at(-1)) { active.originalText = active.originalText.slice(0, -1); active.replacementText = active.replacementText.slice(0, -1); active.anchor.end--; } if (active.originalText || active.replacementText) changes.push(active); } active = undefined; };
  while (i < beforeTokens.length || j < afterTokens.length) {
    if (i < beforeTokens.length && j < afterTokens.length && beforeTokens[i] === afterTokens[j]) { const token = beforeTokens[i]!; if (active && /^\s+$/.test(token)) { active.originalText += token; active.replacementText += token; offset += token.length; active.anchor.end = offset; } else { flush(); offset += token.length; } i++; j++; }
    else if (j < afterTokens.length && (i === beforeTokens.length || table[i]![j + 1]! >= table[i + 1]![j]!)) { active ??= { originalText: '', replacementText: '', anchor: { start: offset, end: offset } }; active.replacementText += afterTokens[j]!; j++; }
    else { active ??= { originalText: '', replacementText: '', anchor: { start: offset, end: offset } }; active.originalText += beforeTokens[i]!; offset += beforeTokens[i]!.length; active.anchor.end = offset; i++; }
  }
  flush(); return clusterTrackedChanges(before, changes);
}

function clusterTrackedChanges(before: string, changes: Array<{ originalText: string; replacementText: string; anchor: { start: number; end: number } }>) {
  const clustered: typeof changes = [];
  for (const change of changes) {
    const previous = clustered.at(-1); const gap = previous ? before.slice(previous.anchor.end, change.anchor.start) : '';
    // Keep a continuing edit to the same phrase/sentence as one review decision. Paragraph boundaries remain separate.
    if (previous && gap.length <= 24 && !gap.includes('\n\n')) {
      previous.originalText += gap + change.originalText; previous.replacementText += gap + change.replacementText; previous.anchor.end = change.anchor.end;
    } else clustered.push(change);
  }
  return clustered;
}

function singleTrackedChange(before: string, after: string) {
  let start = 0; while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length; let newEnd = after.length; while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  return { originalText: before.slice(start, oldEnd), replacementText: after.slice(start, newEnd), anchor: { start, end: oldEnd } };
}

// Everyone who has been brought into the agreement. Someone who was never invited has not heard of it.
function involvedRecipients(agreement: Agreement) { return agreement.participants.filter((participant) => participant.status !== 'not_invited').map((participant) => participant.id); }
function voidedSignatures(count: number): string { return count === 0 ? '' : count === 1 ? ' The signature already given no longer counts.' : ` The ${count} signatures already given no longer count.`; }
/** Keeps what a colleague changed since `base`, and refuses only when both changed the same field to different values. */
function mergeFields(base: AgreementFields, mine: AgreementFields, stored: AgreementFields): AgreementFields {
  const value = (fields: AgreementFields, key: string) => fields[key]?.trim() ? fields[key]! : ''; const merged: AgreementFields = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(stored)])) {
    const [before, ours, theirs] = [value(base, key), value(mine, key), value(stored, key)];
    if (ours !== before && theirs !== before && ours !== theirs) throw new ContractChangedError(`Someone else changed “${key.replaceAll('_', ' ')}” while you were editing. Reload the contract to see their value, then make your change again.`);
    merged[key] = ours !== before ? ours : theirs;
  }
  return merged;
}
function assertSignedText(agreement: Agreement, contentSha256: string | undefined): void { if (contentSha256 && contentSha256 !== agreement.contentSha256) throw new ContractChangedError('The contract changed after you opened it. Nothing was signed. Reload it and read it again before you sign.'); }
function counterpartyRecipients(agreement: Agreement, signatoriesOnly = false) { const partyIds = new Set(agreement.parties.filter((party) => party.role === 'counterparty').map((party) => party.id)); return agreement.participants.filter((participant) => participant.partyId && partyIds.has(participant.partyId) && (!signatoriesOnly || participant.role === 'signatory')).map((participant) => participant.id); }
function unsignedSignatoryRecipients(agreement: Agreement, exceptParticipantId?: string) { return agreement.participants.filter((participant) => participant.role === 'signatory' && participant.required && participant.status !== 'signed' && participant.id !== exceptParticipantId).map((participant) => participant.id); }
function materializePartyVariables(agreement: Agreement): boolean {
  let changed = false;
  if (agreement.createdByParticipantId && !agreement.parties.some((party) => party.role === 'sender')) {
    const senderPartyId = `party_sender_${agreement.id}`;
    agreement.parties.unshift({ id: senderPartyId, role: 'sender', status: 'ready', minimumSignatures: 1, entity: { id: `entity_sender_${agreement.id}`, externalId: null, legalName: config.TENANT_LEGAL_NAME, businessAddress: config.TENANT_BUSINESS_ADDRESS || null, registrationNumber: null, jurisdiction: null, verificationStatus: 'confirmed', proposedDetails: null } });
    const creator = agreement.participants.find((item) => item.id === agreement.createdByParticipantId); if (creator && !creator.partyId) creator.partyId = senderPartyId; changed = true;
  }
  if (agreement.document) {
    // Party details can still change during review, so fields are always filled from the original text. They are fixed once signing opens.
    if (!['draft', 'in_review', 'ready_for_signature'].includes(agreement.status)) return changed;
    if (fillDocument(agreement)) { agreement.updatedAt = isoNow(); changed = true; }
    return changed;
  }
  const sender = agreement.parties.find((party) => party.role === 'sender')?.entity.legalName ?? config.TENANT_LEGAL_NAME;
  const senderEntity = agreement.parties.find((party) => party.role === 'sender')?.entity; const counterpartyEntity = agreement.parties.find((party) => party.role === 'counterparty')?.entity; const counterparty = counterpartyEntity?.legalName;
  // A text agreement is edited directly, so its custom fields are filled once.
  const custom = ['draft', 'in_review'].includes(agreement.status) ? Object.fromEntries(Object.entries(documentVariables(agreement)).filter(([field]) => field.startsWith('{{custom.'))) : {};
  const next = fillText(agreement.content, custom)
    .replaceAll('{{party_one}}', sender).replaceAll('{{sender.legal_name}}', sender)
    .replaceAll('{{party_two}}', counterparty ?? '{{counterparty.legal_name}}')
    .replaceAll('Counterparty legal name pending', counterparty ?? '{{counterparty.legal_name}}');
  const withCounterparty = counterparty ? next.replaceAll('{{counterparty.legal_name}}', counterparty) : next;
  const withSenderAddress = senderEntity?.businessAddress ? withCounterparty.replaceAll('{{sender.business_address}}', senderEntity.businessAddress) : withCounterparty;
  const withAddresses = counterpartyEntity?.businessAddress && counterpartyEntity.verificationStatus === 'confirmed' ? withSenderAddress.replaceAll('{{counterparty.business_address}}', counterpartyEntity.businessAddress) : withSenderAddress;
  const withSignatures = agreement.templateKey === 'mutual-nda' && !['executed', 'declined', 'voided', 'expired'].includes(agreement.status) && !withAddresses.includes('{{signature_blocks}}') ? `${withAddresses.trimEnd()}\n\n{{signature_blocks}}` : withAddresses;
  if (withSignatures !== agreement.content) { agreement.content = withSignatures; agreement.contentSha256 = hashContent(withSignatures); agreement.updatedAt = isoNow(); changed = true; }
  return changed;
}
function assertActiveReviewSide(agreement: Agreement, side: 'sender' | 'counterparty') { if (agreement.status !== 'in_review' || agreement.reviewAssignedTo !== side) throw new Error('This review turn is no longer editable.'); }
function assertDraftOwner(agreement: Agreement, reviewRound: number, authorId: string, actorId: string, side: 'sender' | 'counterparty') { assertActiveReviewSide(agreement, side); if (reviewRound !== agreement.reviewRound || authorId !== actorId) throw new Error('Submitted review items are immutable. Only your changes from the active turn can be edited or removed.'); }
function assertIncomingSuggestionsResolved(agreement: Agreement): void {
  const unresolved = agreement.suggestions.filter((item) => item.status === 'open' && item.reviewRound < agreement.reviewRound).length;
  if (unresolved > 0) throw new Error(`Accept, keep original, or counter ${unresolved} incoming redline${unresolved === 1 ? '' : 's'} before sending your response.`);
}
async function resolveSuggestionDecision(repository: Repository, agreement: Agreement, suggestion: Suggestion, resolution: 'accepted' | 'rejected'): Promise<void> {
  if (suggestion.status !== 'open') throw new Error('This suggestion has already been resolved.');
  if (agreement.createdByParticipantId && suggestion.reviewRound >= agreement.reviewRound) throw new Error('You cannot resolve your own redline from the active review turn.');
  if (resolution === 'accepted' && agreement.document) await acceptWordSuggestion(repository, agreement, suggestion);
  else if (resolution === 'accepted') {
    if (!agreement.content.includes(suggestion.originalText)) throw new Error('The original text changed before this suggestion was accepted.');
    const acceptedAnchor = suggestion.anchor; const delta = suggestion.replacementText.length - suggestion.originalText.length;
    agreement.content = acceptedAnchor && agreement.content.slice(acceptedAnchor.start, acceptedAnchor.end) === suggestion.originalText
      ? agreement.content.slice(0, acceptedAnchor.start) + suggestion.replacementText + agreement.content.slice(acceptedAnchor.end)
      : agreement.content.replace(suggestion.originalText, suggestion.replacementText);
    agreement.contentSha256 = hashContent(agreement.content); agreement.revision += 1;
    if (acceptedAnchor) agreement.suggestions.forEach((item) => { if (item.id !== suggestion.id && item.status === 'open' && item.anchor?.revision === acceptedAnchor.revision) { if (item.anchor.start >= acceptedAnchor.end) { item.anchor.start += delta; item.anchor.end += delta; } item.anchor.revision = agreement.revision; } });
  }
  suggestion.status = resolution; suggestion.resolvedAt = isoNow();
  agreement.updatedAt = isoNow();
}
function openSigningRevision(agreement: Agreement, completingReviewSide: 'sender' | 'counterparty' = 'sender'): void {
  assertReadyForSignature(agreement, completingReviewSide);
  if (agreement.status === 'draft' || agreement.status === 'in_review') transition(agreement, 'ready_for_signature');
  materializePartyVariables(agreement);
  transition(agreement, 'out_for_signature'); agreement.parties.forEach((party) => { party.status = 'signing'; });
}
// Converts before anything is saved, so a failed conversion leaves the agreement in review.
async function prepareSigningDocument(repository: Repository, agreement: Agreement): Promise<void> { if (agreement.document) await renderDocumentPdf(repository, agreement); }

export function createApp(repository: Repository): Hono {
  const app = new Hono();
  const requestLog = logger();
  // The sign-in server asks for new accounts every few seconds, which would bury everything else.
  app.use('*', (context, next) => context.req.path.startsWith('/internal/sign-in-server') ? next() : requestLog(context, next));
  app.use('*', metricsMiddleware);
  // Webmail shows the logo in Keycloak's emails from other addresses.
  app.use(LOGO_PATH, secureHeaders({ crossOriginResourcePolicy: 'cross-origin' }));
  app.use('*', except(LOGO_PATH, secureHeaders()));
  app.use('*', cors({ origin: config.WEB_URL, credentials: true, exposeHeaders: ['content-disposition'] }));
  app.use('*', async (context, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(context.req.method)) {
      const origin = context.req.header('origin');
      if (origin && origin !== new URL(config.WEB_URL).origin) return context.json({ error: 'forbidden_origin', message: 'This request origin is not allowed.' }, 403);
    }
    return next();
  });

  app.get('/health', (context) => context.json({ status: 'ok', version: '0.1.0', storage: repository.kind }));
  app.get('/metrics', async (context) => context.req.header('authorization') === `Bearer ${config.METRICS_TOKEN}` ? context.text(renderMetrics(await repository.deliveryQueueStats()), 200, { 'content-type': 'text/plain; version=0.0.4' }) : context.json({ error: 'unauthorized', message: 'A metrics bearer token is required.' }, 401));
  app.get('/health/ready', async (context) => {
    const checks = { persistentStorage: repository.kind === 'postgres', storageReachable: await repository.healthCheck(), artifactStorage: await artifactStorage().healthCheck(), externalArtifactStorage: artifactStorage().driver !== 'database', oidc: config.AUTH_MODE === 'oidc', safeSigningConfiguration: config.NODE_ENV !== 'production' || config.SIGNING_MODE !== 'development' };
    const ready = Object.values(checks).every(Boolean);
    return context.json({ status: ready ? 'ready' : 'not_ready', checks }, ready ? 200 : 503);
  });
  app.get('/openapi.yaml', async (context) => {
    try {
      const document = await readFile(new URL('../../../packages/api-spec/generated/openapi.yaml', import.meta.url), 'utf8');
      return context.text(document, 200, { 'content-type': 'application/yaml' });
    } catch {
      return context.json({ error: 'spec_not_generated', message: 'Run npm run api:generate first.' }, 404);
    }
  });
  app.use('/public/recipient-auth/request', rateLimit(repository, { namespace: 'recipient-auth-request', limit: 10, windowSeconds: 900 }));
  app.use('/public/recipient-auth/verify', rateLimit(repository, { namespace: 'recipient-auth-verify', limit: 30, windowSeconds: 900 }));
  app.use('/public/recipient-auth/passkey/verify', rateLimit(repository, { namespace: 'passkey-verify', limit: 30, windowSeconds: 900 }));
  app.use('/public/invitations/exchange', rateLimit(repository, { namespace: 'invitation-exchange', limit: 60, windowSeconds: 900 }));
  app.use('/public/entity-member-invitations/account', rateLimit(repository, { namespace: 'member-account', limit: 20, windowSeconds: 900 }));
  app.use('/public/verify/*', rateLimit(repository, { namespace: 'public-verification', limit: 60, windowSeconds: 900 }));
  registerPublicInstallationRoute(app, repository);
  registerSignInServerRoutes(app, repository);
  app.get('/public/verify/:code', async (context) => {
    const agreement = await repository.findAgreementByVerificationCode(context.req.param('code'));
    if (!agreement) return context.json({ error: 'not_found', message: 'No executed agreement matched this verification code.' }, 404);
    const artifacts = await repository.listAgreementArtifacts(agreement.tenantId, agreement.id); const executedPdf = artifacts.find((item) => item.kind === 'executed_pdf'); const report = artifacts.find((item) => item.kind === 'validation_report');
    let validation: unknown = null; if (report) validation = JSON.parse(new TextDecoder().decode(await readArtifactContent(report)));
    return context.json({ schemaVersion: 1, status: 'executed', title: agreement.title, agreementId: agreement.id, revision: agreement.revision, executedAt: agreement.executedAt, contentSha256: agreement.contentSha256, parties: agreement.parties.map((party) => ({ role: party.role, legalName: party.entity.legalName })), signers: agreement.participants.filter((item) => item.signature).map((item) => ({ name: item.name, partyRole: agreement.parties.find((party) => party.id === item.partyId)?.role ?? null, signedAt: item.signature!.signedAt })), executedPdf: executedPdf ? { sha256: executedPdf.artifactSha256, downloadUrl: `/public/verify/${agreement.verificationCode}/document` } : null, validation });
  });
  app.get('/public/verify/:code/document', async (context) => {
    const agreement = await repository.findAgreementByVerificationCode(context.req.param('code'));
    if (!agreement) return context.json({ error: 'not_found', message: 'No executed agreement matched this verification code.' }, 404);
    const artifact = (await repository.listAgreementArtifacts(agreement.tenantId, agreement.id)).find((item) => item.kind === 'executed_pdf');
    if (!artifact) return context.json({ error: 'not_found', message: 'The executed PDF is unavailable.' }, 404);
    return context.body(Uint8Array.from(await readArtifactContent(artifact)), 200, { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${artifact.fileName}"`, 'x-content-sha256': artifact.artifactSha256 });
  });
  app.use('/public/access/exchange', rateLimit(repository, { namespace: 'access-exchange', limit: 60, windowSeconds: 900 }));
  app.use('/public/integration-sessions/exchange', rateLimit(repository, { namespace: 'integration-exchange', limit: 60, windowSeconds: 900 }));
  registerAuthRoutes(app, repository);
  registerIntegrationOAuthRoutes(app, repository);
  registerIntegrationApiRoutes(app, repository, { now: isoNow, transition, conditionByPerson: conditionResultByPerson });
  app.get('/public/entity-member-invitations/preview', async (context) => {
    const token = context.req.query('token'); if (!token || token.length < 20) return context.json({ error: 'invalid_invitation', message: 'The membership invitation is invalid.' }, 400);
    const invitation = await repository.getEntityMemberInvitationByTokenHash(hashInvitationToken(token));
    if (!invitation || invitation.status !== 'pending') return context.json({ error: 'invalid_invitation', message: 'This membership invitation is no longer active.' }, 410);
    if (new Date(invitation.expiresAt).getTime() <= Date.now()) { invitation.status = 'expired'; await repository.saveEntityMemberInvitation(invitation); return context.json({ error: 'invitation_expired', message: 'This membership invitation has expired.' }, 410); }
    const entity = await repository.getCustomerEntity(invitation.entityId); if (!entity) return context.json({ error: 'not_found', message: 'The customer entity no longer exists.' }, 404);
    return context.json({ entityName: entity.legalName, emailHint: maskEmail(invitation.email), roles: invitation.roles, expiresAt: invitation.expiresAt, canCreateAccount: signInServerCreatesAccounts(), accountRequest: accountRequestState(invitation) });
  });
  // Has the bundled sign-in server email the invited address a link to choose a password. The answer never says whether
  // the address already has an account, because whoever sent the invitation can open its link too.
  app.post('/public/entity-member-invitations/account', async (context) => {
    const { token } = z.object({ token: z.string().min(20) }).parse(await context.req.json());
    const invitation = await repository.getEntityMemberInvitationByTokenHash(hashInvitationToken(token));
    if (!invitation || invitation.status !== 'pending' || invitation.expiresAt <= isoNow()) return context.json({ error: 'invalid_invitation', message: 'This membership invitation is no longer active.' }, 410);
    if (!signInServerCreatesAccounts()) return context.json({ error: 'not_available', message: 'Accounts are managed by your sign-in provider. Ask your administrator for one.' }, 409);
    const asked = invitation.signInAccount?.requestedAt;
    if (!asked || Date.now() - Date.parse(asked) >= 60_000) { invitation.signInAccount = { status: 'requested', requestedAt: isoNow() }; await repository.saveEntityMemberInvitation(invitation); }
    return context.json({ accountRequest: accountRequestState(invitation) }, 202);
  });
  app.post('/public/recipient-auth/request', async (context) => {
    const { email: rawEmail } = z.object({ email: z.string().email() }).parse(await context.req.json()); const email = rawEmail.toLowerCase(); const previous = await repository.listRecipientLoginChallenges(email); const recent = previous.find((item) => item.status === 'pending' && Date.now() - new Date(item.createdAt).getTime() < 60_000);
    if (recent) return context.json({ accepted: true, requestId: recent.id, expiresAt: recent.expiresAt }, 202);
    if (previous.filter((item) => Date.now() - new Date(item.createdAt).getTime() < 15 * 60_000).length >= 5) return context.json({ accepted: true, requestId: `recipient_request_${randomUUID()}`, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }, 202);
    await Promise.all(previous.filter((item) => item.status === 'pending').map(async (item) => { item.status = 'expired'; await repository.saveRecipientLoginChallenge(item); }));
    const account = await repository.findAccountByEmail(email); const id = `recipient_login_${randomUUID()}`; const { code, codeHash } = createRecipientLoginCode(id); const challenge = RecipientLoginChallengeSchema.parse({ id, accountId: account?.id ?? null, email, codeHash, status: 'pending', attempts: 0, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(), createdAt: isoNow(), acceptedAt: null }); await repository.createRecipientLoginChallenge(challenge);
    if (account && (await repository.listAgreementAccesses(account.id)).length > 0) await sendQueued(repository, { kind: 'login_code', subjectId: id, expiresAt: challenge.expiresAt, input: { email, name: account.displayName, code } }).catch((error: unknown) => console.error('Could not send a sign-in code:', error instanceof Error ? error.message : error));
    return context.json({ accepted: true, requestId: id, expiresAt: challenge.expiresAt, ...(config.AUTH_MODE === 'dev' && account ? { developmentCode: code } : {}) }, 202);
  });
  app.post('/public/recipient-auth/verify', async (context) => {
    const input = z.object({ requestId: z.string().min(1), code: z.string().regex(/^\d{6}$/) }).parse(await context.req.json()); const challenge = await repository.getRecipientLoginChallenge(input.requestId);
    const invalid = () => context.json({ error: 'invalid_code', message: 'That code is invalid or has expired. Request a new code and try again.' }, 401);
    if (!challenge || challenge.status !== 'pending') return invalid();
    if (new Date(challenge.expiresAt).getTime() <= Date.now()) { challenge.status = 'expired'; await repository.saveRecipientLoginChallenge(challenge); return invalid(); }
    challenge.attempts += 1;
    if (!verifyRecipientLoginCode(challenge.id, input.code, challenge.codeHash) || !challenge.accountId) { if (challenge.attempts >= 5) challenge.status = 'locked'; await repository.saveRecipientLoginChallenge(challenge); return invalid(); }
    const account = await repository.getAccount(challenge.accountId); if (!account) return invalid(); challenge.status = 'accepted'; challenge.acceptedAt = isoNow(); await repository.saveRecipientLoginChallenge(challenge); await setRecipientSession(context, { accountId: account.id, email: account.email, authenticationMethod: 'email_code' }); return context.json({ accepted: true, account });
  });
  app.post('/public/recipient-auth/passkey/options', async (context) => {
    const options = await generateAuthenticationOptions({ rpID: webauthnRPID(), userVerification: 'required' }); const challenge = PasskeyChallengeSchema.parse({ id: `passkey_challenge_${randomUUID()}`, accountId: null, purpose: 'authentication', challenge: options.challenge, status: 'pending', attempts: 0, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), createdAt: isoNow() }); await repository.createPasskeyChallenge(challenge); return context.json({ requestId: challenge.id, options });
  });
  app.post('/public/recipient-auth/passkey/verify', async (context) => {
    const parsed = z.object({ requestId: z.string().min(1), response: z.object({ id: z.string().min(1) }).passthrough() }).parse(await context.req.json()); const challenge = await repository.getPasskeyChallenge(parsed.requestId); const credential = await repository.getPasskeyCredential(parsed.response.id);
    const invalid = () => context.json({ error: 'invalid_passkey', message: 'The passkey could not be verified. Try again or use an email code.' }, 401);
    if (!challenge || challenge.purpose !== 'authentication' || challenge.status !== 'pending' || !credential) return invalid();
    if (new Date(challenge.expiresAt).getTime() <= Date.now()) { challenge.status = 'expired'; await repository.savePasskeyChallenge(challenge); return invalid(); }
    challenge.attempts += 1;
    try {
      const verification = await verifyAuthenticationResponse({ response: parsed.response as unknown as AuthenticationResponseJSON, expectedChallenge: challenge.challenge, expectedOrigin: webauthnOrigin(), expectedRPID: webauthnRPID(), credential: { id: credential.id, publicKey: Buffer.from(credential.publicKey, 'base64url'), counter: credential.counter, transports: credential.transports as AuthenticatorTransportFuture[] }, requireUserVerification: true });
      if (!verification.verified) { await repository.savePasskeyChallenge(challenge); return invalid(); }
      challenge.status = 'accepted'; await repository.savePasskeyChallenge(challenge); credential.counter = verification.authenticationInfo.newCounter; credential.deviceType = verification.authenticationInfo.credentialDeviceType; credential.backedUp = verification.authenticationInfo.credentialBackedUp; credential.lastUsedAt = isoNow(); await repository.savePasskeyCredential(credential); const account = await repository.getAccount(credential.accountId); if (!account) return invalid(); await setRecipientSession(context, { accountId: account.id, email: account.email, authenticationMethod: 'passkey' }); return context.json({ accepted: true, account });
    } catch { if (challenge.attempts >= 5) challenge.status = 'expired'; await repository.savePasskeyChallenge(challenge); return invalid(); }
  });
  app.get('/public/recipient/inbox', recipientSessionMiddleware(), async (context) => context.json(await buildPersonalInbox(repository, currentRecipientSession(context).accountId, currentRecipientSession(context).email, true)));
  // Members' signing passkeys are left out: reading someone's mail must not be enough to see or remove them.
  const inboxPasskeys = async (accountId: string) => (await repository.listPasskeyCredentials(accountId)).filter((item) => item.addedFrom === 'recipient_inbox').map(publicPasskey);
  app.get('/public/recipient/passkeys', recipientSessionMiddleware(), async (context) => context.json(await inboxPasskeys(currentRecipientSession(context).accountId)));
  app.post('/public/recipient/passkeys/registration/options', recipientSessionMiddleware(), async (context) => {
    const recipient = currentRecipientSession(context); const account = await repository.getAccount(recipient.accountId); if (!account) return context.json({ error: 'not_found', message: 'Recipient account not found.' }, 404); const credentials = await repository.listPasskeyCredentials(account.id);
    const options = await generateRegistrationOptions({ rpName: (await repository.getInstallation()).settings.productName, rpID: webauthnRPID(), userID: new TextEncoder().encode(account.id), userName: account.email, userDisplayName: account.displayName, attestationType: 'none', excludeCredentials: credentials.map((item) => ({ id: item.id, transports: item.transports as AuthenticatorTransportFuture[] })), authenticatorSelection: { residentKey: 'required', userVerification: 'required' } }); const challenge = PasskeyChallengeSchema.parse({ id: `passkey_challenge_${randomUUID()}`, accountId: account.id, purpose: 'registration', challenge: options.challenge, status: 'pending', attempts: 0, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), createdAt: isoNow() }); await repository.createPasskeyChallenge(challenge); return context.json({ requestId: challenge.id, options });
  });
  app.post('/public/recipient/passkeys/registration/verify', recipientSessionMiddleware(), async (context) => {
    const recipient = currentRecipientSession(context); const parsed = z.object({ requestId: z.string().min(1), response: z.object({ id: z.string().min(1), response: z.object({ transports: z.array(z.string()).optional() }).passthrough() }).passthrough() }).parse(await context.req.json()); const challenge = await repository.getPasskeyChallenge(parsed.requestId);
    if (!challenge || challenge.accountId !== recipient.accountId || challenge.purpose !== 'registration' || challenge.status !== 'pending' || new Date(challenge.expiresAt).getTime() <= Date.now()) return context.json({ error: 'invalid_passkey_registration', message: 'Passkey registration expired. Start again.' }, 400);
    const existing = await repository.getPasskeyCredential(parsed.response.id); if (existing) return context.json({ error: 'passkey_exists', message: 'That passkey is already registered.' }, 409);
    try {
      const verification = await verifyRegistrationResponse({ response: parsed.response as unknown as RegistrationResponseJSON, expectedChallenge: challenge.challenge, expectedOrigin: webauthnOrigin(), expectedRPID: webauthnRPID(), requireUserVerification: true }); if (!verification.verified || !verification.registrationInfo) throw new Error('Registration was not verified'); const info = verification.registrationInfo; const credential = PasskeyCredentialSchema.parse({ id: info.credential.id, accountId: recipient.accountId, publicKey: Buffer.from(info.credential.publicKey).toString('base64url'), counter: info.credential.counter, transports: parsed.response.response.transports ?? [], deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp, name: `Passkey · ${new Date().toLocaleDateString('en-CA')}`, createdAt: isoNow(), lastUsedAt: null }); await repository.savePasskeyCredential(credential); challenge.status = 'accepted'; await repository.savePasskeyChallenge(challenge); return context.json(publicPasskey(credential), 201);
    } catch { challenge.attempts += 1; if (challenge.attempts >= 5) challenge.status = 'expired'; await repository.savePasskeyChallenge(challenge); return context.json({ error: 'invalid_passkey_registration', message: 'The authenticator response could not be verified.' }, 400); }
  });
  app.delete('/public/recipient/passkeys/:credentialId', recipientSessionMiddleware(), async (context) => { const recipient = currentRecipientSession(context); const id = context.req.param('credentialId'); if ((await inboxPasskeys(recipient.accountId)).some((item) => item.id === id)) await repository.deletePasskeyCredential(id, recipient.accountId); return context.json({ ok: true }); });
  app.post('/public/recipient/open', recipientSessionMiddleware(), async (context) => {
    const { accessId } = z.object({ accessId: z.string().min(1) }).parse(await context.req.json()); const recipient = currentRecipientSession(context); const access = (await repository.listAgreementAccesses(recipient.accountId)).find((item) => item.id === accessId);
    if (!access) return context.json({ error: 'not_found', message: 'That agreement assignment is no longer available.' }, 404); access.lastAccessedAt = isoNow(); await repository.saveAgreementAccess(access); await setExternalSession(context, { invitationId: 'recipient-inbox', agreementId: access.agreementId, participantId: access.participantId, tenantId: access.tenantId, accountId: access.accountId, authenticationMethod: recipient.authenticationMethod }); return context.json({ opened: true });
  });
  app.post('/public/recipient/logout', recipientSessionMiddleware(), (context) => { clearRecipientSession(context); return context.json({ ok: true }); });
  app.use('/v1/*', authMiddleware());
  app.use('/v1/*', async (context, next) => {
    const authenticated = currentUser(context);
    let account = await repository.findAccountByIdentity(authenticated.authProvider, identityIssuerKey(authenticated), authenticated.authSubjectId);
    if (!account && authenticated.unverifiedEmail) return context.json({ error: 'verified_email_required', message: 'Verify your email with the identity provider before signing in.' }, 403);
    account ??= await repository.findOrCreateAccountByIdentity(authenticated.authProvider, identityIssuerKey(authenticated), authenticated.authSubjectId, authenticated.email, authenticated.name, authenticated.platformIdentity ? undefined : authenticated.tenantId);
    if (authenticated.unverifiedEmail) authenticated.email = account.email;
    context.set('user', { ...authenticated, id: account.id });
    if (context.req.path === '/v1/entity-member-invitations/accept' || context.req.path === '/v1/my-work' || context.req.path === '/v1/installation' || context.req.path.startsWith('/v1/installation/')) return next();
    const reachableMemberships = async () => (await repository.listEntityMemberships(account.id)).filter((item) => sessionCanReachEntity(authenticated, item.entityId));
    let memberships = await reachableMemberships();
    const bootstrapDomains = config.BOOTSTRAP_MEMBER_EMAIL_DOMAINS.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
    const bootstrapAdmins = config.BOOTSTRAP_ADMIN_EMAILS.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
    const email = authenticated.email.toLowerCase();
    const emailDomain = email.split('@')[1] ?? '';
    if (memberships.length === 0 && authenticated.platformIdentity && authenticated.emailVerified && config.BOOTSTRAP_ENTITY_ID && bootstrapDomains.includes(emailDomain)) {
      let entity = await repository.getCustomerEntity(config.BOOTSTRAP_ENTITY_ID);
      if (!entity) {
        let created = false;
        try {
          entity = await repository.createCustomerEntity({
            id: config.BOOTSTRAP_ENTITY_ID,
            slug: config.BOOTSTRAP_ENTITY_SLUG ?? config.BOOTSTRAP_ENTITY_ID,
            legalName: config.BOOTSTRAP_ENTITY_LEGAL_NAME ?? config.BOOTSTRAP_ENTITY_ID,
            businessAddress: config.BOOTSTRAP_ENTITY_BUSINESS_ADDRESS || null,
            registrationNumber: null,
            jurisdiction: config.BOOTSTRAP_ENTITY_JURISDICTION || null,
            branding: { displayName: config.BOOTSTRAP_ENTITY_LEGAL_NAME ?? null, primaryColor: config.BOOTSTRAP_ENTITY_PRIMARY_COLOR, secondaryColor: config.BOOTSTRAP_ENTITY_SECONDARY_COLOR, logoDataUrl: null, markDataUrl: null },
          });
          created = true;
        } catch (error) {
          entity = await repository.getCustomerEntity(config.BOOTSTRAP_ENTITY_ID);
          if (!entity) throw error;
        }
        if (created) {
          const sourceTemplate = (await repository.listTemplates('bytecrunch')).filter((item) => item.key === 'mutual-nda').sort((a, b) => b.version - a.version)[0];
          if (sourceTemplate) await copyTemplate(repository, 'bytecrunch', sourceTemplate, entity.id);
        }
      }
      const roles = bootstrapAdmins.includes(email) ? ['administrator'] as const : ['contract_manager', 'signatory'] as const;
      await repository.grantEntityMembership(account.id, entity.id, [...roles], permissionsForEntityRoles(roles));
      memberships = await reachableMemberships();
    }
    if (!memberships.some((item) => item.entityId === authenticated.tenantId && item.status === 'active') && authenticated.emailVerified && authenticated.tenantId !== 'bytecrunch') {
      const connection = await enterpriseOidcConnection(repository, authenticated.tenantId);
      const allowedDomains = Array.isArray(connection?.emailDomains) ? connection.emailDomains.map(String) : [];
      if (connection && allowedDomains.includes(emailDomain)) {
        const roles = ['contract_manager', 'signatory'] as const;
        await repository.grantEntityMembership(account.id, authenticated.tenantId, [...roles], permissionsForEntityRoles(roles));
        memberships = await reachableMemberships();
      }
    }
    if (memberships.length === 0 && authenticated.platformIdentity && (config.AUTH_MODE === 'dev' || (config.NODE_ENV === 'development' || config.NODE_ENV === 'test') && authenticated.emailVerified && authenticated.email.toLowerCase() === config.DEV_USER_EMAIL.toLowerCase())) {
      let defaultEntity = await repository.getCustomerEntity(authenticated.tenantId);
      defaultEntity ??= await repository.createCustomerEntity({ id: authenticated.tenantId, slug: authenticated.tenantId, legalName: config.TENANT_LEGAL_NAME, businessAddress: config.TENANT_BUSINESS_ADDRESS || null, registrationNumber: null, jurisdiction: null });
      await repository.grantEntityMembership(account.id, defaultEntity.id, ['administrator'], permissionsForEntityRoles(['administrator']));
      memberships = await reachableMemberships();
    }
    if (memberships.length === 0 && context.req.path === '/v1/me') return next();
    if (!authenticated.platformIdentity && context.req.path === '/v1/entities' && context.req.method === 'POST') return context.json({ error: 'company_sso_scope', message: 'Your company sign-in only works inside your company. Sign in without company SSO to create another one.' }, 403);
    if (memberships.length === 0 && context.req.path === '/v1/entities' && context.req.method === 'POST') {
      if (!authenticated.emailVerified) return context.json({ error: 'verified_email_required', message: 'Verify your email with the identity provider before creating a customer entity.' }, 403);
      return next();
    }
    const requestedEntityId = context.req.header('x-bytecrunch-entity-id');
    let activeMembership = requestedEntityId
      ? memberships.find((item) => item.entityId === requestedEntityId && item.status === 'active')
      : memberships.find((item) => item.entityId === authenticated.tenantId && item.status === 'active') ?? memberships.find((item) => item.status === 'active');
    if (requestedEntityId && !activeMembership && context.req.path === '/v1/me') activeMembership = memberships.find((item) => item.status === 'active');
    if (requestedEntityId && !activeMembership) return context.json({ error: 'forbidden', message: 'You are not a member of the requested customer entity.' }, 403);
    if (!activeMembership) return context.json({ error: 'forbidden', message: 'You do not have an active customer entity membership.' }, 403);
    const path = context.req.path; const method = context.req.method;
    const requiredPermission = path.startsWith('/v1/templates') ? (method === 'GET' ? 'templates.read' : 'templates.write')
      : path.startsWith('/v1/agreements') ? (method === 'GET' ? 'agreements.read' : path.endsWith('/sign') || path.endsWith('/sign/passkey') ? 'agreements.sign' : path.endsWith('/approval/decision') ? 'agreements.read' : 'agreements.write')
      : path.startsWith('/v1/external-contracts') ? (method === 'GET' ? 'agreements.read' : method === 'DELETE' ? 'entity.manage' : 'agreements.write')
      : path.startsWith('/v1/contracts/') ? (path === '/v1/contracts/export' ? 'agreements.read' : 'entity.manage')
      : path.startsWith('/v1/notifications') || path === '/v1/colleagues' ? 'agreements.read'
      : path === '/v1/entity/positions' ? (method === 'GET' ? 'agreements.read' : 'entity.manage')
      : path === '/v1/entity/profile' || path === '/v1/entity/date-reminders' || path === '/v1/entity/signer-reminders' ? 'entity.manage'
      : path.startsWith('/v1/integrations') || path.startsWith('/v1/webhooks') || path.startsWith('/v1/webhook-deliveries') || path.startsWith('/v1/notification-deliveries') ? 'entity.manage'
      : path.startsWith('/v1/entity-members') ? 'members.manage'
      : path.startsWith('/v1/entity/branding') || path === '/v1/entity/signing' || path === '/v1/entity/contract-rules' ? 'entity.manage'
      : path.startsWith('/v1/plugin-') ? 'entity.manage'
      : undefined;
    if (requiredPermission && !activeMembership.permissions.includes(requiredPermission)) return context.json({ error: 'forbidden', message: `Your role cannot perform '${requiredPermission}' for this customer entity.` }, 403);
    context.set('user', { ...authenticated, id: account.id, tenantId: activeMembership.entityId, permissions: activeMembership.permissions });
    return next();
  });

  registerEntityRoutes(app, repository, { now: isoNow, personalInbox: async (user) => (await buildPersonalInbox(repository, user.id, user.email, false)).filter((item) => sessionCanReachEntity(user, item.tenantId)), publicInvitation: publicEntityMemberInvitation, assertAnotherAdministrator: (membership) => assertAnotherAdministrator(repository, membership) });
  registerPluginRoutes(app, repository);
  registerExternalContractRoutes(app, repository);
  registerContractRoutes(app, repository, (agreement) => { materializePartyVariables(agreement); return agreementForReviewSide(agreement, 'sender'); });
  registerPositionRoutes(app, repository);
  registerInstallationRoutes(app, repository);
  registerStrongSigningRoutes(app, repository);

  app.post('/public/invitations/exchange', async (context) => {
    const body = await context.req.json() as { token?: unknown };
    if (typeof body.token !== 'string' || body.token.length < 20) return context.json({ error: 'invalid_invitation', message: 'The invitation token is invalid.' }, 400);
    const invitation = await repository.getInvitationByTokenHash(hashInvitationToken(body.token));
    if (!invitation) return context.json({ error: 'invalid_invitation', message: 'This invitation is invalid.' }, 410);
    if (invitation.status === 'accepted' && invitation.acceptedByAccountId) {
      const access = await repository.findAgreementAccess(invitation.acceptedByAccountId, invitation.agreementId, invitation.participantId);
      const account = await repository.getAccount(invitation.acceptedByAccountId);
      const agreement = await repository.getAgreement(invitation.tenantId, invitation.agreementId);
      const recentlySent = invitation.recoverySentAt && Date.now() - new Date(invitation.recoverySentAt).getTime() < 60_000;
      if (access && account && agreement && !recentlySent) { await issueAccessChallenge(repository, access, account.email, account.displayName, agreement.title, agreement.tenantId); invitation.recoverySentAt = isoNow(); await repository.saveInvitation(invitation); }
      return context.json({ accepted: false, verificationRequired: true, message: 'This invitation was already accepted. We sent a fresh, single-use return link to the invited email address.' }, 202);
    }
    if (invitation.status !== 'pending') return context.json({ error: 'invalid_invitation', message: 'This invitation is no longer active. Ask the sender for a new invitation.' }, 410);
    if (new Date(invitation.expiresAt).getTime() <= Date.now()) {
      invitation.status = 'expired'; await repository.saveInvitation(invitation);
      return context.json({ error: 'invitation_expired', message: 'This invitation has expired. Ask the sender for a new one.' }, 410);
    }
    const agreement = await requiredAgreement(repository, invitation.tenantId, invitation.agreementId);
    const participant = agreement.participants.find((item) => item.id === invitation.participantId);
    if (!participant) return context.json({ error: 'invalid_invitation', message: 'The invited participant no longer exists.' }, 410);
    const account = await repository.findOrCreateAccountByEmail(invitation.email, participant.name);
    participant.personId = account.id; agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement);
    const access = AgreementAccessSchema.parse({ id: `access_${randomUUID()}`, tenantId: invitation.tenantId, agreementId: invitation.agreementId, participantId: invitation.participantId, accountId: account.id, status: 'active', grantedAt: isoNow(), lastAccessedAt: isoNow() });
    await repository.createAgreementAccess(access);
    invitation.status = 'accepted'; invitation.acceptedAt = isoNow(); invitation.acceptedByAccountId = account.id; await repository.saveInvitation(invitation);
    await setExternalSession(context, { invitationId: invitation.id, agreementId: invitation.agreementId, participantId: invitation.participantId, tenantId: invitation.tenantId, accountId: account.id, authenticationMethod: 'invitation' });
    return context.json({ accepted: true });
  });

  app.post('/public/access/exchange', async (context) => {
    const body = await context.req.json() as { token?: unknown };
    if (typeof body.token !== 'string' || body.token.length < 20) return context.json({ error: 'invalid_access', message: 'The return-access token is invalid.' }, 400);
    const challenge = await repository.getAccessChallengeByTokenHash(hashInvitationToken(body.token));
    if (!challenge || challenge.status !== 'pending') return context.json({ error: 'invalid_access', message: 'This return link is invalid or has already been used.' }, 410);
    if (new Date(challenge.expiresAt).getTime() <= Date.now()) { challenge.status = 'expired'; await repository.saveAccessChallenge(challenge); return context.json({ error: 'access_expired', message: 'This return link has expired. Open your original invitation to request another one.' }, 410); }
    const access = await repository.getAgreementAccess(challenge.agreementAccessId);
    if (!access || access.status !== 'active' || access.accountId !== challenge.accountId) return context.json({ error: 'access_revoked', message: 'Access to this agreement has been revoked.' }, 403);
    challenge.status = 'accepted'; challenge.acceptedAt = isoNow(); await repository.saveAccessChallenge(challenge);
    access.lastAccessedAt = isoNow(); await repository.saveAgreementAccess(access);
    await setExternalSession(context, { invitationId: challenge.id, agreementId: access.agreementId, participantId: access.participantId, tenantId: access.tenantId, accountId: access.accountId, authenticationMethod: 'email_code' });
    const account = await repository.getAccount(access.accountId); if (account) await setRecipientSession(context, { accountId: account.id, email: account.email, authenticationMethod: 'email_code' });
    return context.json({ accepted: true });
  });

  app.post('/public/integration-sessions/exchange', async (context) => {
    const body = await context.req.json() as { token?: unknown };
    if (typeof body.token !== 'string' || body.token.length < 20) return context.json({ error: 'invalid_session', message: 'The handoff token is invalid.' }, 400);
    const session = await repository.getIntegrationSessionByTokenHash(hashInvitationToken(body.token));
    if (!session || session.status !== 'pending') return context.json({ error: 'invalid_session', message: 'This handoff is invalid or has already been used.' }, 410);
    if (new Date(session.expiresAt).getTime() <= Date.now()) { session.status = 'expired'; await repository.saveIntegrationSession(session); return context.json({ error: 'session_expired', message: 'This handoff has expired.' }, 410); }
    const integration = (await repository.listIntegrations(session.tenantId)).find((item) => item.id === session.integrationId);
    if (integration?.mappingStrategy === 'shared_oidc') {
      const entity = await repository.getCustomerEntity(session.tenantId); if (!entity) return context.json({ error: 'entity_not_found', message: 'The signing entity no longer exists.' }, 404);
      const authenticationUrl = new URL(`/auth/participant/${encodeURIComponent(entity.slug)}`, config.OIDC_REDIRECT_URI); authenticationUrl.searchParams.set('integrationToken', body.token);
      return context.json({ accepted: false, authenticationRequired: true, authenticationUrl: authenticationUrl.toString() }, 202);
    }
    session.status = 'accepted'; session.acceptedAt = isoNow(); await repository.saveIntegrationSession(session);
    await setExternalSession(context, { invitationId: session.id, agreementId: session.agreementId, participantId: session.participantId, tenantId: session.tenantId, authenticationMethod: 'integration_handoff', ...(session.externalPrincipalId ? { externalPrincipalId: session.externalPrincipalId } : {}), authenticationIssuer: session.identityIssuer, authenticationSubject: session.externalSubject });
    return context.json({ accepted: true, returnUrl: session.returnUrl });
  });

  app.get('/public/session', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context);
    return context.json(await externalView(repository, session));
  });
  app.get('/public/session/preview', rateLimit(repository, { namespace: 'document-preview', limit: 120, windowSeconds: 900 }), externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); await externalView(repository, session);
    return fileResponse(await agreementPdf(repository, await requiredAgreement(repository, session.tenantId, session.agreementId), 'counterparty'), 'application/pdf', 'preview.pdf');
  });
  app.get('/public/session/artifacts', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); await requiredAgreement(repository, session.tenantId, session.agreementId);
    return context.json((await repository.listAgreementArtifacts(session.tenantId, session.agreementId)).map(publicArtifact));
  });
  app.get('/public/session/artifacts/:artifactId/content', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); await requiredAgreement(repository, session.tenantId, session.agreementId); const artifact = await repository.getAgreementArtifact(session.tenantId, session.agreementId, context.req.param('artifactId'));
    if (!artifact) return context.json({ error: 'not_found', message: 'Agreement artifact not found.' }, 404);
    return context.body(Uint8Array.from(await readArtifactContent(artifact)), 200, { 'content-type': artifact.mediaType, 'content-disposition': `attachment; filename="${artifact.fileName}"`, 'x-content-sha256': artifact.artifactSha256 });
  });
  app.post('/public/session/finalize', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    if (agreement.status !== 'executed') throw new Error('Only an executed agreement can be finalized.');
    await ensureCompletionManifest(repository, agreement); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/onboarding', externalSessionMiddleware(), async (context) => {
    const input = OnboardParticipantSchema.parse(await context.req.json());
    const session = currentExternalSession(context);
    const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    const template = (await repository.listTemplates(session.tenantId)).find((item) => item.key === agreement.templateKey && item.version === agreement.templateVersion);
    const requiredEntityFields = requiredEntityFieldsForTemplate(template?.content ?? agreement.content, 'counterparty');
    if (requiredEntityFields.includes('businessAddress') && !input.entity.businessAddress?.trim()) {
      throw new Error('Business address is required because this agreement template uses the counterparty business address.');
    }
    const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant) throw new Error('Participant not found.');
    if (participant.signature) throw new Error('You have already signed. The details you signed with cannot be changed.');
    assertAgreementOpen(agreement);
    assertPrintable([input.name, input.title, ...Object.values(input.entity)].join('\n'));
    participant.name = input.name; participant.title = input.title; participant.capacity = input.capacity;
    participant.authorityConfirmed = input.authorityConfirmed; participant.onboardingCompletedAt = isoNow(); participant.status = 'reviewed';
    const party = agreement.parties.find((item) => item.id === participant.partyId);
    if (party) {
      const details = { legalName: input.entity.legalName, businessAddress: input.entity.businessAddress ?? null, registrationNumber: input.entity.registrationNumber ?? null, jurisdiction: input.entity.jurisdiction ?? null };
      const hadExpectedDetails = Boolean(party.entity.legalName);
      const changed = hadExpectedDetails && (party.entity.legalName !== details.legalName || party.entity.businessAddress !== details.businessAddress || party.entity.registrationNumber !== details.registrationNumber || party.entity.jurisdiction !== details.jurisdiction);
      if (changed) { party.entity.proposedDetails = details; party.entity.verificationStatus = 'change_pending'; }
      else { Object.assign(party.entity, details); party.entity.proposedDetails = null; party.entity.verificationStatus = 'confirmed'; }
      party.status = 'reviewing';
    }
    materializePartyVariables(agreement);
    agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement);
    return context.json(await externalView(repository, session));
  });

  app.post('/public/session/suggestions', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context);
    const input = CreateSuggestionSchema.omit({ authorSubjectId: true }).parse(await context.req.json());
    const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant?.permissions.includes('suggest')) throw new Error('You do not have permission to suggest changes.');
    if (agreement.status !== 'in_review' || (agreement.reviewAssignedTo !== null && agreement.reviewAssignedTo !== 'counterparty')) throw new Error('The agreement is not currently assigned to your party for review.');
    if (agreement.reviewAssignedTo === null) assignReview(agreement, 'counterparty', participant.name);
    const suggestion = anchoredSuggestion(agreement, input, participant.personId ?? participant.id); if (agreement.document) await assertWordSuggestion(repository, agreement, suggestion); agreement.suggestions.push(suggestion);
    agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement);
    return context.json(await externalView(repository, session));
  });

  app.put('/public/session/review-draft', externalSessionMiddleware(), async (context) => {
    const input = UpdateReviewDraftSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant?.permissions.includes('suggest')) throw new Error('You do not have permission to edit this agreement.'); replaceTurnDraft(agreement, input, participant.personId ?? participant.id, 'counterparty'); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.get('/public/session/redlines', rateLimit(repository, { namespace: 'document-redlines', limit: 120, windowSeconds: 900 }), externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); await externalView(repository, session); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); assertActiveReviewSide(agreement, 'counterparty');
    const file = await redlinedDocument(repository, agreementForReviewSide(agreement, 'counterparty')); return fileResponse(file.bytes, DOCX_MEDIA_TYPE, file.fileName);
  });
  app.put('/public/session/redlines', rateLimit(repository, { namespace: 'document-redlines', limit: 120, windowSeconds: 900 }), externalSessionMiddleware(), async (context) => {
    const input = UploadWordDocumentSchema.parse(await context.req.json()); const session = currentExternalSession(context); await externalView(repository, session); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant?.permissions.includes('suggest')) throw new Error('You do not have permission to suggest changes.'); assertActiveReviewSide(agreement, 'counterparty');
    await suggestFromDocument(repository, agreement, input, participant.personId ?? participant.id); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.patch('/public/session/suggestions/:suggestionId', externalSessionMiddleware(), async (context) => {
    const input = UpdateSuggestionSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId); const suggestion = agreement.suggestions.find((item) => item.id === context.req.param('suggestionId'));
    if (!participant || !suggestion || suggestion.status !== 'open') throw new Error('Editable redline not found.'); assertDraftOwner(agreement, suggestion.reviewRound, suggestion.authorSubjectId, participant.personId ?? participant.id, 'counterparty'); suggestion.replacementText = input.replacementText; suggestion.comment = input.comment; suggestion.mentions = []; if (agreement.document) await assertWordSuggestion(repository, agreement, suggestion); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.delete('/public/session/suggestions/:suggestionId', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId); const index = agreement.suggestions.findIndex((item) => item.id === context.req.param('suggestionId')); const suggestion = agreement.suggestions[index];
    if (!participant || !suggestion || suggestion.status !== 'open') throw new Error('Removable redline not found.'); assertDraftOwner(agreement, suggestion.reviewRound, suggestion.authorSubjectId, participant.personId ?? participant.id, 'counterparty'); restoreCounteredParents(agreement, suggestion); agreement.suggestions.splice(index, 1); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/comments', externalSessionMiddleware(), async (context) => {
    const input = CreateDocumentCommentSchema.parse(await context.req.json()); const session = currentExternalSession(context);
    const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant?.permissions.includes('comment') || (agreement.reviewAssignedTo !== null && agreement.reviewAssignedTo !== 'counterparty')) throw new Error('The agreement is not assigned to you for feedback.');
    if (agreement.reviewAssignedTo === null) assignReview(agreement, 'counterparty', participant.name);
    const comment = { id: `comment_${randomUUID()}`, authorId: participant.personId ?? participant.id, authorName: participant.name, body: input.body, status: 'open' as const, messages: [], mentions: [], reviewRound: agreement.reviewRound, createdAt: isoNow(), resolvedAt: null }; agreement.documentComments.push(comment);
    agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.patch('/public/session/comments/:commentId', externalSessionMiddleware(), async (context) => {
    const input = UpdateDocumentCommentSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId); const comment = agreement.documentComments.find((item) => item.id === context.req.param('commentId'));
    if (!participant || !comment || comment.status !== 'open') throw new Error('Editable comment not found.'); assertDraftOwner(agreement, comment.reviewRound, comment.authorId, participant.personId ?? participant.id, 'counterparty'); comment.body = input.body; comment.mentions = []; agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.delete('/public/session/comments/:commentId', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId); const index = agreement.documentComments.findIndex((item) => item.id === context.req.param('commentId')); const comment = agreement.documentComments[index];
    if (!participant || !comment || comment.status !== 'open') throw new Error('Removable comment not found.'); assertDraftOwner(agreement, comment.reviewRound, comment.authorId, participant.personId ?? participant.id, 'counterparty'); agreement.documentComments.splice(index, 1); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/suggestions/:suggestionId/messages', externalSessionMiddleware(), async (context) => {
    const input = AddThreadMessageSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId); const suggestion = agreement.suggestions.find((item) => item.id === context.req.param('suggestionId'));
    if (!participant || !suggestion) throw new Error('Redline thread not found.'); assertActiveReviewSide(agreement, 'counterparty'); suggestion.messages.push({ id: `msg_${randomUUID()}`, authorId: participant.personId ?? participant.id, authorName: participant.name, body: input.body, mentions: [], createdAt: isoNow() }); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/suggestions/:suggestionId/resolve', externalSessionMiddleware(), async (context) => {
    const input = ResolveSuggestionSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    assertActiveReviewSide(agreement, 'counterparty'); const suggestion = agreement.suggestions.find((item) => item.id === context.req.param('suggestionId'));
    if (!suggestion) return context.json({ error: 'not_found', message: 'Suggestion not found.' }, 404);
    await resolveSuggestionDecision(repository, agreement, suggestion, input.resolution); await emitAgreementEvent(repository, 'agreement.suggestion.resolved', agreement); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/return-review', externalSessionMiddleware(), async (context) => {
    const input = SendReviewSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant || agreement.reviewAssignedTo !== 'counterparty') throw new Error('This review is not assigned to you.'); assertIncomingSuggestionsResolved(agreement); const submittedRound = agreement.reviewRound; const redlineCount = agreement.suggestions.filter((item) => item.reviewRound === submittedRound).length; const commentCount = agreement.documentComments.filter((item) => item.reviewRound === submittedRound).length; assignReview(agreement, 'sender', participant.name, input.message); participant.status = 'reviewed'; await emitAgreementEvent(repository, 'agreement.sent_for_review', agreement); await notifyParticipants(repository, agreement, { type: 'review.returned', actorName: participant.name, actorParticipantId: participant.id, recipientAccountIds: await ownerRecipients(repository, agreement), title: `Review returned: ${agreement.title}`, body: `${participant.name} returned their review with ${redlineCount} redline${redlineCount === 1 ? '' : 's'} and ${commentCount} general comment${commentCount === 1 ? '' : 's'}.${input.message ? ` ${input.message}` : ''}` }); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/approve-for-signature', externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant || participant.role !== 'signatory' || !participant.permissions.includes('sign')) throw new Error('You are not a signatory on this agreement.');
    if (!participant.onboardingCompletedAt || !participant.authorityConfirmed) throw new Error('Complete onboarding and confirm your authority before signing.');
    if (agreement.reviewAssignedTo !== 'counterparty') throw new Error('This review is not assigned to you.');
    const actorId = participant.personId ?? participant.id; const hasDraftWork = agreement.suggestions.some((item) => item.status === 'open' && item.reviewRound === agreement.reviewRound && item.authorSubjectId === actorId) || agreement.documentComments.some((item) => item.status === 'open' && item.reviewRound === agreement.reviewRound && item.authorId === actorId);
    if (hasDraftWork) throw new Error('Send your changes for review before signing.');
    await assertCounterpartyCanOpenSigning(repository, agreement);
    openSigningRevision(agreement, 'counterparty'); await prepareSigningDocument(repository, agreement); await emitAgreementEvent(repository, 'agreement.ready_for_signature', agreement); await ensureSigningSnapshot(repository, agreement); return context.json(await externalView(repository, session));
  });

  app.post('/public/session/reopen-review', externalSessionMiddleware(), async (context) => {
    ReopenReviewSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant?.permissions.includes('suggest')) throw new Error('You do not have permission to propose changes.');
    if (participant.status === 'signed') throw new Error('Your approval and signature are complete. Only an unsigned reviewer can reopen negotiation.');
    if (!['out_for_signature', 'partially_signed'].includes(agreement.status)) throw new Error('Only an agreement awaiting signatures can be reopened for review.');
    const signed = reopenForReview(agreement, participant.id); assignReview(agreement, 'counterparty', participant.name, 'Reopened signing revision to propose additional changes.');
    await emitAgreementEvent(repository, 'agreement.signature_invalidated', agreement);
    await notifyParticipants(repository, agreement, { type: 'signature.invalidated', actorName: participant.name, actorParticipantId: participant.id, recipientParticipantIds: signed.map((item) => item.id), recipientAccountIds: await ownerRecipients(repository, agreement), title: `Reopened for changes: ${agreement.title}`, body: `${participant.name} reopened the agreement for review.${voidedSignatures(signed.length)}` });
    return context.json(await externalView(repository, session));
  });

  app.post('/public/session/decline', externalSessionMiddleware(), async (context) => {
    const { reason } = CloseAgreementSchema.parse(await context.req.json()); const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId); const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant || participant.role !== 'signatory' || !participant.permissions.includes('sign')) throw new Error('Only a signatory can decline this agreement.');
    if (participant.status === 'signed') throw new Error('You have already signed. Ask the sender to cancel the agreement instead.');
    const signed = closeAgreement(agreement, { status: 'declined', side: 'counterparty', actorId: participant.id, byName: participant.name, reason }); participant.status = 'declined';
    await emitAgreementEvent(repository, 'agreement.declined', agreement);
    await notifyParticipants(repository, agreement, { type: 'agreement.declined', actorName: participant.name, actorParticipantId: participant.id, recipientParticipantIds: involvedRecipients(agreement), recipientAccountIds: await ownerRecipients(repository, agreement), title: `Declined: ${agreement.title}`, body: `${participant.name} declined to sign.${reason ? ` Reason: ${reason}` : ''}${voidedSignatures(signed.length)}` });
    return context.json(await externalView(repository, session));
  });

  // Says whether this person must confirm with a passkey, and gives the prompt if so.
  app.post('/public/session/sign/passkey', rateLimit(repository, { namespace: 'signing-passkey', limit: 60, windowSeconds: 900 }), externalSessionMiddleware(), async (context) => {
    const session = currentExternalSession(context); const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    const participant = agreement.participants.find((item) => item.id === session.participantId); if (!participant) throw new Error('You are not a signatory on this agreement.');
    return context.json(await createSigningPrompt(repository, { agreement, participant, accountId: session.accountId }));
  });

  app.post('/public/session/sign', externalSessionMiddleware(), async (context) => {
    if (config.SIGNING_MODE === 'disabled') return context.json({ error: 'signing_unavailable', message: 'Electronic signing is not configured for this deployment.' }, 503);
    const session = currentExternalSession(context);
    const body = ExternalSignAgreementSchema.parse(await context.req.json());
    const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    const participant = agreement.participants.find((item) => item.id === session.participantId);
    if (!participant || participant.role !== 'signatory' || !participant.permissions.includes('sign')) throw new Error('You are not a signatory on this agreement.');
    if (!participant.onboardingCompletedAt || !participant.authorityConfirmed) throw new Error('Complete onboarding and confirm your authority before signing.');
    if (!['out_for_signature', 'partially_signed'].includes(agreement.status)) throw new Error('This agreement is not open for signature.');
    assertSignedText(agreement, body.contentSha256);
    // Someone who signs for the company needs its approval on this route too.
    if (participant.partyId && participant.partyId === senderPartyOf(agreement)?.id) await assertApprovedToSign(repository, agreement);
    const confirmed = await confirmSigner(repository, { agreement, participant, accountId: session.accountId, proof: body.passkey }); if (confirmed.refusal) return context.json(confirmed.refusal, 403);
    assertAgreementPrintable(agreement, body.signature?.typedName);
    await ensureSigningSnapshot(repository, agreement); participant.status = 'signed'; participant.signedAt = isoNow(); participant.signature = { ...await signingProvider().sign({ agreement, participant, ...(body.signature ? { signature: body.signature } : {}), authenticationMethod: confirmed.passkey ? 'passkey' : session.authenticationMethod ?? 'invitation', signedAt: participant.signedAt }), authenticationIssuer: session.authenticationIssuer ?? null, authenticationSubject: session.authenticationSubject ?? null, authenticationTime: confirmed.passkey ? isoNow() : session.authenticationTime ?? null }; agreement.updatedAt = isoNow();
    if (isExecutionComplete(agreement)) { transition(agreement, 'executed'); agreement.executedAt = isoNow(); agreement.parties.forEach((party) => { party.status = 'executed'; }); }
    else {
      if (participant.partyId && isPartySignatureComplete(agreement, participant.partyId)) agreement.parties.find((party) => party.id === participant.partyId)!.status = 'executed';
      if (agreement.status === 'out_for_signature') transition(agreement, 'partially_signed');
    }
    const releaseSignatureRequests = agreement.status !== 'executed' && !agreement.signatureNotificationsSentAt; if (releaseSignatureRequests) agreement.signatureNotificationsSentAt = isoNow(); await emitAgreementEvent(repository, agreement.status === 'executed' ? 'agreement.executed' : 'agreement.partially_signed', agreement); if (agreement.status === 'executed') await ensureCompletionManifest(repository, agreement);
    await notifySigned(repository, agreement, participant, { requested: releaseSignatureRequests, bySender: false });
    return context.json(await externalView(repository, session));
  });

  app.post('/public/session/nominate', externalSessionMiddleware(), async (context) => {
    const input = NominateSignatorySchema.parse(await context.req.json());
    const session = currentExternalSession(context);
    const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
    assertAgreementOpen(agreement); assertPrintable(`${input.name}\n${input.title ?? ''}`);
    const nominator = agreement.participants.find((item) => item.id === session.participantId);
    if (!nominator?.permissions.includes('nominate_signatory') || !nominator.partyId) throw new Error('You cannot nominate a signatory for this party.');
    const person = await repository.findPersonByEmail(session.tenantId, input.email) ?? await repository.createPerson(session.tenantId, input.email, input.name);
    const participant = {
      id: `part_${randomUUID()}`, partyId: nominator.partyId, personId: person.id, externalSubjectId: null, externalPrincipalId: null,
      email: input.email, name: input.name, title: input.title ?? null, role: 'signatory' as const, required: true,
      status: 'not_invited' as const, signedAt: null, signature: null, capacity: null, authorityConfirmed: false, onboardingCompletedAt: null,
      permissions: ['read', 'comment', 'suggest', 'sign', 'nominate_signatory'] as Array<'read' | 'comment' | 'suggest' | 'sign' | 'nominate_signatory'>,
    };
    agreement.participants.push(participant); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement);
    const result = await createAndSendInvitation(repository, agreement, participant.id, nominator.name);
    return context.json({ ...await externalView(repository, session), nominatedInvitation: result }, 201);
  });

  app.get('/v1/templates', async (context) => context.json(await repository.listTemplates(currentUser(context).tenantId)));
  app.post('/v1/templates', async (context) => {
    const input = CreateTemplateSchema.parse(await context.req.json());
    return context.json(await createTemplate(repository, currentUser(context).tenantId, input), 201);
  });
  app.get('/v1/templates/:templateId/document', async (context) => {
    const { tenantId } = currentUser(context); const template = (await repository.listTemplates(tenantId)).find((item) => item.id === context.req.param('templateId'));
    if (!template?.document) return context.json({ error: 'not_found', message: 'This template has no Word document.' }, 404);
    return fileResponse(await readWordDocument(repository, tenantId, template.document), DOCX_MEDIA_TYPE, template.document.fileName);
  });

  app.get('/v1/agreements', async (context) => {
    const user = currentUser(context); const agreements = (await repository.listAgreements(user.tenantId)).filter((item) => canReadContract(item, personOf(user)));
    await Promise.all(agreements.map((agreement) => saveMaterialized(repository, agreement)));
    return context.json(agreements.map((agreement) => agreementForReviewSide(agreement, 'sender')));
  });
  app.post('/v1/agreements', async (context) => {
    const input = CreateAgreementSchema.parse(await context.req.json());
    const user = currentUser(context);
    const template = (await repository.listTemplates(user.tenantId)).filter((item) => item.key === input.templateKey).sort((a, b) => b.version - a.version)[0];
    if (template?.document) assertDocumentConverter();
    const agreement = await repository.createAgreement(user.tenantId, input);
    if (agreement.parties.some((party) => party.role === 'counterparty')) {
      const senderEntity = await repository.getCustomerEntity(user.tenantId);
      if (!senderEntity) throw new Error('The active customer entity could not be found.');
      const senderParty = { id: `party_${randomUUID()}`, role: 'sender' as const, status: 'ready' as const, minimumSignatures: 1, entity: { id: senderEntity.id, externalId: null, legalName: senderEntity.legalName, businessAddress: senderEntity.businessAddress, registrationNumber: senderEntity.registrationNumber, jurisdiction: senderEntity.jurisdiction, verificationStatus: 'confirmed' as const, proposedDetails: null } };
      agreement.parties.unshift(senderParty);
      const creator = { id: `part_${randomUUID()}`, personId: user.id, externalSubjectId: null, externalPrincipalId: null, email: user.email, name: user.name, role: 'signatory' as const, required: true, status: 'reviewed' as const, signedAt: null, signature: null, partyId: senderParty.id, title: null, capacity: 'authorized_representative' as const, authorityConfirmed: true, onboardingCompletedAt: isoNow(), permissions: ['read', 'comment', 'suggest', 'sign'] as Array<'read' | 'comment' | 'suggest' | 'sign'> };
      agreement.participants.push(creator); agreement.createdByParticipantId = creator.id;
      materializePartyVariables(agreement);
    }
    agreement.ownerAccountId = user.id; agreement.access.visibility = (await contractRules(repository, user.tenantId)).newContractVisibility;
    await emitAgreementEvent(repository, 'agreement.created', agreement, { actorName: user.name });
    return context.json(agreement, 201);
  });

  // Also covers the routes under it and the ones registered elsewhere.
  app.use('/v1/agreements/:agreementId/*', agreementAccess(repository, materializePartyVariables));
  registerContractManagementRoutes(app, repository);

  app.get('/v1/agreements/:agreementId', async (context) => {
    return context.json(agreementForReviewSide(currentAgreement(context), 'sender'));
  });
  app.get('/v1/agreements/:agreementId/document', async (context) => {
    const { tenantId } = currentUser(context); const agreement = currentAgreement(context); const document = agreement.documentDraft ?? agreement.document;
    if (!document) return context.json({ error: 'not_found', message: 'This agreement has no Word document.' }, 404);
    return fileResponse(await readWordDocument(repository, tenantId, document), DOCX_MEDIA_TYPE, document.fileName);
  });
  app.put('/v1/agreements/:agreementId/document', async (context) => {
    const { basedOnSha256, ...input } = SaveAgreementDocumentSchema.parse(await context.req.json()); const { tenantId } = currentUser(context); const agreement = currentAgreement(context);
    if (!agreement.document) throw new Error('This agreement does not use a Word document.');
    if (agreement.status !== 'draft') {
      assertActiveReviewSide(agreement, 'sender');
      if (agreement.suggestions.some((item) => item.status === 'open')) throw new Error('Settle the open redlines before you edit the document directly, or suggest your change as a redline.');
    }
    if (basedOnSha256 && basedOnSha256 !== (agreement.documentDraft ?? agreement.document).sha256) throw new ContractChangedError('Someone else saved a newer version of this document while you were editing. Your changes were not saved. Download your copy, reload the contract and add them again.');
    const document = await storeWordDocument(repository, tenantId, input);
    if (agreement.status === 'draft') { if (document.sha256 !== agreement.document.sha256) { agreement.document = document; agreement.revision += 1; materializePartyVariables(agreement); } }
    else agreement.documentDraft = document.sha256 === agreement.document.sha256 ? null : document;
    agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });
  app.delete('/v1/agreements/:agreementId/document/draft', async (context) => {
    const agreement = currentAgreement(context); assertActiveReviewSide(agreement, 'sender');
    agreement.documentDraft = agreement.fieldsDraft = null; agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });
  // The Word file with open suggestions as tracked changes, and an edited copy of it coming back.
  app.get('/v1/agreements/:agreementId/redlines', async (context) => {
    const agreement = currentAgreement(context); assertActiveReviewSide(agreement, 'sender');
    const file = await redlinedDocument(repository, agreement); return fileResponse(file.bytes, DOCX_MEDIA_TYPE, file.fileName);
  });
  app.put('/v1/agreements/:agreementId/redlines', async (context) => {
    const input = UploadWordDocumentSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context); assertActiveReviewSide(agreement, 'sender');
    await suggestFromDocument(repository, agreement, input, user.id); await repository.saveAgreement(agreement); return context.json(agreement);
  });
  app.put('/v1/agreements/:agreementId/fields', async (context) => {
    const input = UpdateAgreementFieldsSchema.parse(await context.req.json()); const agreement = currentAgreement(context);
    if (!agreement.document) throw new Error('This agreement does not use a Word document. Edit its text instead.');
    if (agreement.status !== 'draft') assertActiveReviewSide(agreement, 'sender');
    const fields = knownFields((agreement.documentDraft ?? agreement.document).text, input.base ? mergeFields(input.base, input.fields, agreement.fieldsDraft ?? agreement.fields) : input.fields); const changed = !isDeepStrictEqual(fields, agreement.fields);
    if (agreement.status !== 'draft') agreement.fieldsDraft = changed ? fields : null;
    else if (changed) { agreement.fields = fields; agreement.revision += 1; materializePartyVariables(agreement); }
    agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });
  // Written on its own, so it can never overwrite a signature that arrives at the same moment.
  app.put('/v1/agreements/:agreementId/key-dates', async (context) => {
    const keyDates = KeyDatesSchema.parse(await context.req.json()); const { tenantId } = currentUser(context); const id = context.req.param('agreementId');
    await repository.saveAgreementKeyDates(tenantId, id, keyDates); return context.json(agreementForReviewSide(await requiredAgreement(repository, tenantId, id), 'sender'));
  });
  app.get('/v1/agreements/:agreementId/preview', async (context) => {
    const agreement = currentAgreement(context);
    return fileResponse(await agreementPdf(repository, agreement, 'sender'), 'application/pdf', 'preview.pdf');
  });
  app.get('/v1/agreements/:agreementId/audit-events', async (context) => {
    const user = currentUser(context);
    return context.json(await repository.listAgreementAuditEvents(user.tenantId, context.req.param('agreementId')));
  });
  app.get('/v1/agreements/:agreementId/artifacts', async (context) => {
    const user = currentUser(context);
    return context.json((await repository.listAgreementArtifacts(user.tenantId, context.req.param('agreementId'))).map(publicArtifact));
  });
  app.get('/v1/agreements/:agreementId/artifacts/:artifactId/content', async (context) => {
    const user = currentUser(context); const artifact = await repository.getAgreementArtifact(user.tenantId, context.req.param('agreementId'), context.req.param('artifactId'));
    if (!artifact) return context.json({ error: 'not_found', message: 'Agreement artifact not found.' }, 404);
    return context.body(Uint8Array.from(await readArtifactContent(artifact)), 200, { 'content-type': artifact.mediaType, 'content-disposition': `attachment; filename="${artifact.fileName}"`, 'x-content-sha256': artifact.artifactSha256 });
  });
  app.post('/v1/agreements/:agreementId/finalize', async (context) => {
    const agreement = currentAgreement(context);
    if (agreement.status !== 'executed') throw new Error('Only an executed agreement can be finalized.');
    await ensureCompletionManifest(repository, agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/review', async (context) => {
    const agreement = currentAgreement(context);
    assignReview(agreement, 'counterparty', currentUser(context).name);
    await emitAgreementEvent(repository, 'agreement.sent_for_review', agreement);
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/send-review', async (context) => {
    const input = SendReviewSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    assertActiveReviewSide(agreement, 'sender'); assertIncomingSuggestionsResolved(agreement);
    const documentChanged = agreement.documentDraft !== null || agreement.fieldsDraft !== null; const redlineCount = agreement.suggestions.filter((item) => item.status === 'open').length; const commentCount = agreement.documentComments.filter((item) => item.status === 'open').length; assignReview(agreement, 'counterparty', user.name, input.message); await emitAgreementEvent(repository, 'agreement.sent_for_review', agreement); await notifyParticipants(repository, agreement, { type: 'review.assigned', actorName: user.name, actorAccountId: user.id, recipientParticipantIds: counterpartyRecipients(agreement), title: `Review ready: ${agreement.title}`, body: `${user.name} handed the agreement back for your next review. ${redlineCount} redline${redlineCount === 1 ? '' : 's'} and ${commentCount} general comment${commentCount === 1 ? '' : 's'} remain open.${documentChanged ? ' The Word document was updated.' : ''}${input.message ? ` ${input.message}` : ''}` }); return context.json(agreement);
  });

  app.get('/v1/agreements/:agreementId/invitations', async (context) => {
    const user = currentUser(context);
    const invitations = await repository.listInvitations(user.tenantId, context.req.param('agreementId'));
    return context.json(await withEmailStatus(repository, invitations.map(publicInvitation)));
  });

  app.post('/v1/agreements/:agreementId/participants/:participantId/invite', async (context) => {
    const user = currentUser(context);
    const agreement = currentAgreement(context);
    if (agreement.status === 'draft' || (agreement.reviewAssignedTo === null && !['out_for_signature', 'partially_signed'].includes(agreement.status))) assignReview(agreement, 'counterparty', user.name);
    const result = await createAndSendInvitation(repository, agreement, context.req.param('participantId'), user.name);
    return context.json(result, 201);
  });

  app.post('/v1/agreements/:agreementId/suggestions', async (context) => {
    const input = CreateSuggestionSchema.parse(await context.req.json());
    const user = currentUser(context); const agreement = currentAgreement(context);
    if (agreement.status !== 'in_review' || (agreement.createdByParticipantId && agreement.reviewAssignedTo !== 'sender')) throw new Error('The agreement is not currently assigned to you for review.');
    const suggestion = anchoredSuggestion(agreement, input, user.id); if (agreement.document) await assertWordSuggestion(repository, agreement, suggestion); agreement.suggestions.push(suggestion);
    agreement.updatedAt = isoNow();
    await repository.saveAgreement(agreement);
    return context.json(agreement, 201);
  });

  app.put('/v1/agreements/:agreementId/review-draft', async (context) => {
    const input = UpdateReviewDraftSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    replaceTurnDraft(agreement, input, user.id, 'sender'); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.patch('/v1/agreements/:agreementId/suggestions/:suggestionId', async (context) => {
    const input = UpdateSuggestionSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context); const suggestion = agreement.suggestions.find((item) => item.id === context.req.param('suggestionId'));
    if (!suggestion || suggestion.status !== 'open') throw new Error('Editable redline not found.'); assertDraftOwner(agreement, suggestion.reviewRound, suggestion.authorSubjectId, user.id, 'sender'); suggestion.replacementText = input.replacementText; suggestion.comment = input.comment; suggestion.mentions = []; if (agreement.document) await assertWordSuggestion(repository, agreement, suggestion); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.delete('/v1/agreements/:agreementId/suggestions/:suggestionId', async (context) => {
    const user = currentUser(context); const agreement = currentAgreement(context); const index = agreement.suggestions.findIndex((item) => item.id === context.req.param('suggestionId')); const suggestion = agreement.suggestions[index];
    if (!suggestion || suggestion.status !== 'open') throw new Error('Removable redline not found.'); assertDraftOwner(agreement, suggestion.reviewRound, suggestion.authorSubjectId, user.id, 'sender'); restoreCounteredParents(agreement, suggestion); agreement.suggestions.splice(index, 1); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/comments', async (context) => {
    const input = CreateDocumentCommentSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    assertActiveReviewSide(agreement, 'sender'); const comment = { id: `comment_${randomUUID()}`, authorId: user.id, authorName: user.name, body: input.body, status: 'open' as const, messages: [], mentions: [], reviewRound: agreement.reviewRound, createdAt: isoNow(), resolvedAt: null }; agreement.documentComments.push(comment); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement, 201);
  });

  app.patch('/v1/agreements/:agreementId/comments/:commentId', async (context) => {
    const input = UpdateDocumentCommentSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context); const comment = agreement.documentComments.find((item) => item.id === context.req.param('commentId'));
    if (!comment || comment.status !== 'open') throw new Error('Editable comment not found.'); assertDraftOwner(agreement, comment.reviewRound, comment.authorId, user.id, 'sender'); comment.body = input.body; comment.mentions = []; agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.delete('/v1/agreements/:agreementId/comments/:commentId', async (context) => {
    const user = currentUser(context); const agreement = currentAgreement(context); const index = agreement.documentComments.findIndex((item) => item.id === context.req.param('commentId')); const comment = agreement.documentComments[index];
    if (!comment || comment.status !== 'open') throw new Error('Removable comment not found.'); assertDraftOwner(agreement, comment.reviewRound, comment.authorId, user.id, 'sender'); agreement.documentComments.splice(index, 1); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/suggestions/:suggestionId/messages', async (context) => {
    const input = AddThreadMessageSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context); const suggestion = agreement.suggestions.find((item) => item.id === context.req.param('suggestionId'));
    if (!suggestion) throw new Error('Redline thread not found.'); assertActiveReviewSide(agreement, 'sender'); suggestion.messages.push({ id: `msg_${randomUUID()}`, authorId: user.id, authorName: user.name, body: input.body, mentions: [], createdAt: isoNow() }); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/suggestions/:suggestionId/resolve', async (context) => {
    const input = ResolveSuggestionSchema.parse(await context.req.json());
    const agreement = currentAgreement(context);
    if (agreement.status !== 'in_review') throw new Error('Suggestions can only be resolved while an agreement is in review.');
    if (agreement.createdByParticipantId && agreement.reviewAssignedTo !== 'sender') throw new Error('Wait for the counterparty to return its review before resolving redlines.');
    const suggestion = agreement.suggestions.find((item) => item.id === context.req.param('suggestionId'));
    if (!suggestion) return context.json({ error: 'not_found', message: 'Suggestion not found.' }, 404);
    await resolveSuggestionDecision(repository, agreement, suggestion, input.resolution);
    await emitAgreementEvent(repository, 'agreement.suggestion.resolved', agreement);
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/comments/:commentId/resolve', async (context) => {
    const agreement = currentAgreement(context); const comment = agreement.documentComments.find((item) => item.id === context.req.param('commentId'));
    if (!comment) throw new Error('Document comment not found.'); if (agreement.reviewAssignedTo !== 'sender') throw new Error('Wait for the review to return before resolving feedback.'); comment.status = 'resolved'; comment.resolvedAt = isoNow(); agreement.updatedAt = isoNow(); await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/send-for-signature', async (context) => {
    const agreement = currentAgreement(context);
    await assertCanOpenSigning(repository, agreement);
    if (['draft', 'in_review'].includes(agreement.status)) openSigningRevision(agreement);
    else if (!['out_for_signature', 'partially_signed'].includes(agreement.status)) throw new Error('This agreement cannot request signatures in its current state.');
    await prepareSigningDocument(repository, agreement);
    agreement.signatureNotificationsSentAt = isoNow();
    await emitAgreementEvent(repository, 'agreement.ready_for_signature', agreement);
    await ensureSigningSnapshot(repository, agreement);
    await notifyParticipants(repository, agreement, { type: 'signature.requested', actorName: currentUser(context).name, actorAccountId: currentUser(context).id, recipientParticipantIds: unsignedSignatoryRecipients(agreement), title: `Signature requested: ${agreement.title}`, body: 'Review is complete. The final revision is ready for signature; required signatories may sign in any order.' });
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/void', async (context) => {
    const { reason } = CloseAgreementSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context); const wasDraft = agreement.status === 'draft';
    const self = ownSigner(agreement, user);
    const signed = closeAgreement(agreement, { status: 'voided', side: 'sender', actorId: self?.id ?? user.id, byName: user.name, reason });
    await emitAgreementEvent(repository, 'agreement.voided', agreement);
    if (!wasDraft) await notifyParticipants(repository, agreement, { type: 'agreement.voided', actorName: user.name, actorAccountId: user.id, recipientParticipantIds: involvedRecipients(agreement), recipientAccountIds: await ownerRecipients(repository, agreement), title: `Cancelled: ${agreement.title}`, body: `${user.name} cancelled this agreement. You don't need to do anything.${reason ? ` Reason: ${reason}` : ''}${voidedSignatures(signed.length)}` });
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/reopen', async (context) => {
    ReopenReviewSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context); const self = ownSigner(agreement, user);
    const signing = ['ready_for_signature', 'out_for_signature', 'partially_signed'].includes(agreement.status);
    if (!signing && !(agreement.status === 'in_review' && agreement.reviewAssignedTo === 'counterparty')) throw new Error('Only an agreement you have sent, and that is not fully signed, can be taken back.');
    // Their unsent work is private, so taking the review back would either expose it or throw it away.
    if (!signing && [...agreement.suggestions, ...agreement.documentComments].some((item) => item.status === 'open' && item.reviewRound === agreement.reviewRound)) throw new Error('The other side has started its review. Ask them to send it back, or cancel the agreement.');
    const signed = signing ? reopenForReview(agreement, self?.id ?? user.id) : []; assignReview(agreement, 'sender', user.name, 'Taken back to correct the agreement.');
    await emitAgreementEvent(repository, signing ? 'agreement.signature_invalidated' : 'agreement.sent_for_review', agreement);
    await notifyParticipants(repository, agreement, { type: 'signature.invalidated', actorName: user.name, actorAccountId: user.id, recipientParticipantIds: involvedRecipients(agreement), recipientAccountIds: await ownerRecipients(repository, agreement), title: `Taken back for a correction: ${agreement.title}`, body: `${user.name} took this agreement back to correct it. We'll email you when it is ready for you again.${voidedSignatures(signed.length)}` });
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/prepare-for-signature', async (context) => {
    const agreement = currentAgreement(context); await assertCanOpenSigning(repository, agreement); openSigningRevision(agreement); await prepareSigningDocument(repository, agreement); await repository.saveAgreement(agreement); await ensureSigningSnapshot(repository, agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/parties/:partyId/accept-entity', async (context) => {
    const agreement = currentAgreement(context);
    const party = agreement.parties.find((item) => item.id === context.req.param('partyId'));
    if (!party?.entity.proposedDetails) throw new Error('There are no proposed entity details to accept.');
    if (!['draft', 'in_review', 'ready_for_signature'].includes(agreement.status)) throw new Error('Company details cannot change once signing has started.');
    Object.assign(party.entity, party.entity.proposedDetails);
    party.entity.proposedDetails = null; party.entity.verificationStatus = 'confirmed'; agreement.updatedAt = isoNow(); materializePartyVariables(agreement);
    await repository.saveAgreement(agreement); return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/sign/passkey', async (context) => {
    const user = currentUser(context); const agreement = currentAgreement(context);
    const participant = ownSigner(agreement, user); if (!participant) throw new Error('You are not a signatory on this agreement.');
    return context.json(await createSigningPrompt(repository, { agreement, participant, user }));
  });

  app.post('/v1/agreements/:agreementId/sign', async (context) => {
    if (config.SIGNING_MODE === 'disabled') return context.json({ error: 'signing_unavailable', message: 'Electronic signing is not configured for this deployment.' }, 503);
    const input = SignAgreementSchema.parse(await context.req.json());
    const user = currentUser(context);
    const agreement = currentAgreement(context);
    if (!['out_for_signature', 'partially_signed'].includes(agreement.status)) throw new Error('This agreement is not open for signature.');
    const participant = agreement.participants.find((item) => item.id === input.participantId && item.role === 'signatory');
    if (!participant) throw new Error('The subject is not a signatory on this agreement.');
    if (participant.id !== ownSigner(agreement, user)?.id) throw new Error('You were not chosen to sign this contract for your company.');
    if (participant.status === 'signed') throw new Error('This participant has already signed.');
    assertSignedText(agreement, input.contentSha256); await assertApprovedToSign(repository, agreement);
    const confirmed = await confirmSigner(repository, { agreement, participant, user, proof: input.passkey }); if (confirmed.refusal) return context.json(confirmed.refusal, 403);
    assertAgreementPrintable(agreement, input.signature?.typedName);
    await ensureSigningSnapshot(repository, agreement);
    participant.status = 'signed';
    participant.signedAt = isoNow();
    participant.signature = { ...await signingProvider().sign({ agreement, participant, ...(input.signature ? { signature: input.signature } : {}), authenticationMethod: confirmed.passkey ? 'passkey' : user.authProvider === 'dev' ? 'development' : user.strongSignIn ? 'oidc_mfa' : 'oidc', signedAt: participant.signedAt }), authenticationIssuer: user.authIssuer, authenticationSubject: user.authSubjectId, authenticationTime: confirmed.passkey ? isoNow() : null };
    agreement.updatedAt = isoNow();
    if (isExecutionComplete(agreement)) {
      transition(agreement, 'executed');
      agreement.executedAt = isoNow();
      agreement.parties.forEach((party) => { party.status = 'executed'; });
    } else if (agreement.status === 'out_for_signature') {
      if (participant.partyId && isPartySignatureComplete(agreement, participant.partyId)) agreement.parties.find((party) => party.id === participant.partyId)!.status = 'executed';
      transition(agreement, 'partially_signed');
    }
    const releaseSignatureRequests = agreement.status !== 'executed' && !agreement.signatureNotificationsSentAt; if (releaseSignatureRequests) agreement.signatureNotificationsSentAt = isoNow();
    await emitAgreementEvent(repository, agreement.status === 'executed' ? 'agreement.executed' : 'agreement.partially_signed', agreement);
    if (agreement.status === 'executed') await ensureCompletionManifest(repository, agreement);
    await notifySigned(repository, agreement, participant, { requested: releaseSignatureRequests, bySender: true });
    return context.json(agreement);
  });

  registerPlatformRoutes(app, repository, { now: isoNow, transition, conditionByPerson: conditionResultByPerson });

  app.onError((error, context) => {
    if (error instanceof ZodError) {
      return context.json({ error: 'validation_error', message: 'The request did not match the API contract.', issues: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`) }, 400);
    }
    if (error instanceof ContractChangedError) return context.json({ error: 'agreement_changed', message: error.message }, 409);
    console.error(error);
    return context.json({ error: 'request_failed', message: error instanceof Error ? error.message : 'Unexpected error.' }, 409);
  });

  return app;
}

/** Party details are filled in again on every read, so losing to someone else's save does no harm. */
async function saveMaterialized(repository: Repository, agreement: Agreement): Promise<boolean> {
  if (!materializePartyVariables(agreement)) return false;
  try { await repository.saveAgreement(agreement); return true; } catch (error) { if (error instanceof ContractChangedError) return false; throw error; }
}

export async function migrateTenantAgreements(repository: Repository, tenantId: string): Promise<number> {
  const agreements = await repository.listAgreements(tenantId); let updated = 0;
  for (const agreement of agreements) if (await saveMaterialized(repository, agreement)) updated++;
  return updated;
}

async function requiredAgreement(repository: Repository, tenantId: string, id: string): Promise<Agreement> {
  const agreement = await repository.getAgreement(tenantId, id);
  if (!agreement) throw new Error('Agreement not found.');
  const parsed = AgreementSchema.parse(agreement); materializePartyVariables(parsed); return parsed;
}

function conditionResultByPerson(agreements: Agreement[], personId: string, condition: { kind: 'subject_signed' | 'agreement_executed'; templateKey: string; minimumVersion: number }) {
  const candidates = agreements.filter((agreement) => agreement.templateKey === condition.templateKey && agreement.templateVersion >= condition.minimumVersion && agreement.participants.some((participant) => participant.personId === personId)).sort((a, b) => b.templateVersion - a.templateVersion || b.updatedAt.localeCompare(a.updatedAt));
  const matching = candidates.find((agreement) => condition.kind === 'agreement_executed' ? agreement.status === 'executed' : agreement.participants.some((participant) => participant.personId === personId && participant.status === 'signed' && participant.signature?.signedContentSha256 === agreement.contentSha256));
  const agreement = matching ?? candidates[0];
  const participant = agreement?.participants.find((item) => item.personId === personId);
  return { kind: condition.kind, templateKey: condition.templateKey, minimumVersion: condition.minimumVersion, met: Boolean(matching), ...(agreement ? { status: agreement.status, agreementId: agreement.id, templateVersion: agreement.templateVersion, signedAt: participant?.signedAt ?? null, executedAt: agreement.executedAt } : {}) };
}

async function notifySigned(repository: Repository, agreement: Agreement, signer: Agreement['participants'][number], { requested, bySender }: { requested: boolean; bySender: boolean }): Promise<void> {
  const from = { actorName: signer.name, actorParticipantId: signer.id }; const owner = await ownerRecipients(repository, agreement);
  if (agreement.status === 'executed') {
    await notifyParticipants(repository, agreement, { ...from, type: 'agreement.executed', recipientParticipantIds: agreement.participants.map((item) => item.id), recipientAccountIds: owner, title: `Agreement executed: ${agreement.title}`, body: 'Every required signature has been collected.' });
    return;
  }
  const waiting = companySignersOf(agreement).filter((item) => item.status !== 'signed' && item.id !== signer.id);
  if (bySender) await notifyParticipants(repository, agreement, { ...from, type: requested ? 'signature.requested' : 'signature.completed', recipientParticipantIds: unsignedSignatoryRecipients(agreement, signer.id), title: requested ? `Signature requested: ${agreement.title}` : `${signer.name} signed ${agreement.title}`, body: requested ? `${signer.name} signed the final revision. Your signature is now requested.` : 'Their signature is complete. Other required signatories may sign now.' });
  else await notifyParticipants(repository, agreement, { ...from, type: requested ? 'signature.requested' : 'signature.completed', recipientParticipantIds: waiting.map((item) => item.id), title: `Your signature is required: ${agreement.title}`, body: `${signer.name} signed. You can add your signature at any time while the remaining signatures are collected.` });
  await notifyParticipants(repository, agreement, { ...from, type: 'signature.completed', recipientAccountIds: owner.filter((id) => !waiting.some((item) => item.personId === id)), title: `${signer.name} signed ${agreement.title}`, body: `${signer.name} signed. Other required signatures are still outstanding.` });
}

async function createAndSendInvitation(repository: Repository, agreement: Agreement, participantId: string, inviterName: string) {
  const participant = agreement.participants.find((item) => item.id === participantId);
  if (!participant) throw new Error('Participant not found.');
  assertAgreementOpen(agreement);
  await assertEmailReady(repository);
  const first = participant.status === 'not_invited'; if (first) participant.status = 'invited';
  // Once it is out for signature, a new link changes nothing else about the agreement.
  if (agreement.status === 'in_review') { agreement.updatedAt = isoNow(); await emitAgreementEvent(repository, 'agreement.sent_for_review', agreement); } else if (first) await repository.saveAgreement(agreement);
  const sent = (await sendParticipantInvitation(repository, agreement, participant, inviterName))!;
  return { ...publicInvitation(sent.invitation), emailStatus: sent.emailStatus };
}

async function issueAccessChallenge(repository: Repository, access: import('@bytecrunch/contracts-domain').AgreementAccess, email: string, name: string, agreementTitle: string, entityId: string) {
  const { token, tokenHash } = createInvitationToken();
  const challenge = AccessChallengeSchema.parse({ id: `challenge_${randomUUID()}`, accountId: access.accountId, agreementAccessId: access.id, tokenHash, status: 'pending', expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), createdAt: isoNow(), acceptedAt: null });
  await repository.createAccessChallenge(challenge);
  const accessUrl = `${config.WEB_URL}/invite?accessToken=${encodeURIComponent(token)}`;
  await sendQueued(repository, { kind: 'access', subjectId: challenge.id, expiresAt: challenge.expiresAt, input: { entityId, email, name, agreementTitle, accessUrl } });
  return accessUrl;
}

function publicInvitation(invitation: import('@bytecrunch/contracts-domain').Invitation) {
  const { tokenHash: _, ...safe } = invitation;
  return safe;
}

function publicEntityMemberInvitation(invitation: import('@bytecrunch/contracts-domain').EntityMemberInvitation) {
  const { tokenHash: _, signInAccount: __, ...safe } = invitation; return safe;
}

function publicPasskey(credential: import('@bytecrunch/contracts-domain').PasskeyCredential) { const { publicKey: _, ...safe } = credential; return safe; }

function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@'); return `${local.slice(0, 2)}${local.length > 2 ? '•••' : ''}@${domain}`;
}

async function assertAnotherAdministrator(repository: Repository, membership: import('@bytecrunch/contracts-domain').EntityMembership) {
  const administrators = (await repository.listEntityMembers(membership.entityId)).filter((item) => item.id !== membership.id && item.status === 'active' && item.roles.includes('administrator'));
  if (administrators.length === 0) throw new Error('Assign another administrator before removing the final administrator role.');
}

async function buildPersonalInbox(repository: Repository, accountId: string, email: string, accessOnly: boolean): Promise<RecipientInboxItem[]> {
  const accesses = await repository.listAgreementAccesses(accountId); const accessByAssignment = new Map(accesses.map((access) => [`${access.tenantId}:${access.agreementId}:${access.participantId}`, access]));
  const candidates: Array<{ tenantId: string; agreement: Agreement; participant: Agreement['participants'][number]; accessId?: string }> = [];
  for (const access of accesses) { const agreement = await repository.getAgreement(access.tenantId, access.agreementId); const participant = agreement?.participants.find((item) => item.id === access.participantId); if (agreement && participant) candidates.push({ tenantId: access.tenantId, agreement, participant, accessId: access.id }); }
  const memberships = accessOnly ? [] : (await repository.listEntityMemberships(accountId)).filter((item) => item.status === 'active' && item.permissions.includes('agreements.read'));
  const own: Array<{ tenantId: string; agreement: Agreement; approverName?: string }> = [];
  for (const { entityId, permissions } of memberships) for (const agreement of await repository.listAgreements(entityId)) {
    if (!canReadContract(agreement, { accountId, permissions })) continue;
    const mine = agreement.participants.filter((item) => item.personId === accountId || item.email.toLowerCase() === email.toLowerCase());
    const asked = approvalStateOf(agreement) === 'pending' && !['executed', 'declined', 'voided', 'expired'].includes(agreement.status) ? currentApproval(agreement)!.approvers.find((item) => item.accountId === accountId && !item.decision) : undefined;
    if (asked) own.push({ tenantId: entityId, agreement, approverName: asked.name });
    else if (mine.length === 0 && ownerAccountIdOf(agreement) === accountId) own.push({ tenantId: entityId, agreement });
    for (const participant of mine) {
      const key = `${entityId}:${agreement.id}:${participant.id}`; if (!candidates.some((item) => `${item.tenantId}:${item.agreement.id}:${item.participant.id}` === key)) candidates.push({ tenantId: entityId, agreement, participant, ...(accessByAssignment.get(key) ? { accessId: accessByAssignment.get(key)!.id } : {}) });
    }
  }
  const entityName = async (tenantId: string) => (await repository.getCustomerEntity(tenantId))?.legalName ?? tenantId;
  const items = await Promise.all(candidates.map(async ({ tenantId, agreement, participant, accessId }) => {
    const counterparty = agreement.parties.find((party) => party.role === 'counterparty'); const participantIsCounterparty = participant.partyId === counterparty?.id;
    const action: RecipientInboxItem['action'] = isAgreementClosed(agreement) ? 'complete'
      : ['out_for_signature', 'partially_signed'].includes(agreement.status) && participant.role === 'signatory' && participant.status !== 'signed' ? 'sign'
      : agreement.status === 'in_review' && agreement.reviewAssignedTo === 'counterparty' && participantIsCounterparty ? 'review'
      : 'waiting';
    return RecipientInboxItemSchema.parse({ accessId: accessId ?? `entity:${tenantId}:${agreement.id}`, tenantId, entityName: await entityName(tenantId), agreementId: agreement.id, title: agreement.title, agreementStatus: agreement.status, participantId: participant.id, participantName: participant.name, participantRole: participant.role, participantStatus: participant.status, action, updatedAt: agreement.updatedAt });
  }));
  // Work that comes from the company rather than from a place on the contract.
  for (const { tenantId, agreement, approverName } of own) {
    const waiting = items.findIndex((item) => item.agreementId === agreement.id && item.action === 'waiting' && item.accessId.startsWith('entity:')); if (approverName && waiting >= 0) items.splice(waiting, 1);
    items.push(RecipientInboxItemSchema.parse({ accessId: `entity:${tenantId}:${agreement.id}`, tenantId, entityName: await entityName(tenantId), agreementId: agreement.id, title: agreement.title, agreementStatus: agreement.status, participantId: `${approverName ? 'approval' : 'owner'}:${agreement.id}`, participantName: approverName ?? (await repository.getAccount(accountId))?.displayName ?? email, participantRole: approverName ? 'reviewer' : 'owner', participantStatus: 'reviewed', action: approverName ? 'approve' : ['executed', 'declined', 'voided', 'expired'].includes(agreement.status) ? 'complete' : 'waiting', updatedAt: agreement.updatedAt }));
  }
  return items.sort((left, right) => { const priority = { sign: 0, approve: 1, review: 2, waiting: 3, complete: 4 }; return priority[left.action] - priority[right.action] || right.updatedAt.localeCompare(left.updatedAt); });
}

async function externalView(repository: Repository, session: { tenantId: string; agreementId: string; participantId: string; accountId?: string }) {
  if (session.accountId) {
    const access = await repository.findAgreementAccess(session.accountId, session.agreementId, session.participantId);
    if (!access || access.status !== 'active') throw new Error('Access to this agreement has been revoked.');
  }
  const agreement = await requiredAgreement(repository, session.tenantId, session.agreementId);
  const participant = agreement.participants.find((item) => item.id === session.participantId);
  if (!participant) throw new Error('Participant not found.');
  const party = agreement.parties.find((item) => item.id === participant.partyId) ?? null;
  const template = (await repository.listTemplates(session.tenantId)).find((item) => item.key === agreement.templateKey && item.version === agreement.templateVersion);
  const requiredEntityFields = requiredEntityFieldsForTemplate(template?.content ?? agreement.content, party?.role ?? 'counterparty');
  const entity = await repository.getCustomerEntity(session.tenantId);
  return { agreement: agreementForReviewSide(agreement, 'counterparty'), participant, party, requiredEntityFields, branding: entity?.branding ?? null };
}

function agreementForReviewSide(agreement: Agreement, viewerSide: 'sender' | 'counterparty'): Agreement {
  if (viewerSide === 'counterparty') agreement = { ...agreement, documentDraft: null, fieldsDraft: null, keyDates: null, ownerAccountId: null, access: { visibility: 'company', accountIds: [] }, approvals: [] };
  if (agreement.status !== 'in_review' || agreement.reviewAssignedTo === viewerSide) return agreement;
  const visible = AgreementSchema.parse(agreement);
  const hiddenSuggestionIds = new Set(visible.suggestions.filter((item) => item.reviewRound === visible.reviewRound).map((item) => item.id));
  visible.suggestions = visible.suggestions.filter((item) => !hiddenSuggestionIds.has(item.id));
  for (const suggestion of visible.suggestions) {
    if (suggestion.status === 'countered' && suggestion.counteredBySuggestionId && hiddenSuggestionIds.has(suggestion.counteredBySuggestionId)) {
      suggestion.status = 'open'; suggestion.counteredBySuggestionId = null; suggestion.resolvedAt = null;
    }
  }
  visible.documentComments = visible.documentComments.filter((item) => item.reviewRound !== visible.reviewRound);
  return visible;
}
