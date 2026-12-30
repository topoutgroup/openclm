import { describe, expect, it } from 'vitest';
import type { Agreement } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { MemoryRepository } from './repository.js';
import { inviteByEmail } from './test-support.js';

const json = { 'content-type': 'application/json' };
const VOID_AND_REOPEN = { invalidateSignatures: true, confirmation: 'VOID_SIGNATURES_AND_REOPEN' };

/** An agreement with one outside signer, and a way to act for each side. */
async function scenario(name = 'Outside Signer') {
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const owner = (path: string, body: unknown = {}) => app.request(path, { method: 'POST', headers: json, body: JSON.stringify(body) });
  const created = await (await owner('/v1/agreements', { title: 'Lifecycle', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', minimumSignatures: 1, entity: { legalName: 'Outside Co' }, participants: [{ email: 'outside@example.com', name: 'Outside Signer', role: 'signatory', required: true }] }] })).json() as Agreement;
  const id = created.id; const externalId = created.participants.find((item) => item.id !== created.createdByParticipantId)!.id;
  const act = (action: string, body: unknown = {}) => owner(`/v1/agreements/${id}/${action}`, body);
  let cookie = '';
  const external = (action: string, body: unknown = {}) => app.request(`/public/session/${action}`, { method: 'POST', headers: { ...json, cookie }, body: JSON.stringify(body) });
  const invite = async () => {
    const { token } = await inviteByEmail(app, id, externalId);
    const exchange = await app.request('/public/invitations/exchange', { method: 'POST', headers: json, body: JSON.stringify({ token }) }); cookie = exchange.headers.get('set-cookie')!.split(';')[0]!;
  };
  const onboard = (as = name) => external('onboarding', { name: as, title: 'Director', capacity: 'director', authorityConfirmed: true, entity: { legalName: 'Outside Co' } });
  const openSigning = async () => { await invite(); await onboard(); await external('approve-for-signature'); };
  const ownerSign = (typedName = 'Local Admin') => act('sign', { participantId: created.createdByParticipantId, intentConfirmed: true, signature: { method: 'typed', typedName, imageDataUrl: null } });
  const externalSign = (typedName = name) => external('sign', { intentConfirmed: true, signature: { method: 'typed', typedName, imageDataUrl: null } });
  const current = async () => (await repository.getAgreement('bytecrunch', id))!;
  const notices = async (participantId: string, type: string) => (await repository.listNotifications('bytecrunch', (await current()).participants.find((item) => item.id === participantId)!.personId!)).filter((item) => item.type === type);
  return { app, repository, created, id, externalId, act, external, invite, onboard, openSigning, ownerSign, externalSign, current, notices };
}

describe('names in other scripts', () => {
  it.each(['王小明', 'Nguyễn Thị Ánh', 'محمد'])('executes and seals an agreement signed as %s', async (name) => {
    const run = await scenario(name); await run.openSigning();
    expect((await run.externalSign()).status).toBe(200); expect((await run.ownerSign()).status).toBe(200);
    expect((await run.current()).status).toBe('executed');
    expect((await run.repository.listAgreementArtifacts('bytecrunch', run.id)).map((item) => item.kind)).toContain('executed_pdf');
  });

  it('refuses a name it cannot print before a signature is recorded', async () => {
    const run = await scenario(); await run.openSigning();
    const refused = await run.externalSign('Sam 🚀'); expect(refused.status).toBeGreaterThanOrEqual(400); expect(await refused.json()).toMatchObject({ message: expect.stringContaining("can't be printed") });
    expect(await run.current()).toMatchObject({ status: 'out_for_signature' });
    expect((await run.externalSign()).status).toBe(200);
  });
});

describe('cancelling an agreement', () => {
  it('cancels a draft without telling anyone', async () => {
    const run = await scenario(); expect((await run.act('void')).status).toBe(200);
    expect(await run.current()).toMatchObject({ status: 'voided', closure: { side: 'sender', reason: null } });
    expect(await run.notices(run.externalId, 'agreement.voided')).toHaveLength(0);
  });

  it('withdraws a partly signed agreement, keeps the evidence and tells the signer', async () => {
    const run = await scenario(); await run.openSigning(); await run.externalSign();
    expect((await run.act('void', { reason: 'Wrong fee' })).status).toBe(200); const after = await run.current();
    expect(after).toMatchObject({ status: 'voided', closure: { reason: 'Wrong fee' }, invalidatedSignatures: [expect.objectContaining({ participantId: run.externalId, reason: 'agreement_voided' })] });
    expect(after.participants.every((item) => item.signature === null)).toBe(true);
    expect(await run.notices(run.externalId, 'agreement.voided')).toHaveLength(1);
    expect(await run.repository.listSignatureEvidence('bytecrunch', run.id)).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'active' }), expect.objectContaining({ status: 'invalidated', invalidationReason: 'agreement_voided' })]));
    expect((await run.externalSign()).status).toBeGreaterThanOrEqual(400); expect((await run.ownerSign()).status).toBeGreaterThanOrEqual(400);
    expect((await run.act('void')).status).toBeGreaterThanOrEqual(400); expect((await run.act('reopen', VOID_AND_REOPEN)).status).toBeGreaterThanOrEqual(400);
    expect((await run.current()).status).toBe('voided');
  });

  it('stops invitations and onboarding once cancelled', async () => {
    const run = await scenario(); await run.invite(); await run.act('void');
    expect((await run.onboard()).status).toBeGreaterThanOrEqual(400);
    expect((await run.act(`participants/${run.externalId}/invite`)).status).toBeGreaterThanOrEqual(400);
  });

  it('refuses to cancel a fully signed agreement', async () => {
    const run = await scenario(); await run.openSigning(); await run.externalSign(); await run.ownerSign();
    const refused = await run.act('void'); expect(refused.status).toBeGreaterThanOrEqual(400); expect(await refused.json()).toMatchObject({ message: expect.stringContaining('Everyone has signed') });
    expect((await run.act('reopen', VOID_AND_REOPEN)).status).toBeGreaterThanOrEqual(400); expect((await run.current()).status).toBe('executed');
  });
});

describe('declining an agreement', () => {
  it('ends it, before or after confirming details, and tells the sender', async () => {
    for (const ready of [false, true]) {
      const run = await scenario(); if (ready) await run.openSigning(); else await run.invite();
      const declined = await run.external('decline', { reason: 'Not for us' }); expect(declined.status).toBe(200);
      expect(await declined.json()).toMatchObject({ agreement: { status: 'declined', closure: { side: 'counterparty', reason: 'Not for us' } }, participant: { status: 'declined' } });
      expect(await run.notices(run.created.createdByParticipantId!, 'agreement.declined')).toHaveLength(1);
    }
  });

  it('is refused after signing', async () => {
    const run = await scenario(); await run.openSigning(); await run.externalSign();
    expect((await run.external('decline')).status).toBeGreaterThanOrEqual(400); expect((await run.current()).status).toBe('partially_signed');
  });
});

describe('taking an agreement back to correct it', () => {
  it('reopens a partly signed agreement for the sender, who can then have it signed again', async () => {
    const run = await scenario(); await run.openSigning(); await run.externalSign();
    expect((await run.act('reopen', VOID_AND_REOPEN)).status).toBe(200);
    expect(await run.current()).toMatchObject({ status: 'in_review', reviewAssignedTo: 'sender', invalidatedSignatures: [expect.objectContaining({ participantId: run.externalId, reason: 'review_reopened' })] });
    expect((await run.externalSign()).status).toBeGreaterThanOrEqual(400);
    expect((await run.act('prepare-for-signature')).status).toBe(200);
    expect((await run.externalSign()).status).toBe(200); expect((await run.ownerSign()).status).toBe(200); expect((await run.current()).status).toBe('executed');
  });

  it('takes back a review that has not started, but not one with unsent work', async () => {
    const untouched = await scenario(); await untouched.invite(); await untouched.onboard();
    expect(await untouched.current()).toMatchObject({ status: 'in_review', reviewAssignedTo: 'counterparty' });
    expect((await untouched.act('reopen', VOID_AND_REOPEN)).status).toBe(200); expect(await untouched.current()).toMatchObject({ status: 'in_review', reviewAssignedTo: 'sender' });

    const started = await scenario(); await started.invite(); await started.onboard();
    expect((await started.external('suggestions', { originalText: 'two years', replacementText: 'one year', comment: 'Shorter' })).status).toBeLessThan(300);
    const refused = await started.act('reopen', VOID_AND_REOPEN); expect(refused.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(await refused.json())).not.toContain('one year');
  });

  it('needs the confirmation, and refuses a draft', async () => {
    const run = await scenario(); expect((await run.act('reopen', VOID_AND_REOPEN)).status).toBeGreaterThanOrEqual(400);
    await run.openSigning(); expect((await run.act('reopen')).status).toBeGreaterThanOrEqual(400); expect((await run.current()).status).toBe('out_for_signature');
  });

  it('lets the other side reopen the review while it is out for signature', async () => {
    const run = await scenario(); await run.openSigning();
    expect((await run.external('reopen-review', VOID_AND_REOPEN)).status).toBe(200); expect(await run.current()).toMatchObject({ status: 'in_review', reviewAssignedTo: 'counterparty' });
  });
});
