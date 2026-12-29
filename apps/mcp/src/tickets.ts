import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Agreement } from './types.js';

/**
 * Proof that an action came from a view a person was looking at. It is handed to the view in the
 * tool result's `_meta`, which hosts do not put in the model's context, and it is tied to the exact
 * state of the agreement that was on screen.
 */
const LIFETIME_MS = 30 * 60 * 1000;

export function fingerprint(agreement: Agreement): string {
  return createHash('sha256').update(JSON.stringify([
    agreement.id, agreement.status, agreement.revision, agreement.contentSha256, agreement.reviewRound, agreement.reviewAssignedTo,
    agreement.suggestions.filter((item) => item.status === 'open').map((item) => [item.id, item.originalText, item.replacementText, item.comment, item.messages.length]),
    agreement.documentComments.filter((item) => item.status === 'open').map((item) => [item.id, item.body, item.messages.length]),
    agreement.participants.map((item) => [item.id, item.email, item.role, item.status]),
    agreement.parties.map((item) => [item.id, item.entity.legalName, item.entity.businessAddress ?? null, item.entity.proposedDetails ?? null, item.entity.verificationStatus ?? null]),
  ])).digest('base64url');
}

export class Tickets {
  constructor(private readonly secret: string, private readonly now: () => number = Date.now) {}

  private sign(payload: string): string { return createHmac('sha256', this.secret).update(payload).digest('base64url'); }

  issue(subject: string, entity: string, agreement: Agreement): string {
    const payload = Buffer.from(JSON.stringify({ s: subject, e: entity, a: agreement.id, h: fingerprint(agreement), x: this.now() + LIFETIME_MS })).toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  verify(ticket: string, subject: string, entity: string, agreement: Agreement): void {
    const [payload = '', signature = ''] = ticket.split('.');
    const expected = Buffer.from(this.sign(payload));
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('This action must be confirmed from the agreement view. Open the agreement again and use its button.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { s: string; e: string; a: string; h: string; x: number };
    if (claims.s !== subject || claims.e !== entity || claims.a !== agreement.id) throw new Error('This confirmation belongs to a different user or agreement.');
    if (claims.x < this.now()) throw new Error('This view has expired. Reload the agreement and try again.');
    if (claims.h !== fingerprint(agreement)) throw new Error('The agreement changed since you opened it. Reload, check the changes, then try again.');
  }
}
