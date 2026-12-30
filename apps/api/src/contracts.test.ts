import { afterEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { permissionsForEntityRoles, type Agreement, type ContractDeletion, type ContractDeletionResult, type ContractRef, type ExternalContract } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { artifactStorage } from './artifact-storage.js';
import { removePendingFiles } from './contract-deletion.js';
import { csvCell, exportContracts } from './contract-export.js';
import { deliverNotificationOutbox } from './notifications.js';
import { MemoryRepository, PostgresRepository } from './repository.js';
import { inviteByEmail } from './test-support.js';

const YEAR = 365 * 24 * 60 * 60 * 1000;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function setup() {
  // Set TEST_DATABASE_URL to an empty database to run the same tests against PostgreSQL.
  const repository = process.env.TEST_DATABASE_URL ? new PostgresRepository(process.env.TEST_DATABASE_URL) : new MemoryRepository();
  await repository.init(); const app = createApp(repository);
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const draft = async (title: string) => await (await send('POST', '/v1/agreements', { title, templateKey: 'mutual-nda', parties: [{ role: 'counterparty', entity: { legalName: 'Acme Ltd' }, minimumSignatures: 1, participants: [{ email: 'sam@acme.test', role: 'signatory', required: true }] }] })).json() as Agreement;
  const external = async (title: string) => await (await send('POST', '/v1/external-contracts', { title, counterparty: 'Acme Ltd', platform: 'DocuSign', signedOn: '2026-03-01', file: { fileName: 'msa.pdf', contentBase64: Buffer.from('%PDF-1.7\nmsa').toString('base64') } })).json() as ExternalContract;
  const executed = async (title: string) => {
    const agreement = await draft(title); const invited = await inviteByEmail(app, agreement.id, agreement.participants.find((item) => item.email === 'sam@acme.test')!.id);
    const cookie = (await send('POST', '/public/invitations/exchange', { token: invited.token })).headers.get('set-cookie')!.split(';')[0]!;
    await send('POST', '/public/session/onboarding', { name: 'Sam', title: 'Director', capacity: 'director', authorityConfirmed: true, entity: { legalName: 'Acme Ltd' } }, { cookie });
    await send('POST', '/public/session/approve-for-signature', undefined, { cookie });
    expect((await send('POST', '/public/session/sign', { intentConfirmed: true }, { cookie })).status).toBe(200);
    const signed = await (await send('POST', `/v1/agreements/${agreement.id}/sign`, { participantId: agreement.createdByParticipantId, intentConfirmed: true })).json() as Agreement;
    expect(signed.status).toBe('executed'); return { agreement: signed, cookie };
  };
  const remove = async (contracts: ContractRef[], check = false) => await (await send('POST', check ? '/v1/contracts/delete/check' : '/v1/contracts/delete', { contracts, ...(check ? {} : { confirmation: 'DELETE_PERMANENTLY' }) })).json() as ContractDeletionResult[];
  const unzip = async (contracts: ContractRef[]) => unzipSync(new Uint8Array(await (await send('POST', '/v1/contracts/export', { contracts })).arrayBuffer()));
  return { repository, app, send, draft, external, executed, remove, unzip };
}
const agreementRef = ({ id }: { id: string }): ContractRef => ({ kind: 'agreement', id });
const externalRef = ({ id }: { id: string }): ContractRef => ({ kind: 'external', id });
const flush = async (repository: MemoryRepository) => { vi.spyOn(console, 'log').mockImplementation(() => undefined); await deliverNotificationOutbox(repository); };

describe('exporting contracts', () => {
  it('puts both kinds in one ZIP with their files and a list', async () => {
    const { draft, external, executed, unzip, send } = await setup();
    const { agreement } = await executed('Signed NDA'); const plan = await draft('=cmd/plan: "A"'); const same = await draft('signed nda'); const msa = await external('Acme MSA');
    const files = await unzip([agreementRef(agreement), agreementRef(plan), agreementRef(same), externalRef(msa), agreementRef({ id: 'agr_missing' })]);
    const names = Object.keys(files);
    expect(names).toEqual(expect.arrayContaining(['Signed NDA/signed-nda-executed.pdf', 'Signed NDA/signed-nda-completion-certificate.pdf', 'Signed NDA/internal/audit-trail.json', 'signed nda (2)/internal/agreement.json', 'Acme MSA/msa.pdf', 'contracts.csv']));
    expect(names.filter((name) => name.startsWith('Signed NDA/evidence/'))).toHaveLength(4);
    expect(names.some((name) => name.startsWith('Signed NDA/') && name.includes('not the signed copy'))).toBe(false);
    expect(names.some((name) => /^signed nda \(2\)\/.*not the signed copy\.pdf$/.test(name))).toBe(true);
    const artifacts = await (await send('GET', `/v1/agreements/${agreement.id}/artifacts`)).json() as Array<{ id: string; kind: string }>;
    const original = await (await send('GET', `/v1/agreements/${agreement.id}/artifacts/${artifacts.find((item) => item.kind === 'executed_pdf')!.id}/content`)).arrayBuffer();
    expect(Buffer.from(files['Signed NDA/signed-nda-executed.pdf']!).equals(Buffer.from(original))).toBe(true);
    expect(strFromU8(files['Acme MSA/msa.pdf']!)).toBe('%PDF-1.7\nmsa');
    const csv = strFromU8(files['contracts.csv']!).split('\r\n'); expect(csv).toHaveLength(7);
    expect(csv[1]).toContain('"Signed NDA","Acme Ltd","executed"'); expect(csv[2]).toContain(`"'=cmd/plan: ""A"""`); expect(csv[5]).toContain('Not found');
  });

  it('leaves out the other party’s unsent review work', async () => {
    const { app, draft, send, unzip } = await setup(); const agreement = await draft('In review');
    const invited = await inviteByEmail(app, agreement.id, agreement.participants.find((item) => item.email === 'sam@acme.test')!.id);
    const cookie = (await send('POST', '/public/invitations/exchange', { token: invited.token })).headers.get('set-cookie')!.split(';')[0]!;
    await send('POST', '/public/session/onboarding', { name: 'Sam', title: 'Director', capacity: 'director', authorityConfirmed: true, entity: { legalName: 'Acme Ltd' } }, { cookie });
    expect((await send('POST', '/public/session/comments', { body: 'Private note, not sent yet' }, { cookie })).status).toBeLessThan(300);
    const files = await unzip([agreementRef(agreement)]);
    expect(Object.values(files).map((file) => strFromU8(file)).join('')).not.toContain('Private note');
  });

  it('carries on when a file cannot be read or the ZIP would get too large', async () => {
    const { repository, external, unzip } = await setup(); const [first, second] = [await external('First'), await external('Second')];
    const { tenantId } = first; const size = first.file!.sizeBytes;
    const small = unzipSync(new Uint8Array(await new Response(exportContracts(repository, { id: 'me', tenantId }, [externalRef(first), externalRef(second)], (item) => item, size)).arrayBuffer()));
    expect(small['First/msa.pdf']).toBeDefined(); expect(small['Second/msa.pdf']).toBeUndefined(); expect(strFromU8(small['contracts.csv']!)).toContain('too large');
    vi.spyOn(artifactStorage(), 'get').mockRejectedValueOnce(new Error('disk')); vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const files = await unzip([externalRef(first), externalRef(second)]);
    expect(files['First/msa.pdf']).toBeUndefined(); expect(files['Second/msa.pdf']).toBeDefined(); expect(strFromU8(files['contracts.csv']!)).toContain('could not be added');
  });

  it('never lets a value run as a spreadsheet formula', () => {
    for (const value of ['=1', '+1', '-1', '@a', '\t=1', ' =1']) expect(csvCell(value)).toBe(`"'${value}"`);
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
  });
});

describe('deleting contracts', () => {
  it('deletes drafts and contracts signed elsewhere, and logs who did it', async () => {
    const { draft, external, remove, send } = await setup(); const plan = await draft('Old draft'); const msa = await external('Old MSA'); const refs = [agreementRef(plan), externalRef(msa)];
    expect((await remove(refs, true)).map((item) => item.reason)).toEqual([null, null]);
    expect((await send('GET', `/v1/agreements/${plan.id}`)).status).toBe(200);
    expect((await send('POST', '/v1/contracts/delete', { contracts: refs })).status).toBe(400);
    expect((await remove(refs)).map((item) => item.reason)).toEqual([null, null]);
    expect((await send('GET', `/v1/agreements/${plan.id}`)).status).toBe(404); expect((await send('GET', `/v1/external-contracts/${msa.id}`)).status).toBe(404);
    const log = (await (await send('GET', '/v1/contracts/deletions')).json() as ContractDeletion[]).filter((item) => [plan.id, msa.id].includes(item.contractId));
    expect(log).toHaveLength(2); expect(log).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'agreement', title: 'Old draft', counterparty: 'Acme Ltd', status: 'draft', deletedBy: expect.any(String) }),
      expect.objectContaining({ kind: 'external', title: 'Old MSA', signedOn: '2026-03-01', fileSha256: msa.file!.sha256 }),
    ])); expect(JSON.stringify(log)).not.toContain('pendingFiles');
    expect((await remove(refs)).every((item) => item.reason?.includes('no longer exists'))).toBe(true);
    const single = await external('One at a time'); await send('DELETE', `/v1/external-contracts/${single.id}`);
    expect(await (await send('GET', '/v1/contracts/deletions')).json()).toEqual(expect.arrayContaining([expect.objectContaining({ contractId: single.id })]));
  });

  it('keeps contracts that are in progress, and signed ones until their retention date', async () => {
    const { repository, draft, executed, remove, send } = await setup();
    const open = await draft('With the other party'); await send('POST', `/v1/agreements/${open.id}/review`);
    const { agreement, cookie } = await executed('Signed NDA'); await flush(repository);
    const refs = [agreementRef(open), agreementRef(agreement)];
    for (const check of [true, false]) { const results = await remove(refs, check); expect(results[0]!.reason).toContain('in progress'); expect(results[1]!.reason).toMatch(/kept until 20\d\d-/); }
    expect((await send('GET', `/public/verify/${agreement.verificationCode}`)).status).toBe(200);
    const auditBefore = await repository.listAgreementAuditEvents(agreement.tenantId, agreement.id);

    // The retention date is stored on each file, seven years ahead by default.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * YEAR });
    const results = await remove(refs); expect(results[0]!.reason).toContain('in progress'); expect(results[1]!.reason).toBeNull();
    expect(await repository.listAgreementArtifacts(agreement.tenantId, agreement.id)).toEqual([]); expect(await repository.listSignatureEvidence(agreement.tenantId, agreement.id)).toEqual([]);
    expect(await repository.listInvitations(agreement.tenantId, agreement.id)).toEqual([]);
    expect((await repository.listNotificationDeliveries(agreement.tenantId, 1000)).some((item) => item.actionUrl.includes(agreement.id))).toBe(false);
    const audit = await repository.listAgreementAuditEvents(agreement.tenantId, agreement.id);
    expect(audit.slice(0, -1)).toEqual(auditBefore); expect(audit.at(-1)).toMatchObject({ type: 'agreement.deleted', status: 'executed' });
    expect(await (await send('GET', '/v1/contracts/deletions')).json()).toEqual(expect.arrayContaining([expect.objectContaining({ contractId: agreement.id, fileSha256: expect.any(String), status: 'executed' })]));
    vi.useRealTimers();
    expect((await send('GET', `/public/verify/${agreement.verificationCode}`)).status).toBe(404);
    expect((await send('GET', '/public/session', undefined, { cookie })).status).toBeGreaterThanOrEqual(400);
  });

  it('obeys a legal hold, and waits for emails that are still queued', async () => {
    const { repository, app, draft, remove } = await setup(); const held = await draft('Held'); const queued = await draft('Queued');
    await repository.createAgreementArtifact({ id: `artifact_${held.id}`, tenantId: held.tenantId, agreementId: held.id, kind: 'signing_pdf', revision: 1, contentSha256: 'a'.repeat(64), artifactSha256: 'b'.repeat(64), mediaType: 'application/pdf', fileName: 'a.pdf', storageDriver: 'database', storageKey: null, contentBase64: 'YQ==', retentionUntil: '2020-01-01T00:00:00.000Z', legalHold: true, createdAt: '2020-01-01T00:00:00.000Z' });
    const createdAt = new Date().toISOString(); const id = `note_${queued.id}`;
    await repository.createNotification({ id, tenantId: queued.tenantId, recipientPersonId: 'p', recipientEmail: 'sam@acme.test', type: 'comment.created', title: 'T', body: 'B', agreementId: queued.id, externalContractId: null, threadId: null, actorName: 'A', readAt: null, createdAt },
      { tenantId: null, id: `out_${queued.id}`, notificationId: id, recipientEmail: 'sam@acme.test', subject: 'T', body: 'B', actionUrl: 'http://localhost:3000/invite', status: 'pending', attempts: 0, nextAttemptAt: createdAt, lastError: null, createdAt, deliveredAt: null });
    const refs = [agreementRef(held), agreementRef(queued)]; const results = await remove(refs);
    expect(results[0]!.reason).toContain('legal hold'); expect(results[1]!.reason).toContain('still being sent');
    await flush(repository); expect((await remove(refs)).map((item) => item.reason)).toEqual([expect.stringContaining('legal hold'), null]);
    expect((await app.request(`/v1/agreements/${held.id}`)).status).toBe(200);
  });

  it('tries again to remove files, and never one that has been uploaded again', async () => {
    const { repository, external, remove } = await setup(); const msa = await external('MSA'); const { tenantId } = msa; const sha256 = 'c'.repeat(64);
    vi.spyOn(repository, 'deleteExternalContract').mockImplementationOnce(async (deletion) => { const stored = { ...deletion, pendingFiles: ['one.pdf', `${tenantId}/documents/${sha256}.docx`] }; vi.spyOn(repository, 'listDeletionsWithFiles').mockResolvedValueOnce([{ ...stored, pendingFiles: ['one.pdf'] }]); return stored; });
    await repository.saveDocument(tenantId, { sha256, storageKey: 'x', contentBase64: null });
    const removeFile = vi.spyOn(artifactStorage(), 'remove').mockRejectedValueOnce(new Error('disk')); vi.spyOn(console, 'error').mockImplementation(() => undefined); const saved = vi.spyOn(repository, 'saveDeletionFiles');
    expect((await remove([externalRef(msa)]))[0]!.reason).toBeNull(); expect(removeFile.mock.calls).toEqual([['one.pdf']]); expect(saved).toHaveBeenLastCalledWith(expect.any(String), ['one.pdf']);
    await removePendingFiles(repository); expect(removeFile).toHaveBeenLastCalledWith('one.pdf'); expect(saved).toHaveBeenLastCalledWith(expect.any(String), []);
  });

  it('keeps a Word file for as long as something still uses it', async () => {
    const { repository, draft, remove } = await setup(); const document = { sha256: `${Date.now()}`.padStart(64, '0'), fileName: 'a.docx', sizeBytes: 1, text: 'x', values: {} };
    const [first, second] = [await draft('One'), await draft('Two')]; const { tenantId } = first;
    await repository.saveDocument(tenantId, { sha256: document.sha256, storageKey: null, contentBase64: 'YQ==' });
    for (const item of [first, second]) await repository.saveAgreement({ ...item, document });
    await remove([agreementRef(first)]); expect(await repository.getDocument(tenantId, document.sha256)).toBeDefined();
    await remove([agreementRef(second)]); expect(await repository.getDocument(tenantId, document.sha256)).toBeUndefined();
  });

  it('stays inside one company and follows its roles', async () => {
    const { repository, send, draft, external } = await setup(); const contracts = [agreementRef(await draft('Ours')), externalRef(await external('Ours too'))];
    const me = await (await send('GET', '/v1/me')).json() as { id: string };
    const other = await repository.createCustomerEntity({ slug: `other-${Date.now()}`, legalName: 'Other ApS', businessAddress: null, registrationNumber: null, jurisdiction: null });
    const as = { 'x-bytecrunch-entity-id': other.id }; const membership = await repository.grantEntityMembership(me.id, other.id, ['administrator'], permissionsForEntityRoles(['administrator']));
    const deletion = { contracts, confirmation: 'DELETE_PERMANENTLY' };
    expect((await (await send('POST', '/v1/contracts/delete', deletion, as)).json() as ContractDeletionResult[]).every((item) => item.reason && item.title === null)).toBe(true);
    expect(Object.keys(unzipSync(new Uint8Array(await (await send('POST', '/v1/contracts/export', { contracts }, as)).arrayBuffer())))).toEqual(['contracts.csv']);
    expect(await (await send('GET', '/v1/contracts/deletions', undefined, as)).json()).toEqual([]);
    for (const role of ['contract_manager', 'viewer'] as const) {
      await repository.saveEntityMembership({ ...membership, roles: [role], permissions: permissionsForEntityRoles([role]) });
      expect((await send('POST', '/v1/contracts/export', { contracts }, as)).status).toBe(200);
      expect((await send('POST', '/v1/contracts/delete', deletion, as)).status).toBe(403); expect((await send('POST', '/v1/contracts/delete/check', { contracts }, as)).status).toBe(403);
      expect((await send('GET', '/v1/contracts/deletions', undefined, as)).status).toBe(403);
    }
    for (const { kind, id } of contracts) expect((await send('GET', kind === 'agreement' ? `/v1/agreements/${id}` : `/v1/external-contracts/${id}`)).status).toBe(200);
  });
});
