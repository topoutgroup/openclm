import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agreement, CustomerEntity } from '@bytecrunch/contracts-domain';
import { createApp } from './app.js';
import { config } from './config.js';
import { deliverEmailOutbox, sendQueued } from './email-queue.js';
import { MemoryRepository } from './repository.js';
import { queueSignerReminders } from './signer-reminders.js';

type Mail = { to: string; subject: string; text: string };
const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }));
const sent: Mail[] = [];
const works = (mail: Mail) => { sent.push(mail); return Promise.resolve({}); };
const down = () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' }));

const original = { ...config };
const DAY = 86_400_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-01T09:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  config.SMTP_HOST = 'mail.example'; sent.length = 0; sendMail.mockReset().mockImplementation(works);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); Object.assign(config, original); });
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function setup() {
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const send = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = async <T>(response: Response | Promise<Response>) => await (await response).json() as T;
  const me = await json<{ email: string }>(send('GET', '/v1/me'));
  const agreement = await json<Agreement>(send('POST', '/v1/agreements', { title: 'Acme MSA', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: {}, minimumSignatures: 1, participants: [{ email: 'them@example.com', name: 'Thea', role: 'signatory', required: true }] }] }));
  const them = agreement.participants.find((item) => item.email === 'them@example.com')!;
  const invite = () => send('POST', `/v1/agreements/${agreement.id}/participants/${them.id}/invite`);
  const statusOf = async () => (await json<Array<{ status: string; emailStatus?: string }>>(send('GET', `/v1/agreements/${agreement.id}/invitations`))).find((item) => item.status === 'pending')?.emailStatus;
  const outForSignature = async (change: Partial<Agreement> = {}) => {
    const current = (await repository.getAgreement('bytecrunch', agreement.id))!;
    await repository.saveAgreement({ ...current, status: 'out_for_signature', signatureNotificationsSentAt: new Date().toISOString(), ...change });
  };
  const notified = async () => (await repository.listNotificationDeliveries('bytecrunch', 100)).map((item) => item.recipientEmail);
  return { repository, app, send, json, me, agreement, them, invite, statusOf, outForSignature, notified };
}
const linkIn = (mail: Mail) => new URL(/https?:\/\/\S+token=\S+/i.exec(mail.text)![0]);

describe('emails with links and codes', () => {
  it('tries again when the mail server is down, and keeps no link afterwards', async () => {
    const { repository, invite, statusOf } = await setup();
    sendMail.mockImplementation(down);
    const response = await invite(); const { id, emailStatus } = await response.json() as { id: string; emailStatus: string };
    expect([response.status, emailStatus]).toEqual([201, 'retrying']);
    const [stored] = await repository.listEmailsFor([id]);
    expect(stored!.payloadCiphertext).toBeTruthy(); expect(JSON.stringify(stored)).not.toMatch(/them@example|token=/);
    expect(await deliverEmailOutbox(repository)).toBe(0); expect(sendMail).toHaveBeenCalledTimes(1);
    sendMail.mockImplementation(works); wait(10_000);
    expect(await deliverEmailOutbox(repository)).toBe(1);
    expect(sent.map((mail) => mail.to)).toEqual(['them@example.com']); expect(await statusOf()).toBe('sent');
    expect((await repository.listEmailsFor([id]))[0]).toMatchObject({ status: 'delivered', payloadCiphertext: null });
    wait(DAY); expect(await deliverEmailOutbox(repository)).toBe(0);
  });

  it('sends only the newest link after the server is back', async () => {
    const { repository, app, invite } = await setup();
    sendMail.mockImplementation(down); await invite(); await invite();
    sendMail.mockImplementation(works); wait(60_000);
    expect(await deliverEmailOutbox(repository)).toBe(1); expect(sent).toHaveLength(1);
    const token = linkIn(sent[0]!).searchParams.get('token');
    expect((await app.request('/public/invitations/exchange', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) })).status).toBe(200);
  });

  it('does not repeat an address that the server refuses, but does repeat a refused sign-in', async () => {
    const { invite, statusOf, repository } = await setup();
    sendMail.mockRejectedValue(Object.assign(new Error('550 no such user'), { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }));
    await invite(); expect(await statusOf()).toBe('refused'); wait(DAY); await deliverEmailOutbox(repository); expect(sendMail).toHaveBeenCalledTimes(1);
    sendMail.mockRejectedValue(Object.assign(new Error('535 bad password'), { code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535 }));
    await invite(); expect(await statusOf()).toBe('retrying');
  });

  it('gives up on a sign-in code once it has expired', async () => {
    const { repository } = await setup(); sendMail.mockImplementation(down);
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await repository.createRecipientLoginChallenge({ id: 'login_1', accountId: null, email: 'them@example.com', codeHash: 'x'.repeat(64), status: 'pending', attempts: 0, expiresAt, createdAt: new Date().toISOString(), acceptedAt: null });
    await sendQueued(repository, { kind: 'login_code', subjectId: 'login_1', expiresAt, input: { email: 'them@example.com', name: 'Thea', code: '123456' } });
    for (let minute = 0; minute < 15; minute += 1) { wait(60_000); await deliverEmailOutbox(repository); }
    expect((await repository.listEmailsFor(['login_1']))[0]).toMatchObject({ status: 'dead_letter', payloadCiphertext: null });
    sendMail.mockImplementation(works); wait(DAY); await deliverEmailOutbox(repository); expect(sent).toHaveLength(0);
  });

  it('says so at once when no email server is set up', async () => {
    const { invite, statusOf } = await setup(); Object.assign(config, { NODE_ENV: 'production', SMTP_HOST: undefined });
    const response = await invite(); expect(response.ok).toBe(false); expect(await response.text()).toContain('Email is not set up yet');
    expect(await statusOf()).toBeUndefined();
  });

  it('shows administrators whether a membership invitation went out', async () => {
    const { repository, send, json } = await setup(); sendMail.mockImplementation(down);
    expect(await json(send('POST', '/v1/entity-members/invitations', { email: 'new@example.com', roles: ['viewer'] }))).toMatchObject({ emailStatus: 'retrying' });
    sendMail.mockImplementation(works); wait(10_000); await deliverEmailOutbox(repository);
    expect(await json(send('GET', '/v1/entity-members'))).toMatchObject({ invitations: [{ email: 'new@example.com', emailStatus: 'sent' }] });
  });
});

describe('reminders to sign', () => {
  it('reminds both sides after 3, 7 and 14 days, once each', async () => {
    const { repository, me, invite, outForSignature, notified } = await setup(); await invite(); await outForSignature(); sent.length = 0;
    wait(2 * DAY); expect(await queueSignerReminders(repository)).toBe(0);
    wait(DAY); expect(await queueSignerReminders(repository)).toBe(2); expect(await queueSignerReminders(repository)).toBe(0);
    expect(sent.map((mail) => mail.to)).toEqual(['them@example.com']); expect(sent[0]!.subject).toMatch(/remind/i);
    expect(await notified()).toEqual([me.email]);
    wait(4 * DAY); expect(await queueSignerReminders(repository)).toBe(2);
    // The server was off on the exact day, so the last one goes out late.
    wait(9 * DAY); expect(await queueSignerReminders(repository)).toBe(2);
    wait(30 * DAY); expect(await queueSignerReminders(repository)).toBe(0);
  });

  it('brings a working link after the first one expired, and points to the inbox once it was opened', async () => {
    const { repository, app, invite, outForSignature, notified } = await setup(); await invite(); await outForSignature();
    const open = (mail: Mail) => app.request('/public/invitations/exchange', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: linkIn(mail).searchParams.get('token') }) });
    wait(14 * DAY); expect((await open(sent[0]!)).ok).toBe(false);
    await queueSignerReminders(repository); expect((await open(sent.at(-1)!)).status).toBe(200);
    const before = sent.length; await outForSignature(); wait(3 * DAY); await queueSignerReminders(repository);
    expect(sent).toHaveLength(before); expect(await notified()).toContain('them@example.com');
  });

  it('leaves alone people who signed, were never invited, or have nothing to sign', async () => {
    const { repository, agreement, them, outForSignature, invite } = await setup();
    await outForSignature(); wait(3 * DAY); await queueSignerReminders(repository); expect(sent).toHaveLength(0);
    await invite(); sent.length = 0;
    const current = (await repository.getAgreement('bytecrunch', agreement.id))!;
    await outForSignature({ status: 'partially_signed', participants: current.participants.map((item) => item.id === them.id ? { ...item, status: 'signed' } : item) });
    wait(3 * DAY); expect(await queueSignerReminders(repository)).toBe(1); expect(sent).toHaveLength(0);
    await outForSignature({ status: 'executed' }); wait(3 * DAY); expect(await queueSignerReminders(repository)).toBe(0);
  });

  it('follows the company setting', async () => {
    const { repository, send, invite, outForSignature } = await setup(); await invite(); await outForSignature(); wait(3 * DAY);
    const save = (daysAfter: number[]) => send('PUT', '/v1/entity/signer-reminders', { daysAfter });
    expect((await save([])).status).toBe(200); expect(await queueSignerReminders(repository)).toBe(0);
    expect(await (await save([2, 1, 2])).json() as CustomerEntity).toMatchObject({ signerReminders: { daysAfter: [1, 2] } });
    expect(await queueSignerReminders(repository)).toBe(2);
    expect((await save([0])).status).toBe(400); expect((await save([1, 2, 3, 4, 5, 6, 7])).status).toBe(400);
  });

  it('lets the sender send the link again while signatures are open, without changing the agreement', async () => {
    const { repository, agreement, invite, outForSignature } = await setup(); await invite(); await outForSignature();
    const before = await repository.getAgreement('bytecrunch', agreement.id); wait(DAY); sent.length = 0;
    expect((await invite()).status).toBe(201); expect(sent).toHaveLength(1);
    expect(await repository.getAgreement('bytecrunch', agreement.id)).toEqual(before);
  });
});
