import type { Context, MiddlewareHandler } from 'hono';
import { AgreementSchema, canReadContract, type Agreement, type Colleague, type ExternalContract } from '@bytecrunch/contracts-domain';
import { currentUser, type AuthUser } from './auth.js';
import { ContractChangedError, type Repository } from './repository.js';

declare module 'hono' {
  interface ContextVariableMap {
    agreement: Agreement;
  }
}

export type Reader = Pick<AuthUser, 'id' | 'tenantId' | 'permissions'>;
/** The signed-in person in the shape the access rules take. */
export const personOf = (user: Pick<Reader, 'id' | 'permissions'>) => ({ accountId: user.id, permissions: user.permissions ?? [] });

/** The agreement, or undefined when there is none or this person may not open it. Callers must not say which. */
export async function readableAgreement(repository: Repository, user: Reader, id: string): Promise<Agreement | undefined> {
  const agreement = await repository.getAgreement(user.tenantId, id);
  return agreement && canReadContract(agreement, personOf(user)) ? AgreementSchema.parse(agreement) : undefined;
}
export async function readableExternalContract(repository: Repository, user: Reader, id: string): Promise<ExternalContract | undefined> {
  const contract = await repository.getExternalContract(user.tenantId, id);
  return contract && canReadContract(contract, personOf(user)) ? contract : undefined;
}

/**
 * Runs before every /v1/agreements/:agreementId route, so no route can forget the access rules.
 * `If-Match` carries the version a decision was based on, such as sending the contract for signature.
 */
export function agreementAccess(repository: Repository, prepare: (agreement: Agreement) => void): MiddlewareHandler {
  return async (context, next) => {
    const agreement = await readableAgreement(repository, currentUser(context), context.req.param('agreementId')!);
    if (!agreement) return context.json({ error: 'not_found', message: 'Agreement not found.' }, 404);
    const expected = context.req.header('if-match');
    if (expected && expected.replace(/^(?:W\/)?"?|"$/g, '') !== String(agreement.version)) throw new ContractChangedError();
    prepare(agreement); context.set('agreement', agreement);
    return next();
  };
}
export const currentAgreement = (context: Context): Agreement => context.get('agreement');

/** People in the company who can open contracts. */
export async function listColleagues(repository: Repository, entityId: string): Promise<Colleague[]> {
  const members = (await repository.listEntityMembers(entityId)).filter((item) => item.status === 'active' && item.permissions.includes('agreements.read'));
  const people = await Promise.all(members.map(async ({ accountId, permissions }) => {
    const account = await repository.getAccount(accountId);
    return account && { accountId, name: account.displayName, email: account.email, canWrite: permissions.includes('agreements.write'), canSign: permissions.includes('agreements.sign'), isAdministrator: permissions.includes('entity.manage') };
  }));
  return people.filter((item) => item !== undefined).sort((a, b) => a.name.localeCompare(b.name));
}
/** Finds each account among the company's current members, and says so when one is not there. */
export function requireColleagues(colleagues: Colleague[], accountIds: string[]): Colleague[] {
  return [...new Set(accountIds)].map((id) => {
    const colleague = colleagues.find((item) => item.accountId === id);
    if (!colleague) throw new Error('One of the people you chose is no longer an active member of your company.');
    return colleague;
  });
}
