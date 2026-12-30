import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  ApprovalSchema,
  ChangeContractAccessSchema,
  ChangeOwnerSchema,
  ChangeSignersSchema,
  DecideApprovalSchema,
  ParticipantSchema,
  RequestApprovalSchema,
  UpdateContractRulesSchema,
  approvalStateOf,
  canManageContract,
  companySignersOf,
  currentApproval,
  ownerAccountIdOf,
  senderPartyOf,
  type Agreement,
} from '@bytecrunch/contracts-domain';
import { ensureSigningSnapshot } from '../artifacts.js';
import { currentUser } from '../auth.js';
import { currentAgreement, listColleagues, personOf, readableExternalContract, requireColleagues } from '../contract-access.js';
import { contractRules } from '../contract-signing.js';
import { renderDocumentPdf } from '../documents.js';
import { manageExternalContract } from '../external-contracts.js';
import { notifyParticipants } from '../notifications.js';
import { ContractChangedError, type Repository } from '../repository.js';
import { emitAgreementEvent } from '../webhooks.js';

const now = () => new Date().toISOString();
const names = (people: Array<{ name: string }>) => people.map((item) => item.name).join(', ');
function assertOpen(agreement: Agreement): void {
  if (['executed', 'declined', 'voided', 'expired'].includes(agreement.status)) throw new Error('This agreement is closed and can no longer be changed.');
}

/** How the company handles its own contracts: who owns, sees, signs and approves them. */
export function registerContractManagementRoutes(app: Hono, repository: Repository): void {
  app.get('/v1/colleagues', async (context) => context.json(await listColleagues(repository, currentUser(context).tenantId)));

  app.put('/v1/entity/contract-rules', async (context) => {
    const user = currentUser(context); const input = UpdateContractRulesSchema.parse(await context.req.json());
    requireColleagues(await listColleagues(repository, user.tenantId), input.approverAccountIds);
    const entity = await repository.getCustomerEntity(user.tenantId); if (!entity) throw new Error('The active customer entity could not be found.');
    const updated = { ...entity, contractRules: { ...input, approverAccountIds: [...new Set(input.approverAccountIds)] } };
    await repository.saveCustomerEntity(updated); return context.json(updated);
  });

  app.put('/v1/agreements/:agreementId/owner', async (context) => {
    const { accountId } = ChangeOwnerSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    if (!canManageContract(agreement, personOf(user))) return context.json({ error: 'forbidden', message: 'Only the owner or an administrator can hand this contract over.' }, 403);
    const [colleague] = requireColleagues(await listColleagues(repository, user.tenantId), [accountId]);
    if (!colleague!.canWrite) throw new Error(`${colleague!.name} cannot work on contracts. Ask an administrator to change their role first.`);
    if (ownerAccountIdOf(agreement) === accountId) return context.json(agreement);
    agreement.ownerAccountId = accountId; agreement.updatedAt = now();
    await emitAgreementEvent(repository, 'agreement.owner_changed', agreement, { actorName: user.name, detail: `New owner: ${colleague!.name}` });
    await notifyParticipants(repository, agreement, { type: 'agreement.assigned', actorName: user.name, actorAccountId: user.id, recipientAccountIds: [accountId], title: `You now own: ${agreement.title}`, body: `${user.name} handed this contract over to you.` });
    return context.json(agreement);
  });

  app.put('/v1/agreements/:agreementId/access', async (context) => {
    const input = ChangeContractAccessSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    if (!canManageContract(agreement, personOf(user))) return context.json({ error: 'forbidden', message: 'Only the owner or an administrator can change who sees this contract.' }, 403);
    const people = requireColleagues(await listColleagues(repository, user.tenantId), input.accountIds);
    agreement.access = { visibility: input.visibility, accountIds: people.map((item) => item.accountId) }; agreement.updatedAt = now();
    await emitAgreementEvent(repository, 'agreement.access_changed', agreement, { actorName: user.name, detail: input.visibility === 'company' ? 'Everyone in the company can open it.' : `Limited access.${people.length ? ` Also open to: ${names(people)}` : ''}` });
    return context.json(agreement);
  });

  app.put('/v1/agreements/:agreementId/signers', async (context) => {
    const { accountIds } = ChangeSignersSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    assertOpen(agreement);
    const party = senderPartyOf(agreement); if (!party) throw new Error('Nobody signs this agreement for your company.');
    if (agreement.participants.some((item) => item.signature || item.status === 'signed')) throw new Error('Someone has already signed. Reopen the contract for changes before you choose other signers.');
    const signers = requireColleagues(await listColleagues(repository, user.tenantId), accountIds);
    const unable = signers.filter((item) => !item.canSign); if (unable.length) throw new Error(`${names(unable)} cannot sign for your company. Ask an administrator to give them the signatory role.`);
    const before = companySignersOf(agreement);
    if (before.length === signers.length && signers.every((signer) => before.some((item) => item.personId === signer.accountId))) return context.json(agreement);

    const ours = agreement.participants.filter((item) => item.partyId === party.id);
    const chosen = signers.map((signer) => {
      const existing = ours.find((item) => item.personId === signer.accountId);
      return ParticipantSchema.parse({
        ...(existing ?? { id: `part_${randomUUID()}`, personId: signer.accountId, email: signer.email, name: signer.name, partyId: party.id, status: 'reviewed', signedAt: null }),
        role: 'signatory', required: true, capacity: existing?.capacity ?? 'authorized_representative', authorityConfirmed: true, onboardingCompletedAt: existing?.onboardingCompletedAt ?? now(), permissions: ['read', 'comment', 'suggest', 'sign'],
      });
    });
    // The person who created it stays on the record, but no longer as a signer.
    const creator = ours.find((item) => item.id === agreement.createdByParticipantId && !chosen.some((signer) => signer.id === item.id));
    const kept = ours.filter((item) => item.role !== 'signatory' && item.id !== creator?.id && !chosen.some((signer) => signer.id === item.id));
    agreement.participants = [...agreement.participants.filter((item) => item.partyId !== party.id), ...chosen, ...kept, ...(creator ? [{ ...creator, role: 'owner' as const, required: false, permissions: ['read', 'comment', 'suggest'] as typeof creator.permissions }] : [])];
    party.minimumSignatures = chosen.length; agreement.updatedAt = now();
    const open = agreement.status === 'out_for_signature';
    if (open) {
      // The frozen PDF names the signers, so it is made again under a new revision.
      agreement.revision += 1;
      if (agreement.signingEnvelope) agreement.signingEnvelope = { ...agreement.signingEnvelope, status: 'invalidated', invalidatedAt: now() };
      if (agreement.document) await renderDocumentPdf(repository, agreement);
    }
    await emitAgreementEvent(repository, 'agreement.signers_changed', agreement, { actorName: user.name, detail: `Signing for the company: ${names(signers)}` });
    if (open) {
      await ensureSigningSnapshot(repository, agreement);
      await notifyParticipants(repository, agreement, { type: 'signature.requested', actorName: user.name, actorAccountId: user.id, recipientParticipantIds: chosen.filter((item) => !before.some((old) => old.id === item.id)).map((item) => item.id), title: `Signature requested: ${agreement.title}`, body: `${user.name} asked you to sign for ${party.entity.legalName ?? 'your company'}.` });
    }
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/approval', async (context) => {
    const input = RequestApprovalSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    assertOpen(agreement);
    if (agreement.documentDraft || agreement.fieldsDraft) throw new Error('You have changes that were not sent yet. Send or discard them before you ask for approval.');
    if (input.approverAccountIds.includes(user.id)) throw new Error('You cannot approve your own request. Choose a colleague.');
    const approvers = requireColleagues(await listColleagues(repository, user.tenantId), input.approverAccountIds); const rules = await contractRules(repository, user.tenantId);
    if (rules.approvalRequired && !approvers.some((item) => rules.approverAccountIds.includes(item.accountId))) throw new Error('Your company requires approval from someone on its approver list. Include one of them. An administrator can change the list under Settings, Contract rules.');
    // Only the newest request counts. Earlier ones stay in the history.
    for (const earlier of agreement.approvals) earlier.withdrawnAt ??= now();
    agreement.approvals.push(ApprovalSchema.parse({ id: `appr_${randomUUID()}`, contentSha256: agreement.contentSha256, revision: agreement.revision, requestedBy: { accountId: user.id, name: user.name }, requestedAt: now(), message: input.message, approvers: approvers.map(({ accountId, name, email }) => ({ accountId, name, email })) }));
    agreement.updatedAt = now();
    await emitAgreementEvent(repository, 'agreement.approval_requested', agreement, { actorName: user.name, detail: `Asked: ${names(approvers)}` });
    await notifyParticipants(repository, agreement, { type: 'approval.requested', actorName: user.name, actorAccountId: user.id, recipientAccountIds: approvers.map((item) => item.accountId), title: `Approval requested: ${agreement.title}`, body: `${user.name} asks you to approve this contract before your company signs it.${input.message ? ` ${input.message}` : ''}` });
    return context.json(agreement, 201);
  });

  app.delete('/v1/agreements/:agreementId/approval', async (context) => {
    const user = currentUser(context); const agreement = currentAgreement(context); const approval = currentApproval(agreement);
    assertOpen(agreement);
    if (!approval) return context.json({ error: 'not_found', message: 'There is no approval request to withdraw.' }, 404);
    if (approval.requestedBy.accountId !== user.id && !canManageContract(agreement, personOf(user))) return context.json({ error: 'forbidden', message: 'Only the person who asked, the owner or an administrator can withdraw this request.' }, 403);
    approval.withdrawnAt = agreement.updatedAt = now();
    await emitAgreementEvent(repository, 'agreement.approval_withdrawn', agreement, { actorName: user.name });
    return context.json(agreement);
  });

  app.post('/v1/agreements/:agreementId/approval/decision', async (context) => {
    const input = DecideApprovalSchema.parse(await context.req.json()); const user = currentUser(context); const agreement = currentAgreement(context);
    assertOpen(agreement);
    const approval = currentApproval(agreement); const mine = approval?.approvers.find((item) => item.accountId === user.id);
    if (!approval || !mine) return context.json({ error: 'forbidden', message: 'You were not asked to approve this contract.' }, 403);
    if (mine.decision) throw new Error('You have already answered this request.');
    if (approvalStateOf(agreement) === 'outdated' || input.contentSha256 !== agreement.contentSha256) throw new ContractChangedError('The contract changed after you were asked to approve it. Your answer was not recorded. Its owner needs to ask again.');
    mine.decision = input.decision; mine.note = input.note; mine.decidedAt = agreement.updatedAt = now();
    mine.listed = (await contractRules(repository, user.tenantId)).approverAccountIds.includes(user.id);
    const approved = input.decision === 'approved'; const left = approval.approvers.filter((item) => !item.decision);
    await emitAgreementEvent(repository, approved ? 'agreement.approved' : 'agreement.approval_refused', agreement, { actorName: user.name, ...(input.note ? { detail: input.note } : {}) });
    const owner = ownerAccountIdOf(agreement);
    await notifyParticipants(repository, agreement, {
      type: 'approval.decided', actorName: user.name, actorAccountId: user.id, recipientAccountIds: [approval.requestedBy.accountId, ...(owner ? [owner] : [])],
      title: approved ? `${left.length ? `${user.name} approved` : 'Approved'}: ${agreement.title}` : `Changes requested: ${agreement.title}`,
      body: `${user.name} ${approved ? 'approved this contract' : 'asked for changes before your company signs'}.${input.note ? ` ${input.note}` : ''}${approved && left.length ? ` Still waiting for ${names(left)}.` : ''}`,
    });
    return context.json(agreement);
  });

  // Contracts signed elsewhere have the same owner and access rules.
  app.put('/v1/external-contracts/:contractId/owner', async (context) => {
    const { accountId } = ChangeOwnerSchema.parse(await context.req.json()); const user = currentUser(context); const contract = await readableExternalContract(repository, user, context.req.param('contractId'));
    if (!contract) return context.json({ error: 'not_found', message: 'Contract not found.' }, 404);
    if (!canManageContract(contract, personOf(user))) return context.json({ error: 'forbidden', message: 'Only the owner or an administrator can hand this contract over.' }, 403);
    const [colleague] = requireColleagues(await listColleagues(repository, user.tenantId), [accountId]);
    if (!colleague!.canWrite) throw new Error(`${colleague!.name} cannot work on contracts. Ask an administrator to change their role first.`);
    return context.json(await manageExternalContract(repository, user, contract, { ownerAccountId: accountId }));
  });
  app.put('/v1/external-contracts/:contractId/access', async (context) => {
    const input = ChangeContractAccessSchema.parse(await context.req.json()); const user = currentUser(context); const contract = await readableExternalContract(repository, user, context.req.param('contractId'));
    if (!contract) return context.json({ error: 'not_found', message: 'Contract not found.' }, 404);
    if (!canManageContract(contract, personOf(user))) return context.json({ error: 'forbidden', message: 'Only the owner or an administrator can change who sees this contract.' }, 403);
    const people = requireColleagues(await listColleagues(repository, user.tenantId), input.accountIds);
    return context.json(await manageExternalContract(repository, user, contract, { access: { visibility: input.visibility, accountIds: people.map((item) => item.accountId) } }));
  });
}
