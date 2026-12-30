import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { SignJWT } from 'jose';
import { permissionsForEntityRoles, type EntityRole } from '@bytecrunch/contracts-domain';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { isStrongSignIn } from './auth.js';
import { config } from './config.js';
import { MemoryRepository } from './repository.js';
import { webauthnOrigin, webauthnRPID } from './strong-signing.js';
import { inviteByEmail } from './test-support.js';

const original = { ...config };
afterEach(() => { Object.assign(config, original); vi.restoreAllMocks(); });

type Prompt = { requestId: string; options: { challenge: string } };
type Signing = { required: boolean; hasPasskey: boolean; prompt: Prompt | null };
const json = (method: string, body: unknown, headers: Record<string, string>) => ({ method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest();

async function session(email: string, claims: Record<string, unknown> = { platformIdentity: true }) {
  const token = await new SignJWT({ email, emailVerified: true, name: email.split('@')[0], scopes: [], ...claims }).setProtectedHeader({ alg: 'HS256' }).setSubject(`sub-${email}`).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
  return { cookie: `bc_contracts_session=${token}` };
}

/** A real P-256 passkey, so the server's own signature check runs. */
function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }); const jwk = publicKey.export({ format: 'jwk' }); const id = randomBytes(16).toString('base64url');
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))]]));
  let counter = 0;
  const answer = (prompt: Prompt) => {
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: prompt.options.challenge, origin: webauthnOrigin(), crossOrigin: false }));
    const count = Buffer.alloc(4); count.writeUInt32BE(++counter); const authenticatorData = Buffer.concat([sha256(webauthnRPID()), Buffer.from([0x05]), count]);
    const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey);
    return { requestId: prompt.requestId, response: { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: clientDataJSON.toString('base64url'), authenticatorData: authenticatorData.toString('base64url'), signature: signature.toString('base64url') } } };
  };
  return { id, publicKey: Buffer.from(cose).toString('base64url'), answer };
}

async function setup() {
  Object.assign(config, { AUTH_MODE: 'oidc', INSTALLATION_OWNER_EMAILS: 'owner@example.com' }); vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const member = async (email: string, role: EntityRole = 'administrator', entityId = 'bytecrunch') => {
    const account = await repository.findOrCreateAccountByEmail(email, email.split('@')[0]!);
    return { account, membership: await repository.grantEntityMembership(account.id, entityId, [role], permissionsForEntityRoles([role])), headers: { ...await session(email), 'x-bytecrunch-entity-id': entityId } };
  };
  const passkeyFor = async (accountId: string, values: { addedFrom?: 'workspace' | 'recipient_inbox'; companySsoEntityId?: string } = {}) => {
    const key = authenticator();
    await repository.savePasskeyCredential({ id: key.id, accountId, publicKey: key.publicKey, counter: 0, transports: [], deviceType: 'singleDevice', backedUp: false, name: 'Test', createdAt: new Date().toISOString(), lastUsedAt: null, addedFrom: 'workspace', companySsoEntityId: null, ...values });
    return key;
  };
  const require = async () => { const entity = (await repository.getCustomerEntity('bytecrunch'))!; await repository.saveCustomerEntity({ ...entity, requireStrongSigning: true }); };
  const call = async <T>(path: string, method: string, body: unknown, headers: Record<string, string>) => { const response = await app.request(path, json(method, body, headers)); return { status: response.status, body: await response.json() as T }; };
  const agreementFor = async (headers: Record<string, string>, counterparty = 'outside@other.example') => {
    const { body } = await call<{ id: string; createdByParticipantId: string; participants: Array<{ id: string }> }>('/v1/agreements', 'POST', { title: 'NDA', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: { legalName: 'Other' }, minimumSignatures: 1, participants: [{ email: counterparty, name: 'Counterparty', role: 'signatory', required: true }] }] }, headers);
    const recipient = body.participants.find((item) => item.id !== body.createdByParticipantId)!;
    return { id: body.id, owner: body.createdByParticipantId, recipient: recipient.id };
  };
  const openLink = async (agreement: { id: string; recipient: string }, headers: Record<string, string>) => {
    // The invitation helper sends no session, so ask for the invitation as the member would.
    const signedIn = { request: (path: string, init: RequestInit) => app.request(path, { ...init, headers }) } as unknown as typeof app;
    vi.mocked(console.log).mockRestore(); const { token } = await inviteByEmail(signedIn, agreement.id, agreement.recipient); vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const exchanged = await app.request('/public/invitations/exchange', json('POST', { token }, {}));
    const external = { cookie: exchanged.headers.getSetCookie().map((item) => item.split(';')[0]!).join('; ') };
    expect((await call('/public/session/onboarding', 'POST', { name: 'Counterparty', title: 'Director', capacity: 'director', authorityConfirmed: true, entity: { legalName: 'Other' } }, external)).status).toBe(200);
    expect((await call('/public/session/return-review', 'POST', { message: 'No changes.' }, external)).status).toBe(200);
    return external;
  };
  const send = async (id: string, headers: Record<string, string>) => expect((await call(`/v1/agreements/${id}/send-for-signature`, 'POST', {}, headers)).status).toBe(200);
  return { app, repository, member, passkeyFor, require, call, agreementFor, openLink, send };
}

describe('two-factor sign-in', () => {
  it('is read from the standard claim and never assumed', () => {
    for (const amr of [['mfa'], ['pwd', 'otp'], 'pwd otp', ['pin', 'fpt'], ['hwk']]) expect(isStrongSignIn(amr), String(amr)).toBe(true);
    for (const amr of [undefined, null, [], ['pwd'], ['otp'], ['fpt'], 'pwd', { mfa: true }]) expect(isStrongSignIn(amr), String(amr)).toBe(false);
  });
});

describe('signing with a passkey', () => {
  it('is required of members in the workspace, and each answer signs one agreement once', async () => {
    const { repository, member, passkeyFor, require, call, agreementFor, openLink, send } = await setup(); const { account, headers } = await member('ann@example.com');
    const ready = async () => { const agreement = await agreementFor(headers); await openLink(agreement, headers); await send(agreement.id, headers); return agreement; };
    const first = await ready(); const second = await ready(); const sign = (agreement: typeof first, passkey?: unknown, as = headers) => call<{ error?: string; status?: string; participants?: Array<{ id: string; signature: { authenticationMethod: string } }> }>(`/v1/agreements/${agreement.id}/sign`, 'POST', { participantId: agreement.owner, intentConfirmed: true, ...(passkey ? { passkey } : {}) }, as);
    const prompt = async (agreement: typeof first) => (await call<Signing>(`/v1/agreements/${agreement.id}/sign/passkey`, 'POST', {}, headers)).body;
    expect(await prompt(first)).toEqual({ required: false, hasPasskey: false, prompt: null });
    await require();
    expect(await prompt(first)).toEqual({ required: true, hasPasskey: false, prompt: null });
    expect(await sign(first)).toMatchObject({ status: 403, body: { error: 'strong_signing_required' } });
    expect((await repository.getAgreement('bytecrunch', first.id))!.participants.find((item) => item.id === first.owner)!.status).not.toBe('signed');

    // Neither a passkey a mailbox could add, nor another company's sign-in, nor someone else's key.
    const inbox = await passkeyFor(account.id, { addedFrom: 'recipient_inbox' }); const otherSso = await passkeyFor(account.id, { companySsoEntityId: 'another' }); const stranger = await passkeyFor((await member('bob@example.com')).account.id);
    expect(await prompt(first)).toMatchObject({ hasPasskey: false });
    const key = await passkeyFor(account.id);
    for (const wrong of [inbox, otherSso, stranger]) expect((await sign(first, wrong.answer((await prompt(first)).prompt!))).status).toBe(403);

    expect((await sign(second, key.answer((await prompt(first)).prompt!))).status).toBe(403);
    const answered = key.answer((await prompt(first)).prompt!); answered.response.response.signature = Buffer.from('forged').toString('base64url');
    expect((await sign(first, answered)).status).toBe(403);
    const good = key.answer((await prompt(first)).prompt!); const signed = await sign(first, good);
    expect(signed.status).toBe(200); expect(signed.body.participants!.find((item) => item.id === first.owner)!.signature.authenticationMethod).toBe('passkey');
    expect((await sign(second, good)).status).toBe(403);

    const strong = { ...await session('ann@example.com', { platformIdentity: true, strongSignIn: true }), 'x-bytecrunch-entity-id': 'bytecrunch' };
    const other = await sign(second, undefined, strong);
    expect(other.status).toBe(200); expect(other.body.participants!.find((item) => item.id === second.owner)!.signature.authenticationMethod).toBe('oidc_mfa');
  });

  it('refuses an answer after the agreement changed', async () => {
    const { repository, member, passkeyFor, require, call, agreementFor, openLink, send } = await setup(); const { account, headers } = await member('ann@example.com');
    const agreement = await agreementFor(headers); await openLink(agreement, headers); await send(agreement.id, headers); await require(); const key = await passkeyFor(account.id);
    const { body } = await call<Signing>(`/v1/agreements/${agreement.id}/sign/passkey`, 'POST', {}, headers);
    const stored = (await repository.getAgreement('bytecrunch', agreement.id))!; stored.revision += 1; await repository.saveAgreement(stored);
    expect((await call(`/v1/agreements/${agreement.id}/sign`, 'POST', { participantId: agreement.owner, intentConfirmed: true, passkey: key.answer(body.prompt!) }, headers)).status).toBe(403);
  });

  it('covers members who open an emailed link, and leaves outside signers alone', async () => {
    const { member, passkeyFor, require, call, agreementFor, openLink, send } = await setup(); const { headers } = await member('ann@example.com'); const { account } = await member('bob@example.com', 'viewer'); await require();
    const outside = await agreementFor(headers); const outsider = await openLink(outside, headers); await send(outside.id, headers);
    expect((await call<Signing>('/public/session/sign/passkey', 'POST', {}, outsider)).body.required).toBe(false);
    expect((await call('/public/session/sign', 'POST', { intentConfirmed: true }, outsider)).status).toBe(200);

    const inside = await agreementFor(headers, 'Bob@Example.com'); const bob = await openLink(inside, headers); await send(inside.id, headers);
    expect(await call('/public/session/sign', 'POST', { intentConfirmed: true }, bob)).toMatchObject({ status: 403, body: { error: 'strong_signing_required' } });
    const key = await passkeyFor(account.id); const { body } = await call<Signing>('/public/session/sign/passkey', 'POST', {}, bob);
    expect(await call('/public/session/sign', 'POST', { intentConfirmed: true, passkey: key.answer(body.prompt!) }, bob)).toMatchObject({ status: 200, body: { participant: { signature: { authenticationMethod: 'passkey' } } } });
  });
});

describe('managing passkeys and the rule', () => {
  it('needs proof to change the rule, add another passkey or remove one', async () => {
    const { repository, member, passkeyFor, call } = await setup(); const { account, headers } = await member('ann@example.com');
    const rule = (value: boolean, proof?: unknown, as = headers) => call<{ requireStrongSigning?: boolean }>('/v1/entity/signing', 'PUT', { requireStrongSigning: value, ...(proof ? { proof } : {}) }, as);
    const proof = async (key: ReturnType<typeof authenticator>) => key.answer((await call<{ prompt: Prompt }>('/v1/passkeys/confirm', 'POST', {}, headers)).body.prompt);
    expect((await rule(true)).status).toBe(403);
    expect((await call('/v1/passkeys/options', 'POST', {}, headers)).status).toBe(200);
    const key = await passkeyFor(account.id); const spare = await passkeyFor(account.id);
    expect((await call('/v1/passkeys/options', 'POST', {}, headers)).status).toBe(403);
    expect((await call('/v1/passkeys/options', 'POST', { proof: await proof(key) }, headers)).status).toBe(200);
    expect((await rule(true, await proof(key))).body.requireStrongSigning).toBe(true);
    expect((await rule(false)).status).toBe(403);
    expect((await rule(false, undefined, { ...await session('ann@example.com', { platformIdentity: true, strongSignIn: true }), 'x-bytecrunch-entity-id': 'bytecrunch' })).body.requireStrongSigning).toBe(false);
    expect((await rule(true, undefined, (await member('bob@example.com', 'viewer')).headers)).status).toBe(403);
    expect((await call(`/v1/passkeys/${spare.id}/remove`, 'POST', {}, headers)).status).toBe(403);
    expect(await call(`/v1/passkeys/${spare.id}/remove`, 'POST', { proof: await proof(key) }, headers)).toMatchObject({ status: 200, body: { passkeys: [{ id: key.id }] } });
    expect((await call(`/v1/passkeys/${key.id}/remove`, 'POST', {}, (await member('carl@example.com')).headers)).status).toBe(404);
    expect(await repository.getPasskeyCredential(key.id)).toBeTruthy();
  });

  it('lets a company sign-in manage only the passkeys it added', async () => {
    const { app, repository, member, passkeyFor, call } = await setup(); const { account } = await member('ann@example.com'); await passkeyFor(account.id); const own = await passkeyFor(account.id, { companySsoEntityId: 'bytecrunch' });
    const sso = { ...await session('ann@example.com', { issuer: 'https://idp.example', tenantId: 'bytecrunch' }), 'x-bytecrunch-entity-id': 'bytecrunch' };
    const seen = await (await app.request('/v1/passkeys', { headers: sso })).json() as { passkeys: Array<{ id: string }> };
    expect(seen.passkeys.map((item) => item.id)).toEqual([own.id]);
    expect(await repository.listPasskeyCredentials(account.id)).toHaveLength(2);
    expect((await call('/v1/passkeys/options', 'POST', {}, sso)).status).toBe(403);
  });

  it('keeps an inbox session away from signing passkeys', async () => {
    const { app, repository, member, passkeyFor } = await setup(); const { account } = await member('ann@example.com'); const key = await passkeyFor(account.id);
    const token = await new SignJWT({ accountId: account.id, email: account.email, authenticationMethod: 'email_code', kind: 'recipient-account' }).setProtectedHeader({ alg: 'HS256' }).setSubject(account.id).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
    const headers = { cookie: `bc_recipient_session=${token}` };
    expect(JSON.stringify(await (await app.request('/public/recipient/passkeys', { headers })).json())).not.toContain(key.id);
    await app.request(`/public/recipient/passkeys/${key.id}`, { method: 'DELETE', headers });
    expect(await repository.getPasskeyCredential(key.id)).toBeTruthy();
  });

  it('lets an administrator reset a member, but not someone who also belongs elsewhere', async () => {
    const { repository, member, passkeyFor, call } = await setup(); const admin = await member('ann@example.com'); const bob = await member('bob@example.com', 'viewer'); await passkeyFor(admin.account.id); await passkeyFor(bob.account.id);
    const strong = { ...await session('ann@example.com', { platformIdentity: true, strongSignIn: true }), 'x-bytecrunch-entity-id': 'bytecrunch' }; const reset = (headers: Record<string, string>) => call(`/v1/entity-members/${bob.membership.id}/reset-passkeys`, 'POST', {}, headers);
    expect((await reset(admin.headers)).status).toBe(403); expect((await reset(bob.headers)).status).toBe(403);
    expect(await reset(strong)).toEqual({ status: 200, body: { removed: 1 } });
    await repository.createCustomerEntity({ id: 'other', slug: 'other', legalName: 'Other', businessAddress: null, registrationNumber: null, jurisdiction: null }); await member('bob@example.com', 'viewer', 'other'); await passkeyFor(bob.account.id);
    expect((await reset(strong)).status).toBe(403); expect(await repository.listPasskeyCredentials(bob.account.id)).toHaveLength(1);
    await member('owner@example.com');
    expect((await reset({ ...await session('owner@example.com', { platformIdentity: true, strongSignIn: true }), 'x-bytecrunch-entity-id': 'bytecrunch' })).status).toBe(200);
  });
});
