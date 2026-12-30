import { describe, expect, it } from 'vitest';
import { permissionsForEntityRoles, type ExternalContract } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { MemoryRepository } from './repository.js';
import { inviteByEmail } from './test-support.js';

const pdf = (text = 'signed') => ({ fileName: 'Acme "MSA".pdf', contentBase64: Buffer.from(`%PDF-1.7\n${text}`).toString('base64') });
const details = { title: 'Acme MSA', counterparty: 'Acme Ltd', platform: 'DocuSign', signedOn: '2026-03-01' };

async function setup() {
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const add = async (body: unknown) => { const response = await send('POST', '/v1/external-contracts', body); expect(response.status).toBe(201); return await response.json() as ExternalContract; };
  return { repository, app, send, add };
}

describe('contracts signed elsewhere', () => {
  it('stores a PDF, returns the same bytes, and keeps the content out of the list', async () => {
    const { send, add } = await setup();
    const contract = await add({ ...details, file: pdf(), expiresOn: '2027-03-01', renewsOn: '2027-02-01' });
    expect(contract).toMatchObject({ ...details, link: null, expiresOn: '2027-03-01', renewsOn: '2027-02-01', file: { fileName: 'Acme -MSA-.pdf' } });
    const file = await send('GET', `/v1/external-contracts/${contract.id}/file`);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(await file.text()).toBe('%PDF-1.7\nsigned');
    const list = await (await send('GET', '/v1/external-contracts')).text();
    expect(JSON.parse(list)).toHaveLength(1); expect(list).not.toContain(pdf().contentBase64);
    // It is a record only, so it never counts as an agreement executed here.
    expect(await (await send('GET', '/v1/agreements')).json()).toHaveLength(0);
  });

  it('needs a PDF or a link, a real PDF, a web link, and sensible dates', async () => {
    const { send } = await setup();
    const status = async (body: unknown) => (await send('POST', '/v1/external-contracts', body)).status;
    expect(await status(details)).toBe(400);
    expect(await status({ ...details, link: 'javascript:alert(1)' })).toBe(400);
    expect(await status({ ...details, link: 'https://example.com/1', expiresOn: '2026-02-01' })).toBe(400);
    expect(await status({ ...details, link: 'https://example.com/1', signedOn: '2026-02-30' })).toBe(400);
    expect(await status({ ...details, file: { fileName: 'page.pdf', contentBase64: Buffer.from('<html>').toString('base64') } })).toBe(409);
    expect(await status({ ...details, link: 'https://example.com/1' })).toBe(201);
  });

  it('keeps, replaces and removes the PDF, but never leaves a record with neither file nor link', async () => {
    const { send, add } = await setup(); const contract = await add({ ...details, file: pdf('one') }); const path = `/v1/external-contracts/${contract.id}`;
    const text = async () => (await send('GET', `${path}/file`)).text();
    expect(await (await send('PUT', path, { ...details, title: 'Renamed' })).json()).toMatchObject({ title: 'Renamed', file: { sha256: contract.file!.sha256 } });
    expect(await text()).toContain('one');
    await send('PUT', path, { ...details, file: pdf('two') }); expect(await text()).toContain('two');
    expect((await send('PUT', path, { ...details, file: null })).status).toBe(409); expect(await text()).toContain('two');
    expect(await (await send('PUT', path, { ...details, link: 'https://example.com/1', file: null })).json()).toMatchObject({ file: null });
    expect((await send('GET', `${path}/file`)).status).toBe(404);
    expect((await send('DELETE', path)).status).toBe(200); expect((await send('GET', path)).status).toBe(404);
  });

  it('stays inside one company and follows its roles', async () => {
    const { repository, send, add } = await setup(); const contract = await add({ ...details, file: pdf() });
    const me = await (await send('GET', '/v1/me')).json() as { id: string };
    const other = await repository.createCustomerEntity({ slug: 'other', legalName: 'Other ApS', businessAddress: null, registrationNumber: null, jurisdiction: null });
    const as = { 'x-bytecrunch-entity-id': other.id }; const path = `/v1/external-contracts/${contract.id}`;
    const membership = await repository.grantEntityMembership(me.id, other.id, ['administrator'], permissionsForEntityRoles(['administrator']));
    const switchTo = (role: 'contract_manager' | 'viewer') => repository.saveEntityMembership({ ...membership, roles: [role], permissions: permissionsForEntityRoles([role]) });
    const body = { ...details, link: 'https://example.com/1' };

    for (const [method, target, input] of [['GET', path], ['GET', `${path}/file`], ['PUT', path, body], ['DELETE', path]] as const) expect((await send(method, target, input, as)).status).toBe(404);
    expect(await (await send('GET', '/v1/external-contracts', undefined, as)).json()).toEqual([]);
    const theirs = await (await send('POST', '/v1/external-contracts', body, as)).json() as ExternalContract;

    await switchTo('contract_manager');
    expect((await send('PUT', `/v1/external-contracts/${theirs.id}`, body, as)).status).toBe(200);
    expect((await send('DELETE', `/v1/external-contracts/${theirs.id}`, undefined, as)).status).toBe(403);
    await switchTo('viewer');
    expect((await send('GET', `/v1/external-contracts/${theirs.id}`, undefined, as)).status).toBe(200);
    expect((await send('POST', '/v1/external-contracts', body, as)).status).toBe(403);
    expect((await send('GET', path)).status).toBe(200);
  });
});

it('lets the sender track dates on an agreement without showing them to the counterparty', async () => {
  const { app, send } = await setup();
  const agreement = await (await send('POST', '/v1/agreements', { title: 'NDA', templateKey: 'mutual-nda', parties: [{ role: 'counterparty', entity: { legalName: 'Acme Ltd' }, minimumSignatures: 1, participants: [{ email: 'sam@acme.test', role: 'signatory', required: true }] }] })).json() as { id: string; contentSha256: string; participants: Array<{ id: string; email: string }> };
  const dates = { expiresOn: '2028-01-31', renewsOn: null };
  expect(await (await send('PUT', `/v1/agreements/${agreement.id}/key-dates`, dates)).json()).toMatchObject({ keyDates: dates, contentSha256: agreement.contentSha256 });
  expect(await (await send('GET', `/v1/agreements/${agreement.id}`)).json()).toMatchObject({ keyDates: dates });
  expect((await send('PUT', `/v1/agreements/${agreement.id}/key-dates`, { expiresOn: 'soon' })).status).toBe(400);
  const { token } = await inviteByEmail(app, agreement.id, agreement.participants.find((item) => item.email === 'sam@acme.test')!.id);
  const exchange = await send('POST', '/public/invitations/exchange', { token });
  const session = await (await send('GET', '/public/session', undefined, { cookie: exchange.headers.get('set-cookie')!.split(';')[0]! })).json() as { agreement: { keyDates: unknown } };
  expect(session.agreement.keyDates).toBeNull();
});
