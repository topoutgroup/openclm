import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { randomUUID } from 'node:crypto';
import { CreateAgreementSchema, permissionsForEntityRoles } from '@bytecrunch/contracts-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
import { hashInvitationToken } from './external-auth.js';
import { configurePlugin } from './integration-plugins.js';
import { MemoryRepository } from './repository.js';

const original = { ...config };
afterEach(() => { Object.assign(config, original); vi.unstubAllGlobals(); });

const victimEmail = 'victim@other.example';
const post = (headers: Record<string, string>, body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function cookie(claims: Record<string, unknown>, subject = 'subject') {
  const token = await new SignJWT({ emailVerified: true, name: 'Someone', scopes: [], ...claims }).setProtectedHeader({ alg: 'HS256' }).setSubject(subject).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
  return { cookie: `bc_contracts_session=${token}` };
}

// The attacker administers `attacker` and controls its SSO. The victim administers `target`.
async function setup() {
  Object.assign(config, { AUTH_MODE: 'oidc' });
  const repository = new MemoryRepository(); await repository.init(); const app = createApp(repository);
  const company = (slug: string) => repository.createCustomerEntity({ id: slug, slug, legalName: slug, businessAddress: null, registrationNumber: null, jurisdiction: null });
  await company('attacker'); await company('target');
  await configurePlugin(repository, 'attacker', 'enterprise-oidc', { issuerUrl: config.OIDC_ISSUER_URL, clientId: 'client', clientSecret: 'secret', jwksUri: 'http://localhost:9/keys', emailDomains: ['other.example'] }, true);
  const platform = await cookie({ email: victimEmail, platformIdentity: true }, 'victim-platform-subject');
  const victim = await repository.findOrCreateAccountByEmail(victimEmail, 'Victim');
  await repository.grantEntityMembership(victim.id, 'target', ['administrator'], permissionsForEntityRoles(['administrator']));
  const source = (await repository.listTemplates('bytecrunch')).find((item) => item.key === 'mutual-nda')!;
  await repository.createTemplate('target', { key: source.key, name: source.name, description: source.description, content: source.content });
  await repository.createAgreement('target', CreateAgreementSchema.parse({ title: 'Target NDA', templateKey: source.key, participants: [{ email: victimEmail, name: 'Victim', role: 'signatory', required: true }] }));
  const spoofed = await cookie({ email: victimEmail, issuer: config.OIDC_ISSUER_URL, tenantId: 'attacker' }, 'victim-platform-subject');
  return { app, repository, platform, spoofed, victim };
}

describe('company SSO session scope', () => {
  it('cannot reach the other companies of an email address it asserts', async () => {
    const { app, platform, spoofed } = await setup();
    const me = await (await app.request('/v1/me', { headers: spoofed })).json() as { activeEntityId: string; entities: Array<{ entityId: string }> };
    expect(me.activeEntityId).toBe('attacker'); expect(me.entities.map((item) => item.entityId)).toEqual(['attacker']);
    for (const path of ['/v1/agreements', '/v1/entity-members', '/v1/templates']) expect((await app.request(path, { headers: { ...spoofed, 'x-bytecrunch-entity-id': 'target' } })).status).toBe(403);
    expect((await app.request('/v1/agreements', { headers: { ...platform, 'x-bytecrunch-entity-id': 'target' } })).status).toBe(200);
    expect((await app.request('/v1/entities', post(spoofed, { slug: 'extra', legalName: 'Extra' }))).status).toBe(403);
  });

  it('hides work from other companies in the action inbox', async () => {
    const { app, platform, spoofed } = await setup();
    await app.request('/v1/me', { headers: spoofed });
    const work = async (headers: Record<string, string>) => ((await (await app.request('/v1/my-work', { headers })).json()) as Array<{ tenantId: string }>).map((item) => item.tenantId);
    expect(await work(platform)).toEqual(['target']); expect(await work(spoofed)).toEqual([]);
  });

  it('cannot accept an invitation from another company', async () => {
    const { app, repository, platform, spoofed } = await setup(); const token = `invitation-${randomUUID()}`;
    await repository.createCustomerEntity({ id: 'third', slug: 'third', legalName: 'third', businessAddress: null, registrationNumber: null, jurisdiction: null });
    await repository.createEntityMemberInvitation({ id: 'member_inv', entityId: 'third', email: victimEmail, roles: ['administrator'], tokenHash: hashInvitationToken(token), status: 'pending', invitedByAccountId: 'inviter', acceptedByAccountId: null, expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString(), acceptedAt: null });
    expect((await app.request('/v1/entity-member-invitations/accept', post(spoofed, { token }))).status).toBe(403);
    expect((await app.request('/v1/entity-member-invitations/accept', post(platform, { token }))).status).toBe(200);
  });

  it('does not use the bootstrap administrator rules', async () => {
    const { app, repository } = await setup();
    Object.assign(config, { BOOTSTRAP_ENTITY_ID: 'target', BOOTSTRAP_MEMBER_EMAIL_DOMAINS: 'boot.example', BOOTSTRAP_ADMIN_EMAILS: 'boss@boot.example' });
    const headers = await cookie({ email: 'boss@boot.example', issuer: 'https://idp.example', tenantId: 'attacker' });
    await app.request('/v1/me', { headers });
    expect(await repository.listEntityMembers('target')).toHaveLength(1);
    const real = await cookie({ email: 'boss@boot.example', platformIdentity: true }, 'boss');
    expect(await (await app.request('/v1/me', { headers: real })).json()).toMatchObject({ activeEntityId: 'target' });
  });

  it('cannot claim a platform identity by copying its issuer and subject', async () => {
    const { app } = await setup();
    const planted = await cookie({ email: 'mallory@other.example', issuer: config.OIDC_ISSUER_URL, tenantId: 'attacker' }, 'future-subject');
    const mallory = await (await app.request('/v1/me', { headers: planted })).json() as { id: string };
    const later = await (await app.request('/v1/me', { headers: await cookie({ email: 'newcomer@example.com', platformIdentity: true }, 'future-subject') })).json() as { id: string };
    expect(later.id).not.toBe(mallory.id);
  });

  it('asks for a new sign-in when a session does not state its origin', async () => {
    const { app } = await setup();
    expect((await app.request('/v1/me', { headers: await cookie({ email: victimEmail, tenantId: 'target' }) })).status).toBe(401);
  });

  it('does not add the account behind an asserted email to the company', async () => {
    const { app, repository, platform, spoofed, victim } = await setup();
    const spoofedMe = await (await app.request('/v1/me', { headers: spoofed })).json() as { id: string };
    expect(spoofedMe.id).not.toBe(victim.id);
    expect((await repository.listEntityMemberships(victim.id)).map((item) => item.entityId)).toEqual(['target']);
    expect(await (await app.request('/v1/me', { headers: platform })).json()).toMatchObject({ id: victim.id, activeEntityId: 'target' });
    expect((await repository.findAccountByEmail(victimEmail))?.id).toBe(victim.id);
    const again = await cookie({ email: victimEmail, issuer: 'https://new-idp.example', tenantId: 'attacker' }, 'new-subject');
    expect(await (await app.request('/v1/me', { headers: again })).json()).toMatchObject({ id: spoofedMe.id });
  });

  it('keeps the existing account of someone who already belongs to the company', async () => {
    const { app, repository } = await setup();
    const member = await repository.findOrCreateAccountByEmail('member@other.example', 'Member');
    const membership = await repository.grantEntityMembership(member.id, 'attacker', ['administrator'], permissionsForEntityRoles(['administrator']));
    const headers = await cookie({ email: 'member@other.example', issuer: 'https://idp.example', tenantId: 'attacker' }, 'member');
    expect(await (await app.request('/v1/me', { headers })).json()).toMatchObject({ id: member.id, entities: [{ roles: ['administrator'] }] });
    membership.status = 'suspended'; await repository.saveEntityMembership(membership);
    expect((await app.request('/v1/agreements', { headers })).status).toBe(403);
  });

  it('issues a company-limited session from the real SSO callback', async () => {
    const { app } = await setup(); const { privateKey, publicKey } = await generateKeyPair('RS256'); const jwk = { ...await exportJWK(publicKey), kid: 'k', alg: 'RS256' };
    let nonce = '';
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/keys')) return Response.json({ keys: [jwk] });
      if (url.endsWith('/token')) return Response.json({ id_token: await new SignJWT({ email: victimEmail, email_verified: true, nonce, platformIdentity: true }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject('victim-platform-subject').setIssuer(config.OIDC_ISSUER_URL).setAudience('client').setIssuedAt().setExpirationTime('5m').sign(privateKey) });
      return Response.json({ authorization_endpoint: 'http://localhost:9/authorize', token_endpoint: 'http://localhost:9/token', jwks_uri: 'http://localhost:9/keys' });
    }));
    const login = await app.request('/auth/sso/attacker'); expect(login.status).toBe(302);
    const target = new URL(login.headers.get('location')!); nonce = target.searchParams.get('nonce')!;
    const callback = await app.request(`/auth/entity-callback?code=c&state=${target.searchParams.get('state')}`, { headers: { cookie: login.headers.get('set-cookie')!.split(';')[0]! } });
    expect(callback.status).toBe(302);
    const session = callback.headers.getSetCookie().find((item) => item.startsWith('bc_contracts_session='))!.split(';')[0]!;
    expect(await (await app.request('/v1/me', { headers: { cookie: session } })).json()).toMatchObject({ activeEntityId: 'attacker', entities: [{ entityId: 'attacker' }], installationOwner: false });
    expect((await app.request('/v1/agreements', { headers: { cookie: session, 'x-bytecrunch-entity-id': 'target' } })).status).toBe(403);
  });
});
