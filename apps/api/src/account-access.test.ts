import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { permissionsForEntityRoles } from '@bytecrunch/contracts-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
import { configurePlugin } from './integration-plugins.js';
import { MemoryRepository } from './repository.js';
import { inviteByEmail } from './test-support.js';
import { isPrivateAddress } from './webhooks.js';

const original = { ...config };
afterEach(() => { Object.assign(config, original); vi.unstubAllGlobals(); });
const json = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const setup = async () => { const repository = new MemoryRepository(); await repository.init(); return { repository, app: createApp(repository) }; };

describe('invitation links', () => {
  it('reach only the invited address, never the person who sends or nominates', async () => {
    const { app } = await setup();
    const created = await (await app.request('/v1/agreements', json({ title: 'Email only', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: {}, minimumSignatures: 1, participants: [{ email: 'signer@example.com', name: 'Signer', role: 'signatory', required: true }] }] }))).json() as { id: string; createdByParticipantId: string; participants: Array<{ id: string }> };
    const recipient = created.participants.find((item) => item.id !== created.createdByParticipantId)!;
    const invited = await inviteByEmail(app, created.id, recipient.id);
    const invitation = await invited.response.text();
    expect(invited.response.status).toBe(201);
    expect(invited.email).toBe('signer@example.com');
    expect(JSON.parse(invitation)).toMatchObject({ email: 'signer@example.com', status: 'pending' });
    expect(invitation).not.toContain('invitationUrl');
    expect(invitation).not.toContain(invited.token);
    expect(await (await app.request(`/v1/agreements/${created.id}`)).text()).not.toContain(invited.token);

    const exchanged = await app.request('/public/invitations/exchange', json({ token: invited.token }));
    const cookie = exchanged.headers.getSetCookie().map((item) => item.split(';')[0]!).join('; ');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const nominated = await app.request('/public/session/nominate', json({ name: 'Director', email: 'director@example.com' }, { cookie }));
    const emailed = log.mock.calls.map(([line]) => String(line)).find((line) => line.startsWith('Invitation for director@example.com: '))!;
    log.mockRestore();
    const nomination = await nominated.text();
    expect(nominated.status).toBe(201);
    expect(emailed).toContain('/invite?token=');
    expect(nomination).not.toContain('invitationUrl');
    expect(nomination).not.toContain(new URL(emailed.split(': ')[1]!).searchParams.get('token')!);
  });

  it('open one agreement but never the recipient inbox, because a link can be forwarded', async () => {
    const { app } = await setup();
    const created = await (await app.request('/v1/agreements', json({ title: 'Bait', templateKey: 'mutual-nda', participants: [], metadata: {}, parties: [{ role: 'counterparty', entity: {}, minimumSignatures: 1, participants: [{ email: 'victim@example.com', name: 'Victim', role: 'signatory', required: true }] }] }))).json() as { id: string; createdByParticipantId: string; participants: Array<{ id: string }> };
    const recipient = created.participants.find((item) => item.id !== created.createdByParticipantId)!;
    const { token } = await inviteByEmail(app, created.id, recipient.id);
    const exchanged = await app.request('/public/invitations/exchange', json({ token }));
    expect(exchanged.status).toBe(200);
    const cookies = exchanged.headers.getSetCookie().map((item) => item.split(';')[0]!);
    expect((await app.request('/public/session', { headers: { cookie: cookies.join('; ') } })).status).toBe(200);
    expect((await app.request('/public/recipient/inbox', { headers: { cookie: cookies.join('; ') } })).status).toBe(401);
    expect((await app.request('/public/recipient/passkeys/registration/options', { method: 'POST', headers: { cookie: cookies.join('; ') } })).status).toBe(401);
  });

  it('refuses inbox sessions that an invitation link opened before', async () => {
    const { app } = await setup();
    const session = (authenticationMethod: string) => new SignJWT({ accountId: 'a', email: 'a@example.com', authenticationMethod, kind: 'recipient-account' }).setProtectedHeader({ alg: 'HS256' }).setSubject('a').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
    const status = async (method: string) => (await app.request('/public/recipient/inbox', { headers: { cookie: `bc_recipient_session=${await session(method)}` } })).status;
    expect(await status('invitation')).toBe(401); expect(await status('email_code')).toBe(200); expect(await status('passkey')).toBe(200);
  });
});

describe('API token sign-in', () => {
  it('never finds or creates an account from an unverified email', async () => {
    Object.assign(config, { AUTH_MODE: 'oidc' });
    const { app, repository } = await setup(); const { privateKey, publicKey } = await generateKeyPair('RS256'); const jwk = { ...await exportJWK(publicKey), kid: 'k', alg: 'RS256' };
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => String(input instanceof Request ? input.url : input).endsWith('/keys') ? Response.json({ keys: [jwk] }) : Response.json({ authorization_endpoint: `${config.OIDC_ISSUER_URL}/a`, token_endpoint: `${config.OIDC_ISSUER_URL}/t`, jwks_uri: `${config.OIDC_ISSUER_URL}/keys` })));
    const request = async (subject: string, claims: Record<string, unknown>) => app.request('/v1/me', { headers: { authorization: `Bearer ${await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(subject).setIssuer(config.OIDC_ISSUER_URL).setAudience(config.OIDC_CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(privateKey)}` } });
    await repository.createCustomerEntity({ id: 'target', slug: 'target', legalName: 'Target', businessAddress: null, registrationNumber: null, jurisdiction: null });
    const victim = await repository.findOrCreateAccountByEmail('victim@example.com', 'Victim'); await repository.grantEntityMembership(victim.id, 'target', ['administrator'], permissionsForEntityRoles(['administrator']));
    expect((await request('attacker', { email: 'victim@example.com', email_verified: false })).status).toBe(403);
    expect((await request('attacker', { email: 'victim@example.com' })).status).toBe(403);
    expect((await request('attacker', { email: 'future@example.com', email_verified: false })).status).toBe(403);
    expect(await repository.findAccountByEmail('future@example.com')).toBeUndefined();
    expect(await (await request('victim', { email: 'victim@example.com', email_verified: true })).json()).toMatchObject({ id: victim.id });
    // Machine clients without an email, and accounts linked earlier, keep working.
    expect((await request('service', {})).status).toBe(200);
    const linked = await repository.findOrCreateAccountByIdentity('oidc', config.OIDC_ISSUER_URL, 'legacy', 'legacy@example.com', 'Legacy');
    expect(await (await request('legacy', { email: 'victim@example.com', email_verified: false })).json()).toMatchObject({ id: linked.id, email: 'legacy@example.com' });
  });
});

describe('company-supplied addresses', () => {
  it('treats every spelling of an internal address as private', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '100.64.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:169.254.169.254', '::ffff:172.16.0.1', '::ffff:7f00:1']) expect(isPrivateAddress(address), address).toBe(true);
    for (const address of ['1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect(isPrivateAddress(address), address).toBe(false);
  });

  it('refuses internal endpoints named by a company discovery document', async () => {
    const { app, repository } = await setup();
    await repository.createCustomerEntity({ id: 'attacker', slug: 'attacker', legalName: 'Attacker', businessAddress: null, registrationNumber: null, jurisdiction: null });
    await configurePlugin(repository, 'attacker', 'enterprise-oidc', { issuerUrl: 'https://1.1.1.1', clientId: 'client', clientSecret: 'secret', emailDomains: ['attacker.example'] }, true);
    let tokenEndpoint = 'https://169.254.169.254/latest'; const calls: Array<RequestInit | undefined> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => { calls.push(init); return Response.json({ authorization_endpoint: 'https://1.1.1.1/a', token_endpoint: tokenEndpoint, jwks_uri: 'https://1.1.1.1/k' }); }));
    Object.assign(config, { NODE_ENV: 'production' });
    expect((await app.request('/auth/sso/attacker')).status).toBe(409);
    tokenEndpoint = 'https://1.1.1.1/t'; expect((await app.request('/auth/sso/attacker')).status).toBe(302);
    expect(calls.every((init) => init?.redirect === 'error')).toBe(true);
  });
});
