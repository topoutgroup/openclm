import { createHash, randomUUID } from 'node:crypto';
import { MAX_CONTRACT_PDF_BYTES, type CreateExternalContractSchema, type ExternalContract, type UpdateExternalContractSchema, type UploadContractPdf } from '@bytecrunch/contracts-domain';
import type { z } from 'zod';
import { artifactStorage } from './artifact-storage.js';
import { ContractChangedError, type Repository, type StoredDocument } from './repository.js';

type Actor = { id: string; tenantId: string; name: string };

async function storePdf(tenantId: string, contractId: string, upload: UploadContractPdf): Promise<{ file: NonNullable<ExternalContract['file']>; stored: StoredDocument }> {
  const bytes = new Uint8Array(Buffer.from(upload.contentBase64, 'base64'));
  if (bytes.length > MAX_CONTRACT_PDF_BYTES) throw new Error('Signed contracts may be up to 15 MB.');
  // Readers accept a few stray bytes before the header, so this does too.
  if (!Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) throw new Error('This file is not a PDF. Save the signed contract as a PDF and try again.');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  // The key is new every time, so replacing a file never touches the one before it.
  const stored = await artifactStorage().put(`${tenantId}/external-contracts/${contractId}/${randomUUID()}.pdf`, bytes, sha256);
  return { file: { fileName: upload.fileName.replace(/[\u0000-\u001f"\\/]/g, '-'), sha256, sizeBytes: bytes.length }, stored: { sha256, ...stored } };
}

/** The record is already right by now, so a file that cannot be cleaned up is only logged. */
async function discard(stored: StoredDocument | undefined): Promise<void> {
  await artifactStorage().remove(stored?.storageKey ?? null).catch((error: unknown) => console.error('Could not remove a contract file.', error));
}

async function save(repository: Repository, contract: ExternalContract, stored: StoredDocument | null | undefined, previousUpdatedAt?: string): Promise<ExternalContract> {
  try { await repository.saveExternalContract(contract, stored, previousUpdatedAt); } catch (error) { if (stored) await discard(stored); throw error; }
  return contract;
}

export async function addExternalContract(repository: Repository, actor: Actor, input: z.output<typeof CreateExternalContractSchema>): Promise<ExternalContract> {
  const { file: upload, ...details } = input;
  const id = `ext_${randomUUID()}`; const now = new Date().toISOString();
  const pdf = upload && await storePdf(actor.tenantId, id, upload);
  const visibility = (await repository.getCustomerEntity(actor.tenantId))?.contractRules.newContractVisibility ?? 'company';
  return save(repository, { ...details, id, tenantId: actor.tenantId, ownerAccountId: actor.id, access: { visibility, accountIds: [] }, file: pdf?.file ?? null, addedBy: actor.name, createdAt: now, updatedBy: actor.name, updatedAt: now }, pdf?.stored);
}

export async function updateExternalContract(repository: Repository, actor: Actor, current: ExternalContract, input: z.output<typeof UpdateExternalContractSchema>): Promise<ExternalContract> {
  const { file: upload, basedOnUpdatedAt, ...details } = input;
  if (basedOnUpdatedAt && basedOnUpdatedAt !== current.updatedAt) throw new ContractChangedError();
  if (!details.link && !upload && (upload === null || !current.file)) throw new Error('Add the signed PDF, a link to it, or both.');
  const previous = upload === undefined ? undefined : await repository.getExternalContractFile(actor.tenantId, current.id);
  const pdf = upload && await storePdf(actor.tenantId, current.id, upload);
  const saved = await save(repository, { ...current, ...details, file: pdf ? pdf.file : upload === null ? null : current.file, updatedBy: actor.name, updatedAt: new Date().toISOString() }, pdf ? pdf.stored : upload === null ? null : undefined, current.updatedAt);
  await discard(previous);
  return saved;
}

export async function readExternalContractFile(repository: Repository, contract: ExternalContract): Promise<Uint8Array | undefined> {
  const stored = await repository.getExternalContractFile(contract.tenantId, contract.id);
  return stored && artifactStorage().get({ ...stored, expectedSha256: stored.sha256 });
}

export async function deleteExternalContract(repository: Repository, contract: ExternalContract): Promise<void> {
  const stored = await repository.getExternalContractFile(contract.tenantId, contract.id);
  await repository.deleteExternalContract(contract.tenantId, contract.id);
  await discard(stored);
}

/** Changes who owns the record or who can open it, and nothing else. */
export async function manageExternalContract(repository: Repository, actor: Actor, current: ExternalContract, change: Partial<Pick<ExternalContract, 'ownerAccountId' | 'access'>>): Promise<ExternalContract> {
  return save(repository, { ...current, ...change, updatedBy: actor.name, updatedAt: new Date().toISOString() }, undefined, current.updatedAt);
}
