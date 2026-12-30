import { randomUUID } from 'node:crypto';
import { NotificationOutboxSchema, NotificationSchema, senderPartyOf, type Agreement, type NotificationType } from '@bytecrunch/contracts-domain';
import { config } from './config.js';
import { sendNotificationEmail } from './email.js';
import type { Repository } from './repository.js';

const now = () => new Date().toISOString();

type NotificationInput = {
  type: NotificationType; actorName: string; title: string; body: string; threadId?: string | undefined;
  actorParticipantId?: string | undefined; actorAccountId?: string | undefined;
  recipientParticipantIds?: string[]; recipientAccountIds?: string[];
};

/** Tells people about an agreement, once each. Members of the owning company get a link into the app, everyone else to their invitation. */
export async function notifyParticipants(repository: Repository, agreement: Agreement, input: NotificationInput) {
  const senderPartyId = senderPartyOf(agreement)?.id; const members = new Set((await repository.listEntityMembers(agreement.tenantId)).filter((item) => item.status === 'active').map((item) => item.accountId));
  const actor = agreement.participants.find((item) => item.id === input.actorParticipantId); const actorIds = [actor?.personId, input.actorAccountId];
  const recipients = new Map<string, { personId: string; email: string; staff: boolean }>();
  const add = (personId: string, email: string, staff: boolean) => { const key = email.toLowerCase(); if (!actorIds.includes(personId) && !(staff && !members.has(personId)) && !recipients.has(key)) recipients.set(key, { personId, email, staff }); };
  for (const accountId of input.recipientAccountIds ?? []) { const account = await repository.getAccount(accountId); if (account) add(account.id, account.email, true); }
  for (const participant of agreement.participants) {
    if (!participant.personId || participant.id === input.actorParticipantId || !input.recipientParticipantIds?.includes(participant.id)) continue;
    add(participant.personId, participant.email, participant.id === agreement.createdByParticipantId || (senderPartyId !== undefined && participant.partyId === senderPartyId));
  }
  await Promise.all([...recipients.values()].map(async ({ personId, email, staff }) => {
    const notification = NotificationSchema.parse({ id: `note_${randomUUID()}`, tenantId: agreement.tenantId, recipientPersonId: personId, recipientEmail: email, type: input.type, title: input.title.slice(0, 240), body: input.body.slice(0, 2000), agreementId: agreement.id, threadId: input.threadId ?? null, actorName: input.actorName, readAt: null, createdAt: now() });
    const actionUrl = staff ? `${config.WEB_URL}/?agreement=${encodeURIComponent(agreement.id)}` : `${config.WEB_URL}/invite`;
    const outbox = NotificationOutboxSchema.parse({ tenantId: agreement.tenantId, id: `out_${randomUUID()}`, notificationId: notification.id, recipientEmail: email, subject: notification.title, body: notification.body, actionUrl, status: 'pending', attempts: 0, nextAttemptAt: now(), lastError: null, createdAt: now(), deliveredAt: null });
    await repository.createNotification(notification, outbox);
  }));
}

export function participantsForMentions(agreement: Agreement, mentions: Array<{ participantId: string }>): string[] {
  const allowed = new Set(agreement.participants.map((participant) => participant.id)); return [...new Set(mentions.map((mention) => mention.participantId).filter((id) => allowed.has(id)))];
}

export async function deliverNotificationOutbox(repository: Repository): Promise<number> {
  const items = await repository.claimPendingOutbox(25); let delivered = 0;
  for (const item of items) {
    try { await sendNotificationEmail(repository, { entityId: item.tenantId, email: item.recipientEmail, subject: item.subject, body: item.body, actionUrl: item.actionUrl }); item.status = 'delivered'; item.deliveredAt = now(); item.lastError = null; delivered += 1; }
    catch (error) { item.status = item.attempts >= config.DELIVERY_MAX_ATTEMPTS ? 'dead_letter' : 'failed'; item.lastError = error instanceof Error ? error.message : 'Delivery failed'; item.nextAttemptAt = new Date(Date.now() + Math.min(60, 2 ** item.attempts) * 60_000).toISOString(); }
    await repository.saveOutbox(item);
  }
  return delivered;
}

export async function replayNotificationDelivery(repository: Repository, tenantId: string, deliveryId: string) {
  const delivery = await repository.getNotificationDelivery(tenantId, deliveryId);
  if (!delivery) return undefined;
  delivery.status = 'pending'; delivery.nextAttemptAt = now(); delivery.lastError = null;
  await repository.saveOutbox(delivery);
  return delivery;
}

export function startNotificationWorker(repository: Repository): () => void {
  const run = () => void deliverNotificationOutbox(repository).catch((error) => console.error('Notification outbox delivery failed', error)); run();
  const timer = setInterval(run, 5_000); timer.unref(); return () => clearInterval(timer);
}
