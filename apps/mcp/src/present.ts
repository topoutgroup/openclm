import type { Agreement } from './types.js';

/** The company-side signatory linked to this account, if there is one. */
export function ownSigner(agreement: Agreement, accountId: string) {
  const sender = agreement.parties.find((party) => party.role === 'sender');
  return agreement.participants.find((item) => item.role === 'signatory' && item.personId === accountId && (item.id === agreement.createdByParticipantId || (sender && item.partyId === sender.id)));
}

export function summarizeAgreement(agreement: Agreement) {
  return {
    id: agreement.id,
    title: agreement.title,
    status: agreement.status,
    reviewAssignedTo: agreement.reviewAssignedTo,
    counterparty: agreement.parties.filter((party) => party.role === 'counterparty').map((party) => party.entity.legalName).join(', ')
      || agreement.participants.filter((item) => item.id !== agreement.createdByParticipantId).map((item) => item.name).join(', '),
    openRedlines: agreement.suggestions.filter((item) => item.status === 'open').length,
    openComments: agreement.documentComments.filter((item) => item.status === 'open').length,
    signed: agreement.participants.filter((item) => item.role === 'signatory' && item.status === 'signed').length,
    signatories: agreement.participants.filter((item) => item.role === 'signatory').length,
    updatedAt: agreement.updatedAt,
  };
}

const CONTENT_PAGE = 40_000;

export function describeAgreement(agreement: Agreement, webUrl: string, contentOffset = 0, accountId?: string) {
  const { content, ...rest } = agreement;
  const you = accountId ? ownSigner(agreement, accountId) : undefined;
  const end = Math.min(content.length, contentOffset + CONTENT_PAGE);
  return {
    ...summarizeAgreement(agreement),
    format: rest.document ? 'word' : 'text',
    revision: rest.revision,
    templateKey: rest.templateKey,
    templateVersion: rest.templateVersion,
    executedAt: rest.executedAt,
    keyDates: rest.keyDates,
    verificationCode: rest.verificationCode,
    webUrl: `${webUrl}/agreements/${agreement.id}`,
    parties: rest.parties.map((party) => ({
      id: party.id, role: party.role, status: party.status, legalName: party.entity.legalName,
      businessAddress: party.entity.businessAddress ?? null, detailsConfirmed: party.entity.verificationStatus === 'confirmed', proposedDetails: party.entity.proposedDetails ?? null,
    })),
    participants: rest.participants.map((item) => ({
      id: item.id, name: item.name, email: item.email, role: item.role, status: item.status, required: item.required,
      partyId: item.partyId, signedAt: item.signedAt, isYou: item.id === you?.id,
    })),
    redlines: rest.suggestions.map((item) => ({
      id: item.id, status: item.status, originalText: item.originalText, replacementText: item.replacementText, comment: item.comment,
      author: item.authorSubjectId, reviewRound: item.reviewRound, inResponseTo: item.inResponseToSuggestionIds,
      replies: item.messages.map((message) => ({ author: message.authorName, body: message.body, at: message.createdAt })),
    })),
    comments: rest.documentComments.map((item) => ({
      id: item.id, status: item.status, author: item.authorName, body: item.body,
      replies: item.messages.map((message) => ({ author: message.authorName, body: message.body, at: message.createdAt })),
    })),
    content: content.slice(contentOffset, end),
    contentLength: content.length,
    ...(end < content.length ? { nextContentOffset: end } : {}),
  };
}

/** The template's own details, in the order they appear. */
export function customFields(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{custom\.([a-z0-9_]{1,80})\}\}/g)].map((match) => match[1]!))];
}

/** For the sender's side only: who looks after the agreement, who can open it, and where its internal approval stands. */
export function describeInternals(agreement: Agreement, accountId: string) {
  const current = agreement.approvals?.filter((item) => !item.withdrawnAt).at(-1);
  const owner = agreement.ownerAccountId ?? agreement.participants.find((item) => item.id === agreement.createdByParticipantId)?.personId;
  const outdated = Boolean(current && (current.contentSha256 !== agreement.contentSha256 || agreement.documentDraft || agreement.fieldsDraft));
  return {
    youAreOwner: owner === accountId,
    visibleTo: agreement.access?.visibility === 'restricted' ? 'chosen people' : 'everyone in the company who can read contracts',
    approval: current ? {
      state: outdated ? 'outdated' : current.approvers.some((item) => item.decision === 'changes_requested') ? 'changes_requested' : current.approvers.every((item) => item.decision === 'approved') ? 'approved' : 'pending',
      requestedBy: current.requestedBy.name, requestedAt: current.requestedAt,
      approvers: current.approvers.map(({ name, decision, note, decidedAt }) => ({ name, decision, note, decidedAt })),
    } : null,
  };
}

/** For the sender's side only: adds the values behind the text and changes the other side has not been sent. */
export function describeOwnAgreement(agreement: Agreement, webUrl: string, accountId: string, contentOffset = 0) {
  const fields = agreement.fieldsDraft ?? agreement.fields ?? {};
  const document = agreement.documentDraft ?? agreement.document;
  return {
    ...describeAgreement(agreement, webUrl, contentOffset, accountId),
    ...describeInternals(agreement, accountId),
    fields,
    ...(document ? { missingFields: customFields(document.text).filter((key) => !fields[key]?.trim()) } : {}),
    unsentDocumentChanges: Boolean(agreement.documentDraft || agreement.fieldsDraft),
  };
}

/** Character offset of the nth (1-based) occurrence of a passage, so a redline lands where intended. */
export function locate(content: string, text: string, occurrence: number | undefined): { start: number; end: number } {
  const starts: number[] = [];
  for (let at = content.indexOf(text); at !== -1; at = content.indexOf(text, at + 1)) starts.push(at);
  if (starts.length === 0) throw new Error('That text is not in the agreement. Copy it exactly from get_agreement, including punctuation and line breaks.');
  if (occurrence === undefined && starts.length > 1) throw new Error(`That text appears ${starts.length} times. Pass "occurrence" (1-${starts.length}) or quote a longer, unique passage.`);
  const start = starts[(occurrence ?? 1) - 1];
  if (start === undefined) throw new Error(`There are only ${starts.length} occurrences of that text.`);
  return { start, end: start + text.length };
}
