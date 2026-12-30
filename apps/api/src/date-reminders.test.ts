import { describe, expect, it } from 'vitest';
import { permissionsForEntityRoles, type Agreement, type CustomerEntity, type ExternalContract, type Notification } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { queueDateReminders } from './date-reminders.js';
import { MemoryRepository } from './repository.js';

const today = '2026-06-01';
const details = { title: 'Acme MSA', counterparty: 'Acme Ltd', platform: 'DocuSign', signedOn: '2026-03-01', link: 'https://example.com/1' };

async function setup() {
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = async <T>(response: Response | Promise<Response>) => await (await response).json() as T;
  await send('GET', '/v1/me');
  const add = (dates: object) => json<ExternalContract>(send('POST', '/v1/external-contracts', { ...details, ...dates }));
  const notes = () => json<Notification[]>(send('GET', '/v1/notifications'));
  const emails = async () => (await repository.listNotificationDeliveries('bytecrunch', 100)).map((item) => item.recipientEmail);
  const member = async (email: string, role: 'contract_manager' | 'viewer') => {
    const account = await repository.findOrCreateAccountByEmail(email, email);
    return repository.grantEntityMembership(account.id, 'bytecrunch', [role], permissionsForEntityRoles([role]));
  };
  return { repository, send, json, add, notes, emails, member };
}

describe('expiry and renewal reminders', () => {
  it('sends one reminder for each step, and none twice', async () => {
    const { repository, add, notes } = await setup(); const contract = await add({ expiresOn: '2026-07-31' });
    expect(await queueDateReminders(repository, '2026-05-31')).toBe(0);
    expect(await queueDateReminders(repository, today)).toBe(1);
    expect(await queueDateReminders(repository, today)).toBe(0);
    expect(await queueDateReminders(repository, '2026-06-30')).toBe(0);
    expect(await queueDateReminders(repository, '2026-07-01')).toBe(1);
    // The server was down on the exact day, so the last step goes out late rather than never.
    expect(await queueDateReminders(repository, '2026-07-29')).toBe(1);
    expect(await queueDateReminders(repository, '2026-07-31')).toBe(0);
    expect(await queueDateReminders(repository, '2026-08-01')).toBe(0);
    expect((await notes())[0]).toMatchObject({ type: 'contract.expiring', title: 'Acme MSA expires on July 31, 2026', agreementId: null, externalContractId: contract.id });
    const [email] = await repository.listNotificationDeliveries('bytecrunch', 1);
    expect(email!.actionUrl).toContain(`/?company=bytecrunch&contract=${contract.id}`);
  });

  it('sends only the latest step for a contract added late, and starts again when the date changes', async () => {
    const { repository, send, add } = await setup(); const contract = await add({ renewsOn: '2026-06-04' });
    expect(await queueDateReminders(repository, today)).toBe(1);
    await send('PUT', `/v1/external-contracts/${contract.id}`, { ...details, renewsOn: '2026-06-05' });
    expect(await queueDateReminders(repository, today)).toBe(1);
  });

  it('covers agreements made here only once they are executed', async () => {
    const { repository, send, json, notes } = await setup();
    const { id } = await json<Agreement>(send('POST', '/v1/agreements', { title: 'NDA', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: {}, minimumSignatures: 1, participants: [{ email: 'them@example.com', role: 'signatory', required: true }] }] }));
    await send('PUT', `/v1/agreements/${id}/key-dates`, { expiresOn: null, renewsOn: '2026-06-20' });
    expect(await queueDateReminders(repository, today)).toBe(0);
    await repository.saveAgreement({ ...(await repository.getAgreement('bytecrunch', id))!, status: 'executed' });
    expect(await queueDateReminders(repository, today)).toBe(1);
    expect((await notes())[0]).toMatchObject({ type: 'contract.renewing', agreementId: id, externalContractId: null, recipientEmail: expect.not.stringContaining('them@') });
  });

  it('goes to the chosen roles of the right company, and can be turned off', async () => {
    const { repository, send, add, emails, member } = await setup(); await add({ expiresOn: '2026-06-20' });
    await member('manager@example.com', 'contract_manager'); await member('viewer@example.com', 'viewer');
    const left = await member('left@example.com', 'contract_manager'); await repository.saveEntityMembership({ ...left, status: 'suspended' });
    await repository.createCustomerEntity({ slug: 'other', legalName: 'Other ApS', businessAddress: null, registrationNumber: null, jurisdiction: null });
    const save = (body: unknown) => send('PUT', '/v1/entity/date-reminders', body);
    expect((await save({ daysBefore: [], roles: ['administrator'] })).status).toBe(200);
    expect(await queueDateReminders(repository, today)).toBe(0);
    expect(await (await save({ daysBefore: [7, 30, 30], roles: ['contract_manager'] })).json() as CustomerEntity).toMatchObject({ dateReminders: { daysBefore: [30, 7], roles: ['contract_manager'] } });
    expect(await queueDateReminders(repository, today)).toBe(1);
    expect(await emails()).toEqual(['manager@example.com']);
    expect((await save({ daysBefore: [0], roles: ['administrator'] })).status).toBe(400);
    expect((await save({ daysBefore: [7], roles: [] })).status).toBe(400);
  });
});
