import type { Agreement, ExternalContract } from '@bytecrunch/contracts-domain';
import type { AuthUser } from './auth.js';
import type { Repository } from './repository.js';

type Reader = Pick<AuthUser, 'id' | 'tenantId'>;

/** The agreement, or undefined if it does not exist or this person may not see it. */
export async function readableAgreement(repository: Repository, user: Reader, id: string): Promise<Agreement | undefined> {
  return repository.getAgreement(user.tenantId, id);
}

/** The contract signed elsewhere, or undefined if it does not exist or this person may not see it. */
export async function readableExternalContract(repository: Repository, user: Reader, id: string): Promise<ExternalContract | undefined> {
  return repository.getExternalContract(user.tenantId, id);
}
