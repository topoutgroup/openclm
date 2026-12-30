import { ContractRulesSchema, approvalBlock, companySignersOf, ownerAccountIdOf, senderPartyOf, type Agreement, type ContractRules, type Participant } from '@bytecrunch/contracts-domain';
import type { AuthUser } from './auth.js';
import { listColleagues } from './contract-access.js';
import type { Repository } from './repository.js';

export async function contractRules(repository: Repository, entityId: string): Promise<ContractRules> {
  return (await repository.getCustomerEntity(entityId))?.contractRules ?? ContractRulesSchema.parse({});
}

/** The person's own signer record. Someone who also signs for the other side does that from their invitation. */
export function ownSigner(agreement: Agreement, user: AuthUser): Participant | undefined {
  const party = senderPartyOf(agreement);
  return agreement.participants.find((item) => item.personId === user.id && item.role === 'signatory' && (!party || item.partyId === party.id));
}

async function signersUnable(repository: Repository, agreement: Agreement): Promise<Participant[]> {
  const unsigned = companySignersOf(agreement).filter((item) => item.status !== 'signed'); if (unsigned.length === 0) return [];
  const able = new Set((await listColleagues(repository, agreement.tenantId)).filter((item) => item.canSign).map((item) => item.accountId));
  return unsigned.filter((item) => !item.personId || !able.has(item.personId));
}

/** Checked before the company sends a contract for signature or signs it. */
export async function assertApprovedToSign(repository: Repository, agreement: Agreement): Promise<void> {
  const block = approvalBlock(agreement, await contractRules(repository, agreement.tenantId)); if (block) throw new Error(block);
}
export async function assertCanOpenSigning(repository: Repository, agreement: Agreement): Promise<void> {
  await assertApprovedToSign(repository, agreement);
  const unable = await signersUnable(repository, agreement);
  if (unable.length) throw new Error(`${unable.map((item) => item.name).join(', ')} cannot sign for your company. Choose who signs before you send this contract for signature.`);
}
/** The other side may open signing first. It learns nothing about how the company handles contracts. */
export async function assertCounterpartyCanOpenSigning(repository: Repository, agreement: Agreement): Promise<void> {
  // Without a signer of its own, the company has no later step at which to refuse.
  const blocked = !senderPartyOf(agreement) && approvalBlock(agreement, await contractRules(repository, agreement.tenantId));
  if (blocked || (await signersUnable(repository, agreement)).length) throw new Error('The sender is not ready for signatures yet. Contact them and try again later.');
}

/** The owner, or the administrators when the owner has left the company. */
export async function ownerRecipients(repository: Repository, agreement: Agreement): Promise<string[]> {
  const owner = ownerAccountIdOf(agreement); if (!owner) return [];
  const colleagues = await listColleagues(repository, agreement.tenantId);
  return colleagues.some((item) => item.accountId === owner) ? [owner] : colleagues.filter((item) => item.isAdministrator).map((item) => item.accountId);
}
