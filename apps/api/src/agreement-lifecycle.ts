import { canTransition, type Agreement, type AgreementStatus, type InvalidationReason, type Participant } from '@bytecrunch/contracts-domain';

const isoNow = () => new Date().toISOString();

export function transition(agreement: Agreement, status: AgreementStatus): void {
  if (!canTransition(agreement.status, status)) {
    throw new Error(`Agreement cannot transition from '${agreement.status}' to '${status}'.`);
  }
  agreement.status = status;
  agreement.updatedAt = isoNow();
}

export function isAgreementClosed(agreement: Agreement): boolean { return ['executed', 'declined', 'voided', 'expired'].includes(agreement.status); }
/** A closed agreement is evidence: the names and people in it must stay as they were signed. */
export function assertAgreementOpen(agreement: Agreement): void { if (isAgreementClosed(agreement)) throw new Error('This agreement is closed and can no longer be changed.'); }

/**
 * Takes an agreement out of signing. Signatures given so far move to the invalidated history, where they stay as evidence.
 * Returns the people whose signatures no longer count.
 */
function endSigning(agreement: Agreement, actorId: string, reason: InvalidationReason): Participant[] {
  const invalidatedAt = isoNow(); const signed = agreement.participants.filter((item) => item.signature);
  if (agreement.signingEnvelope) { agreement.signingEnvelope.status = 'invalidated'; agreement.signingEnvelope.invalidatedAt = invalidatedAt; }
  for (const signer of signed) {
    agreement.invalidatedSignatures.push({ participantId: signer.id, participantName: signer.name, signature: signer.signature!, invalidatedAt, invalidatedByParticipantId: actorId, reason });
    signer.signature = null; signer.signedAt = null; signer.status = 'reviewed';
  }
  agreement.executedAt = null; agreement.signatureNotificationsSentAt = null;
  return signed;
}

/** Puts an agreement that is out for signature back into review. The caller then assigns the review to a side. */
export function reopenForReview(agreement: Agreement, actorId: string): Participant[] {
  transition(agreement, 'in_review');
  agreement.parties.forEach((party) => { party.status = party.role === 'counterparty' ? 'reviewing' : 'ready'; });
  return endSigning(agreement, actorId, 'review_reopened');
}

/** Ends an agreement that will not be signed. */
export function closeAgreement(agreement: Agreement, input: { status: 'voided' | 'declined'; side: 'sender' | 'counterparty'; actorId: string; byName: string; reason?: string | undefined }): Participant[] {
  if (agreement.status === 'executed') throw new Error('Everyone has signed this agreement, so it can no longer be cancelled here. End it the way the agreement itself says.');
  assertAgreementOpen(agreement); transition(agreement, input.status);
  agreement.closure = { side: input.side, byName: input.byName, reason: input.reason || null, at: isoNow() };
  return endSigning(agreement, input.actorId, input.status === 'voided' ? 'agreement_voided' : 'agreement_declined');
}
