import { randomUUID } from 'node:crypto';
import { InvitationSchema, type Agreement, type EmailStatus, type Invitation, type Participant } from '@bytecrunch/contracts-domain';
import { config } from './config.js';
import { sendQueued } from './email-queue.js';
import { createInvitationToken } from './external-auth.js';
import type { Repository } from './repository.js';

/**
 * Emails a participant a new link, which replaces the ones before it. With `reminderId` the email is a reminder to sign,
 * sent once for each id: undefined means it was already sent.
 */
export async function sendParticipantInvitation(repository: Repository, agreement: Agreement, participant: Participant, inviterName: string, reminderId?: string): Promise<{ invitation: Invitation; emailStatus: EmailStatus } | undefined> {
  if (reminderId && await repository.getEmail(reminderId)) return undefined;
  const previous = (await repository.listInvitations(agreement.tenantId, agreement.id)).filter((item) => item.participantId === participant.id && item.status === 'pending');
  const { token, tokenHash } = createInvitationToken();
  const invitation = InvitationSchema.parse({
    id: `inv_${randomUUID()}`, tenantId: agreement.tenantId, agreementId: agreement.id, participantId: participant.id,
    email: participant.email, tokenHash, status: 'pending', createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(), acceptedAt: null, acceptedByAccountId: null, recoverySentAt: null,
  });
  await repository.createInvitation(invitation);
  // The link is a signing credential for this participant, so only the email carries it.
  const emailStatus = await sendQueued(repository, {
    kind: 'invitation', subjectId: invitation.id, expiresAt: invitation.expiresAt, ...(reminderId ? { id: reminderId } : {}),
    input: { entityId: agreement.tenantId, email: participant.email, name: participant.name, agreementTitle: agreement.title, inviterName, invitationUrl: `${config.WEB_URL}/invite?token=${encodeURIComponent(token)}`, ...(reminderId ? { reminder: 'true' } : {}) },
  });
  // Another server sent this reminder at the same moment, so its link is the one that counts.
  const replaced = emailStatus ? previous : [invitation];
  await Promise.all(replaced.map((item) => repository.saveInvitation({ ...item, status: 'revoked' })));
  return emailStatus && { invitation, emailStatus };
}
