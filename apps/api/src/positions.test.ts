import { describe, expect, it } from 'vitest';
import { permissionsForEntityRoles, type CompanyPositions, type EntityRole } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { MemoryRepository } from './repository.js';
import { inviteByEmail } from './test-support.js';

const path = '/v1/entity/positions';
const cap = { topic: 'Liability cap', standard: 'Fees paid in the last 12 months', fallback: 'SECRET-FALLBACK twice the fees', never: 'SECRET-LIMIT unlimited liability' };

async function setup() {
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const send = (method: string, target: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(target, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const read = async (headers?: Record<string, string>) => await (await send('GET', path, undefined, headers)).json() as CompanyPositions;
  return { repository, app, send, read };
}

describe('company positions', () => {
  it('starts empty, saves the whole list, and never overwrites a colleague unseen', async () => {
    const { send, read } = await setup();
    expect(await read()).toEqual({ positions: [], updatedBy: null, updatedAt: null });
    const first = await (await send('PUT', path, { positions: [cap, { topic: ' Payment ', standard: '30 days', never: ' ' }], updatedAt: null })).json() as CompanyPositions;
    expect(first.positions[1]).toMatchObject({ topic: 'Payment', standard: '30 days', fallback: null });
    expect(first.updatedBy).toContain('@'); expect(await read()).toEqual(first);

    expect((await send('PUT', path, { positions: [], updatedAt: null })).status).toBe(409);
    const second = await (await send('PUT', path, { positions: [cap], updatedAt: first.updatedAt })).json() as CompanyPositions;
    expect(second.updatedAt! > first.updatedAt!).toBe(true);
    expect((await send('PUT', path, { positions: [], updatedAt: first.updatedAt })).status).toBe(409);
    expect((await read()).positions).toEqual([cap]);
  });

  it('refuses topics listed twice, empty positions and oversized lists', async () => {
    const { send } = await setup(); const status = async (positions: unknown) => (await send('PUT', path, { positions, updatedAt: null })).status;
    expect(await status([cap, { ...cap, topic: 'liability CAP' }])).toBe(400);
    expect(await status([{ topic: 'Payment', standard: ' ' }])).toBe(400);
    expect(await status(Array.from({ length: 61 }, (_, index) => ({ topic: `T${index}`, standard: 'x' })))).toBe(400);
  });

  it('stays inside one company, is read by every role and changed by administrators only', async () => {
    const { repository, send, read } = await setup(); await send('PUT', path, { positions: [cap], updatedAt: null });
    const me = await (await send('GET', '/v1/me')).json() as { id: string };
    const other = await repository.createCustomerEntity({ slug: 'other', legalName: 'Other ApS', businessAddress: null, registrationNumber: null, jurisdiction: null });
    const as = { 'x-bytecrunch-entity-id': other.id };
    expect((await send('GET', path, undefined, as)).status).toBe(403);
    const membership = await repository.grantEntityMembership(me.id, other.id, ['administrator'], permissionsForEntityRoles(['administrator']));
    expect((await read(as)).positions).toEqual([]);
    const theirs = await (await send('PUT', path, { positions: [{ topic: 'Law', standard: 'Danish' }], updatedAt: null }, as)).json() as CompanyPositions;
    expect((await read()).positions).toEqual([cap]);
    for (const role of ['template_manager', 'contract_manager', 'signatory', 'viewer'] satisfies EntityRole[]) {
      await repository.saveEntityMembership({ ...membership, roles: [role], permissions: permissionsForEntityRoles([role]) });
      expect((await read(as)).positions).toHaveLength(1);
      expect((await send('PUT', path, { positions: [], updatedAt: theirs.updatedAt }, as)).status).toBe(403);
    }
  });

  it('never reaches the other party', async () => {
    const { app, send } = await setup(); await send('PUT', path, { positions: [cap], updatedAt: null });
    const agreement = await (await send('POST', '/v1/agreements', { title: 'NDA', templateKey: 'mutual-nda', parties: [{ role: 'counterparty', entity: { legalName: 'Acme Ltd' }, minimumSignatures: 1, participants: [{ email: 'sam@acme.test', role: 'signatory', required: true }] }] })).json() as { id: string; participants: Array<{ id: string; email: string }> };
    const { token } = await inviteByEmail(app, agreement.id, agreement.participants.find((item) => item.email === 'sam@acme.test')!.id);
    const exchange = await send('POST', '/public/invitations/exchange', { token }); expect(exchange.status).toBe(200);
    const cookie = exchange.headers.get('set-cookie')!.split(';')[0]!;
    const session = await send('GET', '/public/session', undefined, { cookie }); expect(session.status).toBe(200);
    for (const text of [await exchange.text(), await session.text()]) expect(text).not.toContain('SECRET-');
  });
});
