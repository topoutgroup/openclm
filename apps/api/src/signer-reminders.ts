import { createHash } from 'node:crypto';
import { NotificationOutboxSchema, NotificationSchema, approvalBlock, companySignersOf, ownerAccountIdOf, type Agreement, type CustomerEntity, type Participant } from '@bytecrunch/contracts-domain';
import { config } from './config.js';
import { sendParticipantInvitation } from './participant-invitations.js';
import type { Repository } from './repository.js';

const DAY_MS = 86_400_000;
/** After the last reminder, how late one may still go out. It keeps agreements left open long ago quiet. */
const LATE_DAYS = 7;

const isOwn = (agreement: Agreement, participant: Participant) => companySignersOf(agreement).some((item) => item.id === participant.id);

const waitingFor = (agreement: Agreement, entity: CustomerEntity) => agreement.participants.filter((item) => item.role === 'signatory' && item.required && item.status !== 'signed'
  // Someone who was never invited hears from the sender first, and people from a connected app sign in there.
  // The company's own signers cannot sign until it has approved the contract.
  && (isOwn(agreement, item) ? (item.id === agreement.createdByParticipantId || !item.externalPrincipalId && !item.externalSubjectId) && !approvalBlock(agreement, entity.contractRules) : (item.status !== 'not_invited' && !item.externalPrincipalId && !item.externalSubjectId)));

async function hasAccess(repository: Repository, agreement: Agreement, participant: Participant): Promise<boolean> {
  const account = await repository.findAccountByEmail(participant.email);
  return Boolean(account && (await repository.findAgreementAccess(account.id, agreement.id, participant.id))?.status === 'active');
}

async function remind(repository: Repository, entity: CustomerEntity, agreement: Agreement, participant: Participant, key: string): Promise<boolean> {
  const own = isOwn(agreement, participant);
  const owner = ownerAccountIdOf(agreement);
  const sender = (owner && (await repository.getAccount(owner))?.displayName) || entity.legalName;
  // They never opened their invitation, and its link may have expired, so the reminder brings a new one.
  if (!own && !(await hasAccess(repository, agreement, participant))) return sendParticipantInvitation(repository, agreement, participant, sender, `email_remind_${key}`).then(Boolean);
  if (!participant.personId) return false;
  // Someone who left the company no longer hears about its contracts.
  if (own && !(await repository.listEntityMemberships(participant.personId)).some((item) => item.entityId === entity.id && item.status === 'active')) return false;
  const createdAt = new Date().toISOString();
  const text = { title: `Reminder: ${agreement.title} is waiting for your signature`, body: own ? 'You have not signed this agreement yet.' : `${sender} from ${entity.legalName} is waiting for you to sign “${agreement.title}”.` };
  const notification = NotificationSchema.parse({ ...text, title: text.title.slice(0, 240), id: `note_remind_${key}`, tenantId: entity.id, recipientPersonId: participant.personId, recipientEmail: participant.email, type: 'signature.reminder', agreementId: agreement.id, threadId: null, actorName: 'Signature reminder', readAt: null, createdAt });
  const outbox = NotificationOutboxSchema.parse({
    id: `out_remind_${key}`, tenantId: entity.id, notificationId: notification.id, recipientEmail: participant.email, subject: notification.title, body: text.body,
    actionUrl: own ? `${config.WEB_URL}/?company=${encodeURIComponent(entity.id)}&agreement=${encodeURIComponent(agreement.id)}` : `${config.WEB_URL}/inbox`,
    status: 'pending', attempts: 0, nextAttemptAt: createdAt, lastError: null, createdAt, deliveredAt: null,
  });
  return repository.createNotification(notification, outbox);
}

/**
 * Reminds people who have not signed. The id of a reminder follows from the agreement, its revision, when signatures
 * were requested, the person and the step, so running this again, or on two servers at once, never sends one twice.
 */
export async function queueSignerReminders(repository: Repository, at = Date.now()): Promise<number> {
  let queued = 0;
  for (const entity of await repository.listCustomerEntities()) {
    const { daysAfter } = entity.signerReminders;
    if (!daysAfter.length) continue;
    try {
      for (const agreement of await repository.listAgreementsAwaitingSignature(entity.id)) {
        const requestedAt = agreement.signatureNotificationsSentAt ?? agreement.updatedAt;
        const waited = (at - Date.parse(requestedAt)) / DAY_MS;
        // Only the latest step that was reached, so nobody gets several at once.
        const step = Math.max(...daysAfter.filter((days) => waited >= days));
        if (!Number.isFinite(step) || waited > Math.max(...daysAfter) + LATE_DAYS) continue;
        for (const participant of waitingFor(agreement, entity)) {
          const key = createHash('sha256').update(JSON.stringify([agreement.id, agreement.revision, requestedAt, participant.id, step])).digest('hex').slice(0, 40);
          try { if (await remind(repository, entity, agreement, participant, key)) queued += 1; }
          catch (error) { console.error(`A signature reminder failed for ${agreement.id}`, error); }
        }
      }
    } catch (error) { console.error(`Signature reminders failed for ${entity.id}`, error); }
  }
  return queued;
}
