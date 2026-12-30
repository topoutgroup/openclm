import { createHash } from 'node:crypto';
import { NotificationOutboxSchema, NotificationSchema, canReadContract, type CustomerEntity, type EntityPermission } from '@bytecrunch/contracts-domain';
import { config } from './config.js';
import type { DatedContract, Repository } from './repository.js';

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
const longDate = (day: string) => new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });

async function recipients(repository: Repository, entity: CustomerEntity): Promise<Array<{ id: string; email: string; permissions: EntityPermission[] }>> {
  const members = (await repository.listEntityMembers(entity.id)).filter((item) => item.status === 'active' && item.roles.some((role) => entity.dateReminders.roles.some((chosen) => chosen === role)));
  const people = await Promise.all(members.map(async ({ accountId, permissions }) => {
    const account = await repository.getAccount(accountId); return account && { id: account.id, email: account.email, permissions };
  }));
  return people.filter((item) => item !== undefined);
}

function reminder(entity: CustomerEntity, contract: DatedContract, kind: 'expires' | 'renews', date: string) {
  const day = longDate(date);
  return {
    type: kind === 'expires' ? 'contract.expiring' as const : 'contract.renewing' as const,
    title: `${contract.title} ${kind} on ${day}`,
    body: `${entity.legalName}’s contract “${contract.title}”${contract.counterparty ? ` with ${contract.counterparty}` : ''} ${kind} on ${day}. ${kind === 'expires' ? 'Decide whether to extend or replace it before then.' : 'If you want to change or end it, check how much notice it asks for.'}`,
    actionUrl: `${config.WEB_URL}/?company=${encodeURIComponent(entity.id)}&${contract.source === 'agreement' ? 'agreement' : 'contract'}=${encodeURIComponent(contract.id)}`,
  };
}

/**
 * Queues the reminders that are due. The id of a reminder follows from what it is about, so running this again,
 * or on two servers at once, never sends one twice. A changed date starts its reminders afresh.
 */
export async function queueDateReminders(repository: Repository, today = new Date().toISOString().slice(0, 10)): Promise<number> {
  let queued = 0;
  for (const entity of await repository.listCustomerEntities()) {
    const { daysBefore } = entity.dateReminders;
    if (!daysBefore.length) continue;
    try {
      const contracts = await repository.listContractsWithKeyDates(entity.id, today, addDays(today, Math.max(...daysBefore)));
      if (!contracts.length) continue;
      const people = await recipients(repository, entity);
      for (const contract of contracts) for (const [kind, date] of [['expires', contract.keyDates.expiresOn], ['renews', contract.keyDates.renewsOn]] as const) {
        if (!date || date < today) continue;
        // Only the latest step that was reached, so a contract added late gets one reminder and not all of them.
        const step = Math.min(...daysBefore.filter((days) => date <= addDays(today, days)));
        if (!Number.isFinite(step)) continue;
        const { actionUrl, ...text } = reminder(entity, contract, kind, date);
        for (const person of people) {
          // A reminder names the contract, so it goes only to people who may open it.
          if (!canReadContract(contract.contract, { accountId: person.id, permissions: person.permissions })) continue;
          const key = createHash('sha256').update(JSON.stringify([contract.id, kind, date, step, person.email])).digest('hex').slice(0, 40);
          const createdAt = new Date().toISOString();
          const notification = NotificationSchema.parse({
            ...text, id: `note_date_${key}`, tenantId: entity.id, recipientPersonId: person.id, recipientEmail: person.email,
            agreementId: contract.source === 'agreement' ? contract.id : null, externalContractId: contract.source === 'external' ? contract.id : null,
            threadId: null, actorName: 'Date reminder', readAt: null, createdAt,
          });
          const outbox = NotificationOutboxSchema.parse({
            id: `out_date_${key}`, tenantId: entity.id, notificationId: notification.id, recipientEmail: person.email, subject: text.title, body: text.body, actionUrl,
            status: 'pending', attempts: 0, nextAttemptAt: createdAt, lastError: null, createdAt, deliveredAt: null,
          });
          if (await repository.createNotification(notification, outbox)) queued += 1;
        }
      }
    } catch (error) { console.error(`Date reminders failed for ${entity.id}`, error); }
  }
  return queued;
}
