import { randomUUID } from 'node:crypto';
import { EmailOutboxSchema, type EmailOutbox, type EmailStatus } from '@bytecrunch/contracts-domain';
import { isAgreementClosed } from './agreement-lifecycle.js';
import { sendAccessEmail, sendInvitationEmail, sendMemberInvitationEmail, sendRecipientLoginCode, sendSecurityEmail } from './email.js';
import { hashInvitationToken } from './external-auth.js';
import { decryptSecrets, encryptSecrets } from './integration-plugins.js';
import type { Repository } from './repository.js';

const senders = { invitation: sendInvitationEmail, access: sendAccessEmail, login_code: sendRecipientLoginCode, member_invitation: sendMemberInvitationEmail, security: sendSecurityEmail };
type Senders = typeof senders;
type Email = { [K in keyof Senders]: { kind: K; input: Parameters<Senders[K]>[1] } }[keyof Senders];

// How long one attempt may take. A server that stops halfway leaves the email to the worker after this.
const LEASE_MS = 60_000;
/** Late is better than never, but nobody expects an email from days ago. */
const GIVE_UP_MS = 2 * 86_400_000;
const after = (ms: number) => new Date(Date.now() + ms).toISOString();

/**
 * Sends an email with a link or code in it, trying again later when the server refuses it for now. The first attempt is
 * made before this returns. `id` makes it safe to queue the same email twice: the second time does nothing and returns undefined.
 */
export async function sendQueued(repository: Repository, email: Email & { subjectId?: string; expiresAt?: string; id?: string }): Promise<EmailStatus | undefined> {
  const givesUp = after(GIVE_UP_MS);
  const item = EmailOutboxSchema.parse({
    id: email.id ?? `email_${randomUUID()}`, kind: email.kind, subjectId: email.subjectId ?? null, payloadCiphertext: encryptSecrets(email.input),
    status: 'sending', attempts: 1, nextAttemptAt: after(LEASE_MS), expiresAt: email.expiresAt && email.expiresAt < givesUp ? email.expiresAt : givesUp,
    lastError: null, createdAt: new Date().toISOString(), deliveredAt: null,
  });
  if (!(await repository.createEmail(item))) return undefined;
  await attempt(repository, item);
  return emailStatus(item);
}

/** Whether the link or code still works. A newer invitation may have replaced this one, or the agreement was cancelled. */
async function stillWanted(repository: Repository, item: EmailOutbox, input: Record<string, string>): Promise<boolean> {
  const hash = (url: string | undefined, name: string) => hashInvitationToken(new URL(url!).searchParams.get(name) ?? '');
  switch (item.kind) {
    case 'invitation': {
      const invitation = await repository.getInvitationByTokenHash(hash(input.invitationUrl, 'token')); if (invitation?.status !== 'pending') return false;
      const agreement = await repository.getAgreement(invitation.tenantId, invitation.agreementId); return Boolean(agreement && !isAgreementClosed(agreement));
    }
    case 'access': return (await repository.getAccessChallengeByTokenHash(hash(input.accessUrl, 'accessToken')))?.status === 'pending';
    case 'member_invitation': return (await repository.getEntityMemberInvitationByTokenHash(hash(input.invitationUrl, 'token')))?.status === 'pending';
    case 'login_code': return (await repository.getRecipientLoginChallenge(item.subjectId ?? ''))?.status === 'pending';
    case 'security': return true;
  }
}

/** The address itself was turned down, so trying again would not help. A refused sign-in to the server is not that. */
const isRefused = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'EENVELOPE' && 'command' in error && error.command === 'RCPT TO'
  && 'responseCode' in error && Number(error.responseCode) >= 500;

async function attempt(repository: Repository, item: EmailOutbox): Promise<void> {
  const close = (status: EmailOutbox['status']) => { item.status = status; item.payloadCiphertext = null; };
  try {
    const input = decryptSecrets(item.payloadCiphertext ?? '');
    if (item.expiresAt <= new Date().toISOString()) { close('dead_letter'); item.lastError ??= 'It could not be sent in time.'; }
    else if (!(await stillWanted(repository, item, input))) close('cancelled');
    else {
      await (senders[item.kind] as (repository: Repository, input: Record<string, string>) => Promise<void>)(repository, input);
      close('delivered'); item.deliveredAt = new Date().toISOString(); item.lastError = null;
    }
  } catch (error) {
    item.lastError = error instanceof Error ? error.message : 'Delivery failed';
    console.error(`Could not send an email (${item.kind}, attempt ${item.attempts}): ${item.lastError}`);
    // Codes last ten minutes, so the first retries come quickly: 10, 20, 40 seconds and so on, up to an hour.
    const next = after(Math.min(3_600_000, 10_000 * 2 ** Math.min(item.attempts - 1, 20)));
    item.refused = isRefused(error);
    if (item.refused || next >= item.expiresAt) close('dead_letter'); else { item.status = 'failed'; item.nextAttemptAt = next; }
  }
  await repository.saveEmail(item);
}

export async function deliverEmailOutbox(repository: Repository): Promise<number> {
  const items = await repository.claimEmails(25);
  await Promise.all(items.map((item) => attempt(repository, item)));
  return items.filter((item) => item.status === 'delivered').length;
}

export function startEmailWorker(repository: Repository): () => void {
  const run = () => void deliverEmailOutbox(repository).catch((error) => console.error('Email outbox delivery failed', error)); run();
  const timer = setInterval(run, 5_000); timer.unref(); return () => clearInterval(timer);
}

function emailStatus(item: EmailOutbox): EmailStatus {
  if (item.status === 'delivered') return 'sent';
  if (item.status === 'failed') return 'retrying';
  if (item.status === 'pending' || item.status === 'sending') return item.attempts > 1 ? 'retrying' : 'sending';
  return item.refused ? 'refused' : 'failed';
}

/** Adds what happened to its email to each invitation. Those from before the queue have none. */
export async function withEmailStatus<T extends { id: string }>(repository: Repository, invitations: T[]): Promise<Array<T & { emailStatus?: EmailStatus }>> {
  const emails = new Map((await repository.listEmailsFor(invitations.map((item) => item.id))).map((item) => [item.subjectId, item]));
  return invitations.map((item) => { const email = emails.get(item.id); return email ? { ...item, emailStatus: emailStatus(email) } : item; });
}

