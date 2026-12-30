import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { Client } from 'pg';
import { AgreementSchema, permissionsForEntityRoles, type Agreement, type EntityRole, type ExternalContract, type Notification, type RecipientInboxItem } from '@bytecrunch/contracts-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { queueDateReminders } from './date-reminders.js';
import { queueSignerReminders } from './signer-reminders.js';
import { config } from './config.js';
import { MemoryRepository, PostgresRepository, type Repository } from './repository.js';
import { inviteByEmail } from './test-support.js';

const original = { ...config };
afterEach(() => { Object.assign(config, original); vi.restoreAllMocks(); });

/** In memory by default. Set TEST_DATABASE_URL to run the same tests on PostgreSQL, each in a database of its own. */
async function storage(): Promise<Repository> {
  const url = process.env.TEST_DATABASE_URL; if (!url) return new MemoryRepository();
  const name = `test_${randomUUID().replaceAll('-', '')}`; const client = new Client({ connectionString: url }); await client.connect(); await client.query(`CREATE DATABASE ${name}`); await client.end();
  const target = new URL(url); target.pathname = `/${name}`; return new PostgresRepository(target.toString());
}

async function setup() {
  Object.assign(config, { AUTH_MODE: 'oidc' }); vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const repository = await storage(); await repository.init(); const app = createApp(repository);
  const member = async (name: string, ...roles: EntityRole[]) => {
    const email = `${name.toLowerCase()}@example.com`; const account = await repository.findOrCreateAccountByEmail(email, name);
    const membership = await repository.grantEntityMembership(account.id, 'bytecrunch', roles, permissionsForEntityRoles(roles));
    const token = await new SignJWT({ email, emailVerified: true, name, scopes: [], platformIdentity: true }).setProtectedHeader({ alg: 'HS256' }).setSubject(`sub-${email}`).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
    const headers = { cookie: `bc_contracts_session=${token}`, 'x-bytecrunch-entity-id': 'bytecrunch' };
    const call = async <T = Agreement>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => { const response = await app.request(path, { method, headers: { ...headers, ...extra, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() as T & { message: string; error: string } }; };
    return { id: account.id, email, membership, headers, call };
  };
  const [ada, ben, cleo, vic] = [await member('Ada', 'administrator'), await member('Ben', 'contract_manager', 'signatory'), await member('Cleo', 'contract_manager', 'signatory'), await member('Vic', 'viewer')];
  type Member = typeof ada;
  const create = async (by: Member) => (await by.call('POST', '/v1/agreements', { title: 'NDA', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: { legalName: 'Other' }, minimumSignatures: 1, participants: [{ email: 'outside@other.example', name: 'Oda', role: 'signatory', required: true }] }] })).body;
  /** The other side opens its link and gives its details; `finish` returns the review unchanged. */
  const invite = async (by: Member, agreement: Agreement, finish = true) => {
    const recipient = agreement.participants.find((item) => item.email === 'outside@other.example')!;
    const signedIn = { request: (path: string, init: RequestInit) => app.request(path, { ...init, headers: by.headers }) } as unknown as typeof app;
    vi.mocked(console.log).mockRestore(); const { token } = await inviteByEmail(signedIn, agreement.id, recipient.id); vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const exchanged = await app.request('/public/invitations/exchange', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    const cookie = exchanged.headers.getSetCookie().map((item) => item.split(';')[0]!).join('; ');
    const call = async (method: string, path: string, body?: unknown) => { const response = await app.request(path, { method, headers: { cookie, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() as { agreement: Agreement; message: string } }; };
    expect((await call('POST', '/public/session/onboarding', { name: 'Oda', title: 'Director', capacity: 'director', authorityConfirmed: true, entity: { legalName: 'Other' } })).status).toBe(200);
    if (finish) expect((await call('POST', '/public/session/return-review', { message: '' })).status).toBe(200);
    return { call };
  };
  const stored = async (id: string) => (await repository.getAgreement('bytecrunch', id))!;
  const notes = async (person: Member) => (await person.call<Notification[]>('GET', '/v1/notifications')).body.map((item) => item.type);
  const sign = async (person: Member, id: string, extra: object = {}) => { const mine = (await stored(id)).participants.find((item) => item.personId === person.id); return person.call('POST', `/v1/agreements/${id}/sign`, { participantId: mine?.id ?? 'none', intentConfirmed: true, ...extra }); };
  const rules = async (value: object) => ada.call('PUT', '/v1/entity/contract-rules', { approvalRequired: false, approverAccountIds: [], newContractVisibility: 'company', ...value });
  return { app, repository, member, ada, ben, cleo, vic, create, invite, stored, notes, sign, rules };
}

describe('simultaneous saves', () => {
  it('refuses the second of two saves made from the same copy', async () => {
    const { repository, ben, create, stored } = await setup(); const { id } = await create(ben);
    const [first, second] = [await stored(id), await stored(id)]; first.title = 'First'; second.title = 'Second';
    const results = await Promise.allSettled([repository.saveAgreement(first), repository.saveAgreement(second)]);
    expect(results.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected']);
    const kept = results[0]!.status === 'fulfilled' ? first : second; expect(await stored(id)).toMatchObject({ title: kept.title, version: kept.version });
    // The copy that was saved can be saved again; the stale one cannot.
    await repository.saveAgreement(kept); await expect(repository.saveAgreement(kept === first ? second : first)).rejects.toThrow('Someone else changed');
  });

  it('never loses key dates that were saved on their own', async () => {
    const { repository, ben, create, stored } = await setup(); const { id } = await create(ben); const copy = await stored(id);
    await ben.call('PUT', `/v1/agreements/${id}/key-dates`, { expiresOn: '2030-01-01', renewsOn: null });
    copy.title = 'Renamed'; await repository.saveAgreement(copy);
    expect(await stored(id)).toMatchObject({ title: 'Renamed', keyDates: { expiresOn: '2030-01-01' } });
  });

  it('refuses a decision based on an older version, and signing a text that changed', async () => {
    const { ben, create, invite, sign } = await setup(); const agreement = await create(ben); await invite(ben, agreement); const path = `/v1/agreements/${agreement.id}`;
    expect(await ben.call('POST', `${path}/send-for-signature`, undefined, { 'if-match': `"${agreement.version}"` })).toMatchObject({ status: 409, body: { error: 'agreement_changed' } });
    const current = (await ben.call('GET', path)).body;
    expect((await ben.call('POST', `${path}/send-for-signature`, undefined, { 'if-match': `"${current.version}"` })).status).toBe(200);
    expect(await sign(ben, agreement.id, { contentSha256: 'a'.repeat(64) })).toMatchObject({ status: 409, body: { error: 'agreement_changed' } });
    expect((await sign(ben, agreement.id, { contentSha256: current.contentSha256 })).status).toBe(200);
  });

  it('keeps both sets of redlines when two colleagues edit the text from the same copy', async () => {
    const { ben, cleo, create, invite, stored } = await setup(); const agreement = await create(ben); await invite(ben, agreement); const path = `/v1/agreements/${agreement.id}/review-draft`;
    const { content } = await stored(agreement.id); const [one, two] = content.split(/\s+/).filter((item) => /^[a-z]{7,}$/.test(item) && content.split(item).length === 2);
    expect((await ben.call('PUT', path, { content: content.replace(one!, 'BENWORD') })).status).toBe(200);
    expect((await cleo.call('PUT', path, { content: content.replace(two!, 'CLEOWORD'), base: content })).status).toBe(200);
    // The same passage cannot be merged, so the later save is refused and Ben's stays.
    expect(await cleo.call('PUT', path, { content: content.replace(one!, 'OTHER'), base: content })).toMatchObject({ status: 409, body: { error: 'agreement_changed' } });
    const open = (await stored(agreement.id)).suggestions.filter((item) => item.status === 'open'); const text = open.map((item) => item.replacementText).join(' ');
    expect(text).toContain('BENWORD'); expect(text).toContain('CLEOWORD');
    // Cleo now sees both, and edits further on top of them, including Ben's own redline.
    expect((await cleo.call('PUT', path, { content: content.replace(one!, 'BENWORD').replace(two!, 'CLEOWORDS') })).status).toBe(200);
    expect((await stored(agreement.id)).suggestions.map((item) => [item.authorSubjectId, item.replacementText]).sort()).toEqual([[ben.id, 'BENWORD'], [cleo.id, 'CLEOWORDS']].sort());
    const edited = content.replace(one!, 'BENWORDS').replace(two!, 'CLEOWORDS'); expect((await cleo.call('PUT', path, { content: edited })).status).toBe(200);
    const last = (await stored(agreement.id)).suggestions; expect(new Set(last.map((item) => item.authorSubjectId))).toEqual(new Set([cleo.id]));
    expect([...last].sort((a, b) => b.anchor!.start - a.anchor!.start).reduce((text, item) => text.slice(0, item.anchor!.start) + item.replacementText + text.slice(item.anchor!.end), content)).toBe(edited);
  });

  it('never drops or repeats text when edits run across redlines of either side', async () => {
    const { ben, cleo, create, invite, stored } = await setup(); const agreement = await create(ben); const outside = await invite(ben, agreement, false);
    const shown = async () => { const { content, suggestions } = await stored(agreement.id); return suggestions.filter((item) => item.status === 'open').sort((a, b) => b.anchor!.start - a.anchor!.start).reduce((text, item) => text.slice(0, item.anchor!.start) + item.replacementText + text.slice(item.anchor!.end), content); };
    let seed = 7; const pick = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below; };
    const edit = (text: string, step: number) => { const words = text.split(' '); const at = 1 + pick(words.length - 5); words.splice(at, pick(4), ...(pick(4) ? [`new${step}`, `word${step}`].slice(0, 1 + pick(2)) : [])); return words.join(' '); };
    for (let step = 0; step < 8; step++) { const next = edit(await shown(), step); expect((await outside.call('PUT', '/public/session/review-draft', { content: next })).status).toBe(200); expect(await shown()).toBe(next); }
    expect((await outside.call('POST', '/public/session/return-review', { message: '' })).status).toBe(200);
    for (let step = 8; step < 48; step++) { const next = edit(await shown(), step); expect((await (step % 3 ? ben : cleo).call('PUT', `/v1/agreements/${agreement.id}/review-draft`, { content: next })).status).toBe(200); expect(await shown(), `step ${step}`).toBe(next); }
  });

  it('refuses an edit to a contract signed elsewhere that a colleague changed first', async () => {
    const { ben, cleo } = await setup(); const details = { title: 'Lease', counterparty: 'Acme', platform: 'DocuSign', signedOn: '2026-01-01', link: 'https://example.com/1' };
    const contract = (await ben.call<ExternalContract>('POST', '/v1/external-contracts', details)).body; const path = `/v1/external-contracts/${contract.id}`;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await cleo.call('PUT', path, { ...details, title: 'Lease 2', basedOnUpdatedAt: contract.updatedAt })).status).toBe(200);
    expect((await ben.call('PUT', path, { ...details, notes: 'Mine', basedOnUpdatedAt: contract.updatedAt })).body.error).toBe('agreement_changed');
    expect((await ben.call<ExternalContract>('GET', path)).body).toMatchObject({ title: 'Lease 2', notes: null });
  });
});

describe('who signs for the company', () => {
  it('lets several chosen colleagues sign, and only them', async () => {
    const { ben, cleo, ada, vic, create, invite, stored, notes, sign } = await setup(); const agreement = await create(ben); const outside = await invite(ben, agreement); const path = `/v1/agreements/${agreement.id}`;
    expect((await ben.call('PUT', `${path}/signers`, { accountIds: [vic.id] })).body.message).toContain('Vic cannot sign');
    expect((await ben.call('PUT', `${path}/signers`, { accountIds: [cleo.id, ada.id] })).status).toBe(200);
    expect((await ben.call('POST', `${path}/send-for-signature`)).status).toBe(200);
    expect(await notes(cleo)).toContain('signature.requested');
    expect((await sign(ben, agreement.id)).status).toBe(409);
    expect((await outside.call('POST', '/public/session/sign', { intentConfirmed: true })).status).toBe(200);
    expect((await sign(cleo, agreement.id)).body.status).toBe('partially_signed');
    expect((await sign(ada, agreement.id)).body.status).toBe('executed');
    // The owner did not sign, and still hears about it.
    expect(await notes(ben)).toEqual(expect.arrayContaining(['signature.completed', 'agreement.executed']));
    expect((await stored(agreement.id)).participants.find((item) => item.personId === ben.id)).toMatchObject({ role: 'owner', status: 'reviewed', signature: null });
  });

  it('makes the frozen document again when signers change before anyone signed, and refuses afterwards', async () => {
    const { ben, cleo, create, invite, stored, sign, repository } = await setup(); const agreement = await create(ben); await invite(ben, agreement); const path = `/v1/agreements/${agreement.id}`;
    await ben.call('POST', `${path}/send-for-signature`); const before = await stored(agreement.id);
    expect((await ben.call('PUT', `${path}/signers`, { accountIds: [cleo.id] })).status).toBe(200); const after = await stored(agreement.id);
    expect(after).toMatchObject({ status: 'out_for_signature', revision: before.revision + 1, contentSha256: before.contentSha256, signingEnvelope: { status: 'active', revision: before.revision + 1 } });
    expect(after.signingEnvelope!.signingArtifactSha256).not.toBe(before.signingEnvelope!.signingArtifactSha256);
    expect((await repository.listAgreementArtifacts('bytecrunch', agreement.id)).filter((item) => item.kind === 'signing_pdf')).toHaveLength(2);
    expect((await sign(cleo, agreement.id)).status).toBe(200);
    expect((await ben.call('PUT', `${path}/signers`, { accountIds: [ben.id] })).body.message).toContain('already signed');
  });

  it('does not open signing while a company signer cannot sign', async () => {
    const { repository, ben, create, invite, stored } = await setup(); const agreement = await create(ben); const outside = await invite(ben, agreement, false);
    await repository.saveEntityMembership({ ...ben.membership, roles: ['contract_manager'], permissions: permissionsForEntityRoles(['contract_manager']) });
    const refused = await outside.call('POST', '/public/session/approve-for-signature'); expect(refused.status).toBe(409); expect(refused.body.message).not.toContain('Ben');
    await outside.call('POST', '/public/session/return-review', { message: '' });
    expect((await ben.call('POST', `/v1/agreements/${agreement.id}/send-for-signature`)).body.message).toContain('Ben cannot sign');
    expect((await stored(agreement.id)).status).toBe('in_review');
  });
});

describe('handing a contract over', () => {
  it('moves responsibility and notifications to the new owner', async () => {
    const { ada, ben, cleo, vic, create, invite, notes } = await setup(); const agreement = await create(ben); const path = `/v1/agreements/${agreement.id}/owner`;
    expect((await cleo.call('PUT', path, { accountId: cleo.id })).status).toBe(403);
    expect((await ben.call('PUT', path, { accountId: vic.id })).body.message).toContain('Vic cannot work on contracts');
    expect((await ben.call('PUT', path, { accountId: cleo.id })).body.ownerAccountId).toBe(cleo.id);
    expect(await notes(cleo)).toEqual(['agreement.assigned']);
    expect((await cleo.call<RecipientInboxItem[]>('GET', '/v1/my-work')).body).toMatchObject([{ agreementId: agreement.id, participantRole: 'owner' }]);
    await invite(ben, agreement); expect(await notes(cleo)).toContain('review.returned'); expect(await notes(ben)).not.toContain('review.returned');
    // An administrator can take over from someone who left.
    expect((await ada.call('PUT', path, { accountId: ada.id })).status).toBe(200);
    const history = (await ada.call<Array<{ type: string; actorName: string; detail: string }>>('GET', `/v1/agreements/${agreement.id}/audit-events`)).body;
    expect(history).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'agreement.owner_changed', actorName: 'Ben', detail: 'New owner: Cleo' })]));
  });

  it('tells the administrators when the owner has left', async () => {
    const { repository, ada, ben, cleo, create, invite, notes } = await setup(); const agreement = await create(ben);
    const outside = await invite(ben, agreement, false); await repository.saveEntityMembership({ ...ben.membership, status: 'suspended' });
    await outside.call('POST', '/public/session/return-review', { message: '' });
    expect(await notes(ada)).toEqual(['review.returned']); expect(await notes(cleo)).toEqual([]);
  });
});

describe('who can see a contract', () => {
  it('hides a restricted contract everywhere from those not on it', async () => {
    const { ada, ben, cleo, vic, create, stored } = await setup(); const agreement = await create(ben); const path = `/v1/agreements/${agreement.id}`;
    expect((await vic.call('GET', path)).status).toBe(200);
    expect((await cleo.call('PUT', `${path}/access`, { visibility: 'restricted', accountIds: [] })).status).toBe(403);
    expect((await ben.call('PUT', `${path}/access`, { visibility: 'restricted', accountIds: [vic.id] })).status).toBe(200);
    for (const [method, target, body] of [['GET', path], ['GET', `${path}/preview`], ['GET', `${path}/audit-events`], ['GET', `${path}/artifacts`], ['GET', `${path}/invitations`], ['POST', `${path}/comments`, { body: 'Hi' }], ['PUT', `${path}/key-dates`, { expiresOn: '2030-01-01' }], ['PUT', `${path}/owner`, { accountId: cleo.id }], ['PUT', `${path}/signers`, { accountIds: [cleo.id] }], ['POST', `${path}/approval`, { approverAccountIds: [ada.id] }], ['POST', `${path}/send-for-signature`], ['POST', `${path}/sign`, {}]] as const) expect((await cleo.call(method, target, body)).status, `${method} ${target}`).toBe(404);
    expect((await stored(agreement.id)).keyDates).toBeNull();
    const seenBy = async (person: typeof ada) => (await person.call<Agreement[]>('GET', '/v1/agreements')).body.map((item) => item.id);
    expect(await seenBy(cleo)).toEqual([]); for (const person of [ada, ben, vic]) expect(await seenBy(person)).toEqual([agreement.id]);
    // Being asked to sign or approve opens it.
    await ben.call('PUT', `${path}/signers`, { accountIds: [cleo.id] }); expect((await cleo.call('GET', path)).status).toBe(200); expect((await ben.call('GET', path)).status).toBe(200);
  });

  it('applies to contracts signed elsewhere, and the company chooses the default', async () => {
    const { ada, ben, cleo, create, rules } = await setup(); expect((await rules({ newContractVisibility: 'restricted' })).status).toBe(200);
    expect((await ben.call('PUT', '/v1/entity/contract-rules', { approvalRequired: false, approverAccountIds: [], newContractVisibility: 'company' })).status).toBe(403);
    const agreement = await create(ben); expect((await cleo.call('GET', `/v1/agreements/${agreement.id}`)).status).toBe(404);
    const contract = (await ben.call<ExternalContract>('POST', '/v1/external-contracts', { title: 'Lease', counterparty: 'Acme', platform: 'DocuSign', signedOn: '2026-01-01', link: 'https://example.com/1' })).body; const path = `/v1/external-contracts/${contract.id}`;
    expect((await cleo.call('GET', path)).status).toBe(404); expect((await cleo.call('GET', `${path}/file`)).status).toBe(404); expect((await cleo.call('PUT', `${path}/access`, { visibility: 'company', accountIds: [] })).status).toBe(404);
    expect((await cleo.call('GET', '/v1/external-contracts')).body).toEqual([]);
    expect((await ada.call('PUT', `${path}/owner`, { accountId: cleo.id })).status).toBe(200);
    expect((await cleo.call('GET', path)).status).toBe(200); expect((await ben.call('GET', path)).status).toBe(404);
  });

  it('shows the counterparty nothing about owners, access or approvals', async () => {
    const { ada, ben, cleo, create, invite } = await setup(); const agreement = await create(ben); const path = `/v1/agreements/${agreement.id}`;
    await ben.call('PUT', `${path}/access`, { visibility: 'restricted', accountIds: [cleo.id] }); await ben.call('POST', `${path}/approval`, { approverAccountIds: [ada.id], message: 'Secret note' });
    const outside = await invite(ben, agreement); const view = JSON.stringify((await outside.call('GET', '/public/session')).body);
    for (const secret of ['Secret note', cleo.id, ada.id]) expect(view).not.toContain(secret);
    expect((await outside.call('GET', '/public/session')).body.agreement).toMatchObject({ approvals: [], ownerAccountId: null, access: { visibility: 'company', accountIds: [] } });
  });
});

describe('internal approval', () => {
  it('holds back sending and signing until everyone asked has approved this exact text', async () => {
    const { ada, ben, cleo, vic, create, invite, notes, sign, stored } = await setup(); const agreement = await create(ben); await invite(ben, agreement); const path = `/v1/agreements/${agreement.id}`;
    expect((await ben.call('POST', `${path}/approval`, { approverAccountIds: [ben.id] })).body.message).toContain('your own request');
    expect((await ben.call('POST', `${path}/approval`, { approverAccountIds: [vic.id, cleo.id], message: 'Please check the term.' })).status).toBe(201);
    expect((await vic.call<RecipientInboxItem[]>('GET', '/v1/my-work')).body).toMatchObject([{ agreementId: agreement.id, action: 'approve' }]); expect(await notes(vic)).toEqual(['approval.requested']);
    const { contentSha256 } = await stored(agreement.id); const decide = (person: typeof ada, decision: string, note = '', hash = contentSha256) => person.call('POST', `${path}/approval/decision`, { decision, note, contentSha256: hash });
    expect((await decide(ada, 'approved')).status).toBe(403); expect((await decide(vic, 'changes_requested')).status).toBe(400);
    expect((await decide(vic, 'approved', '', 'b'.repeat(64))).body.error).toBe('agreement_changed');
    expect((await decide(vic, 'approved')).status).toBe(200); expect((await decide(vic, 'approved')).status).toBe(409);
    expect((await ben.call('POST', `${path}/send-for-signature`)).body.message).toBe('Waiting for approval from Cleo.');
    expect((await decide(cleo, 'changes_requested', 'Shorten the term.')).status).toBe(200); expect(await notes(ben)).toEqual(expect.arrayContaining(['approval.decided', 'review.returned']));
    expect((await ben.call('POST', `${path}/prepare-for-signature`)).body.message).toContain('Cleo asked for changes');
    await ben.call('POST', `${path}/approval`, { approverAccountIds: [cleo.id] }); await decide(cleo, 'approved');
    expect((await ben.call('POST', `${path}/send-for-signature`)).status).toBe(200); expect((await sign(ben, agreement.id)).status).toBe(200);
  });

  it('is left behind by any change to the text', async () => {
    const { ada, ben, create, invite, stored } = await setup(); const agreement = await create(ben); const outside = await invite(ben, agreement, false); const path = `/v1/agreements/${agreement.id}`;
    await ben.call('POST', `${path}/approval`, { approverAccountIds: [ada.id] }); await ada.call('POST', `${path}/approval/decision`, { decision: 'approved', contentSha256: (await stored(agreement.id)).contentSha256 });
    const { content } = await stored(agreement.id); const word = content.split(/\s+/).find((item) => item.length > 6 && content.split(item).length === 2)!;
    const suggested = await outside.call('POST', '/public/session/suggestions', { originalText: word, replacementText: 'altered', comment: '' }); expect(suggested.status).toBe(200);
    await outside.call('POST', '/public/session/return-review', { message: '' });
    expect((await ben.call('POST', `${path}/suggestions/${suggested.body.agreement.suggestions[0]!.id}/resolve`, { resolution: 'accepted' })).status).toBe(200);
    expect((await ben.call('POST', `${path}/send-for-signature`)).body.message).toContain('changed after approval was requested');
    // Without a company rule, asking was a choice, and so is taking it back.
    expect((await ben.call('DELETE', `${path}/approval`)).status).toBe(200); expect((await ben.call('POST', `${path}/send-for-signature`)).status).toBe(200);
  });

  it('can be required by the company, from someone on its list', async () => {
    const { ada, ben, cleo, vic, create, invite, sign, rules, stored } = await setup(); expect((await rules({ approvalRequired: true })).status).toBe(400);
    const agreement = await create(ben); const outside = await invite(ben, agreement, false); expect((await rules({ approvalRequired: true, approverAccountIds: [vic.id] })).status).toBe(200); const path = `/v1/agreements/${agreement.id}`;
    // The other side may sign first; the company still needs its own approval.
    expect((await outside.call('POST', '/public/session/approve-for-signature')).status).toBe(200); expect((await outside.call('POST', '/public/session/sign', { intentConfirmed: true })).status).toBe(200);
    expect((await sign(ben, agreement.id)).body.message).toContain('requires approval');
    expect((await ben.call('POST', `${path}/approval`, { approverAccountIds: [cleo.id] })).body.message).toContain('approver list');
    expect((await ben.call('POST', `${path}/approval`, { approverAccountIds: [vic.id] })).status).toBe(201);
    await vic.call('POST', `${path}/approval/decision`, { decision: 'approved', contentSha256: (await stored(agreement.id)).contentSha256 });
    expect((await sign(ben, agreement.id)).body.status).toBe('executed'); void ada;
  });
});

describe('contracts from before owners, access and approvals existed', () => {
  it('open for everyone, belong to their creator, and can still be saved, handed over and signed', async () => {
    const { repository, ben, cleo, vic, create, invite, sign, stored } = await setup(); const agreement = await create(ben); await invite(ben, agreement); await ben.call('POST', `/v1/agreements/${agreement.id}/send-for-signature`);
    const old = JSON.parse(JSON.stringify(await stored(agreement.id))) as Record<string, unknown>; for (const key of ['version', 'ownerAccountId', 'access', 'approvals']) delete old[key];
    if (repository instanceof PostgresRepository) await (repository as unknown as { pool: { query: (sql: string, values: unknown[]) => Promise<unknown> } }).pool.query('UPDATE agreements SET payload = $1 WHERE id = $2', [JSON.stringify(old), agreement.id]);
    else (repository as unknown as { agreements: Agreement[] }).agreements = [AgreementSchema.parse(old)];
    expect((await vic.call('GET', `/v1/agreements/${agreement.id}`)).body).toMatchObject({ version: 0, ownerAccountId: null, access: { visibility: 'company' }, approvals: [] });
    expect((await ben.call('PUT', `/v1/agreements/${agreement.id}/owner`, { accountId: cleo.id })).status).toBe(200);
    expect((await sign(ben, agreement.id)).status).toBe(200); expect(await stored(agreement.id)).toMatchObject({ status: 'partially_signed', ownerAccountId: cleo.id });
  });
});

describe('company signers who open an emailed link', () => {
  it('still need the approval the company requires', async () => {
    const { app, ben, cleo, create, invite, rules, stored } = await setup(); const agreement = await create(ben); const { id } = agreement; await invite(ben, agreement);
    expect((await ben.call('POST', `/v1/agreements/${id}/send-for-signature`)).status).toBe(200);
    await rules({ approvalRequired: true, approverAccountIds: [cleo.id] });
    const signedIn = { request: (path: string, init: RequestInit) => app.request(path, { ...init, headers: ben.headers }) } as unknown as typeof app;
    vi.mocked(console.log).mockRestore(); const { token } = await inviteByEmail(signedIn, id, agreement.participants.find((item) => item.personId === ben.id)!.id); vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const exchanged = await app.request('/public/invitations/exchange', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    const cookie = exchanged.headers.getSetCookie().map((item) => item.split(';')[0]!).join('; ');
    const signed = await app.request('/public/session/sign', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ intentConfirmed: true }) });
    expect(signed.status).toBe(409); expect(((await signed.json()) as { message: string }).message).toContain('requires approval');
    expect((await stored(id)).participants.find((item) => item.personId === ben.id)!.status).not.toBe('signed');
  });
});

describe('limited contracts and approval in the work that runs over many contracts', () => {
  it('keeps a limited contract out of the exports and date reminders of others', async () => {
    const { repository, app, ada, ben, cleo, create, stored, notes } = await setup(); const agreement = await create(ben);
    const lease = (await ben.call<ExternalContract>('POST', '/v1/external-contracts', { title: 'Secret lease', counterparty: 'Acme', platform: 'DocuSign', signedOn: '2026-01-01', link: 'https://example.com/1', expiresOn: '2026-07-01' })).body;
    for (const path of [`/v1/agreements/${agreement.id}/access`, `/v1/external-contracts/${lease.id}/access`]) expect((await ben.call('PUT', path, { visibility: 'restricted', accountIds: [] })).status).toBe(200);
    const contracts = [{ kind: 'agreement', id: agreement.id }, { kind: 'external', id: lease.id }];
    const exported = async (by: typeof ada) => { const response = await app.request('/v1/contracts/export', { method: 'POST', headers: { ...by.headers, 'content-type': 'application/json' }, body: JSON.stringify({ contracts }) }); expect(response.status).toBe(200); return Buffer.from(await response.arrayBuffer()).toString('latin1'); };
    for (const [person, sees] of [[cleo, false], [ben, true], [ada, true]] as const) { const zip = await exported(person); expect(zip.includes('Secret lease/')).toBe(sees); expect(zip.includes('NDA/')).toBe(sees); }

    await ben.call('PUT', `/v1/agreements/${agreement.id}/key-dates`, { expiresOn: '2026-07-01', renewsOn: null }); await repository.saveAgreement({ ...await stored(agreement.id), status: 'executed' });
    await queueDateReminders(repository, '2026-06-01'); const expiring = async (person: typeof ada) => (await notes(person)).filter((type) => type === 'contract.expiring').length;
    expect([await expiring(cleo), await expiring(ben), await expiring(ada)]).toEqual([0, 2, 2]);
  });

  it('reminds the colleague chosen to sign, once the contract is approved, and nobody after it is cancelled', async () => {
    const { repository, ada, ben, cleo, create, invite, stored, notes, rules } = await setup(); const agreement = await create(ben); const path = `/v1/agreements/${agreement.id}`; await invite(ben, agreement);
    expect((await ben.call('PUT', `${path}/signers`, { accountIds: [cleo.id] })).status).toBe(200); expect((await ben.call('POST', `${path}/send-for-signature`)).status).toBe(200);
    const reminded = async (person: typeof ada) => (await notes(person)).filter((type) => type === 'signature.reminder').length; const day = 86_400_000;
    await rules({ approvalRequired: true, approverAccountIds: [ada.id] }); expect(await queueSignerReminders(repository, Date.now() + 3 * day)).toBe(1); expect(await reminded(cleo)).toBe(0);
    await ben.call('POST', `${path}/approval`, { approverAccountIds: [ada.id] }); await ada.call('POST', `${path}/approval/decision`, { decision: 'approved', contentSha256: (await stored(agreement.id)).contentSha256 });
    expect(await queueSignerReminders(repository, Date.now() + 3 * day)).toBe(1); expect([await reminded(cleo), await reminded(ben)]).toEqual([1, 0]);
    expect((await cleo.call('POST', `${path}/void`, { reason: 'No longer needed' })).status).toBe(200); expect(await queueSignerReminders(repository, Date.now() + 8 * day)).toBe(0);
    // The owner hears about it, although a colleague was the signer.
    expect(await notes(ben)).toContain('agreement.voided');
  });
});
