import { createHash, randomUUID } from 'node:crypto';
import type { Agreement, ContractDeletion, ContractDeletionResult, ContractRef, ExternalContract } from '@bytecrunch/contracts-domain';
import { artifactStorage } from './artifact-storage.js';
import type { AuthUser } from './auth.js';
import { type Reader, readableAgreement, readableExternalContract } from './contract-access.js';
import { signingSettings } from './installation.js';
import type { AgreementDeletionState, Repository, StoredDeletion } from './repository.js';

type Actor = Reader & Pick<AuthUser, 'name'>;
const NOT_FOUND = 'This contract no longer exists, or you do not have access to it.';
const DAY = 24 * 60 * 60 * 1000;
const FINISHED: ReadonlyArray<Agreement['status']> = ['draft', 'executed', 'declined', 'voided', 'expired'];

/** Until when the installation's retention setting keeps this agreement. Null if nobody ever signed it. */
function signedUntil({ agreement, artifacts, evidence }: AgreementDeletionState, retentionDays: number): number | null {
  const signed = agreement.executedAt || agreement.invalidatedSignatures.length || evidence.length || agreement.participants.some((item) => item.signature);
  if (!signed) return null;
  // Each file keeps the date it was stored with. The current setting covers a record whose files are missing or have no date.
  const dates = artifacts.map((item) => item.retentionUntil ? Date.parse(item.retentionUntil) : Date.parse(item.createdAt) + retentionDays * DAY);
  return Math.max(...(dates.length ? dates : [Date.parse(agreement.executedAt ?? agreement.updatedAt) + retentionDays * DAY]));
}

/** Why an agreement has to stay, or null if it can be deleted. */
export function reasonToKeep(state: AgreementDeletionState, retentionDays: number, now = Date.now()): string | null {
  if (!FINISHED.includes(state.agreement.status)) return 'It is still in progress with the other party. Only drafts and finished agreements can be deleted.';
  if (state.artifacts.some((item) => item.legalHold)) return 'It is on legal hold.';
  const until = signedUntil(state, retentionDays);
  if (until !== null && until > now) return `It has been signed, and signed records are kept until ${new Date(until).toISOString().slice(0, 10)}.`;
  if (state.unsent) return 'Emails or webhooks about it are still being sent. Try again later.';
  return null;
}

const base = (actor: Actor): Pick<ContractDeletion, 'id' | 'tenantId' | 'deletedBy' | 'deletedAt'> =>
  ({ id: `del_${randomUUID()}`, tenantId: actor.tenantId, deletedBy: actor.name, deletedAt: new Date().toISOString() });

function agreementDeletion(actor: Actor, { agreement, artifacts }: AgreementDeletionState) {
  const deletion: ContractDeletion = {
    ...base(actor), kind: 'agreement', contractId: agreement.id, title: agreement.title, status: agreement.status,
    counterparty: agreement.parties.find((party) => party.role === 'counterparty')?.entity.legalName ?? null, signedOn: agreement.executedAt?.slice(0, 10) ?? null,
    fileSha256: artifacts.find((item) => item.kind === 'executed_pdf' && item.revision === agreement.revision)?.artifactSha256 ?? null,
  };
  const event = {
    id: `evt_${randomUUID()}`, tenantId: agreement.tenantId, agreementId: agreement.id, type: 'agreement.deleted', revision: agreement.revision, status: agreement.status,
    contentSha256: agreement.contentSha256, eventSha256: createHash('sha256').update(JSON.stringify(deletion)).digest('hex'), createdAt: deletion.deletedAt, actorName: actor.name, detail: null,
  };
  return { deletion, event };
}

/** Removes the files of a deleted contract. Whatever cannot be removed now stays listed and is tried again later. */
async function removeFiles(repository: Repository, deletion: StoredDeletion): Promise<void> {
  if (!deletion.pendingFiles.length) return;
  const left: string[] = [];
  for (const key of deletion.pendingFiles) {
    // The same Word file may have been uploaded again since. It then belongs to another contract.
    const document = /\/documents\/([0-9a-f]{64})\.docx$/.exec(key);
    if (document && await repository.getDocument(deletion.tenantId, document[1]!)) continue;
    try { await artifactStorage().remove(key); } catch (error) { left.push(key); console.error('Could not remove a file of a deleted contract. It will be tried again.', error); }
  }
  await repository.saveDeletionFiles(deletion.id, left);
}

export async function removePendingFiles(repository: Repository): Promise<void> {
  for (const deletion of await repository.listDeletionsWithFiles(100)) await removeFiles(repository, deletion);
}

export function startFileRemovalWorker(repository: Repository): () => void {
  const run = () => void removePendingFiles(repository).catch((error) => console.error('Removing files of deleted contracts failed', error));
  run(); const timer = setInterval(run, 60 * 60_000); timer.unref(); return () => clearInterval(timer);
}

export async function deleteExternalContract(repository: Repository, actor: Actor, contract: ExternalContract): Promise<void> {
  const deletion = await repository.deleteExternalContract({ ...base(actor), kind: 'external', contractId: contract.id, title: contract.title, counterparty: contract.counterparty, status: null, signedOn: contract.signedOn, fileSha256: contract.file?.sha256 ?? null });
  if (deletion) await removeFiles(repository, deletion);
}

/** Deletes each contract that may be deleted and says why the others stay. With `apply` false it only answers. */
export async function deleteContracts(repository: Repository, actor: Actor, contracts: ContractRef[], apply: boolean): Promise<ContractDeletionResult[]> {
  const { retentionDays } = signingSettings(await repository.getInstallation());
  const results: ContractDeletionResult[] = [];
  for (const { kind, id } of contracts) {
    const contract = kind === 'agreement' ? await readableAgreement(repository, actor, id) : await readableExternalContract(repository, actor, id);
    const result = { kind, id, title: contract?.title ?? null, reason: contract ? null as string | null : NOT_FOUND };
    results.push(result);
    if (!contract) continue;
    try {
      if (kind === 'external') { if (apply) await deleteExternalContract(repository, actor, contract as ExternalContract); continue; }
      if (!apply) { const state = await repository.getAgreementDeletionState(actor.tenantId, id); result.reason = state ? reasonToKeep(state, retentionDays) : NOT_FOUND; continue; }
      const outcome = await repository.deleteAgreement(actor.tenantId, id, (state) => reasonToKeep(state, retentionDays) ?? agreementDeletion(actor, state));
      if (outcome === undefined) result.reason = NOT_FOUND;
      else if (typeof outcome === 'string') result.reason = outcome;
      else await removeFiles(repository, outcome);
    } catch (error) {
      // The contracts before this one are already gone, so the answer has to cover every one of them.
      console.error('Could not delete a contract.', error);
      const stillThere = kind === 'agreement' ? await repository.getAgreement(actor.tenantId, id).catch(() => contract) : await repository.getExternalContract(actor.tenantId, id).catch(() => contract);
      if (stillThere) result.reason = 'It could not be deleted because of a server error. Try again.';
    }
  }
  return results;
}
