import { InstallationSettingsSchema } from '@bytecrunch/contracts-domain';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
import { hashInvitationToken } from './external-auth.js';
import { encryptSecrets } from './integration-plugins.js';
import { MemoryRepository } from './repository.js';

const original = { ...config };
afterEach(() => { Object.assign(config, original); });
const PNG = `data:image/png;base64,${(await sharp({ create: { width: 200, height: 40, channels: 4, background: '#0f766e' } }).png().toBuffer()).toString('base64')}`;

async function setup(logoDataUrl: string | null = PNG) {
  const repository = new MemoryRepository(); await repository.init();
  await repository.changeInstallation((current) => ({
    record: { ...current, settings: InstallationSettingsSchema.parse({ productName: 'Acme Sign', logoDataUrl }), email: { host: 'smtp.acme.example', port: 587, security: 'starttls', username: 'mailer', from: 'Acme <sign@acme.example>', passwordCiphertext: encryptSecrets({ password: 'hunter2' }) } },
    event: { id: 'installation_event_test', type: 'settings.updated', actorAccountId: 'a', actorEmail: 'a@acme.example', changes: [], createdAt: new Date().toISOString() },
  }));
  Object.assign(config, { AUTH_MODE: 'oidc', OIDC_CLIENT_SECRET: 'a-shared-secret' });
  const app = createApp(repository);
  return { app, repository, ask: (headers: Record<string, string>) => app.request('/internal/sign-in-server', { headers }) };
}
const authorization = 'Bearer a-shared-secret';

describe('settings for the sign-in server', () => {
  it('gives the brand and email server to the holder of the client secret', async () => {
    const { ask, app } = await setup();
    const response = await ask({ authorization });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json() as { logo: { url: string } };
    expect(body).toMatchObject({ name: 'Acme Sign', smtp: { host: 'smtp.acme.example', security: 'starttls', username: 'mailer', password: 'hunter2' } });
    const logo = await app.request(new URL(body.logo.url).pathname);
    expect([logo.status, logo.headers.get('content-type'), logo.headers.get('cross-origin-resource-policy')]).toEqual([200, 'image/png', 'cross-origin']);
  });

  it('never answers without the secret, through a proxy, or without a sign-in server', async () => {
    const { ask } = await setup();
    const refused = [{}, { authorization: 'Bearer wrong' }, { authorization: 'Bearer ' }, { authorization, 'x-forwarded-for': '203.0.113.5' }, { authorization, forwarded: 'for=203.0.113.5' }];
    for (const headers of refused as Array<Record<string, string>>) {
      const response = await ask(headers);
      expect(response.status).toBe(404); expect(await response.text()).not.toContain('hunter2');
    }
    config.AUTH_MODE = 'dev';
    expect((await ask({ authorization })).status).toBe(404);
  });

  it('has no logo to show when none is set', async () => {
    const { app, ask } = await setup(null);
    expect((await app.request('/public/installation/logo.png')).status).toBe(404);
    expect(await (await ask({ authorization })).json()).toMatchObject({ logo: null });
  });
});

describe('accounts for invited people', () => {
  const token = 'membership-invitation-token';
  const headers = { authorization, 'content-type': 'application/json' };
  async function invited() {
    const { app, repository } = await setup(null); config.OIDC_ISSUER_URL = 'https://auth.acme.example/realms/bytecrunch';
    await repository.createEntityMemberInvitation({ id: 'member_inv_1', entityId: 'bytecrunch', email: 'new@acme.example', roles: ['viewer'], tokenHash: hashInvitationToken(token), status: 'pending', invitedByAccountId: 'a', acceptedByAccountId: null, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: new Date().toISOString(), acceptedAt: null });
    const request = (value = token) => app.request('/public/entity-member-invitations/account', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: value }) });
    const list = (extra = {}) => app.request('/internal/sign-in-server/accounts', { headers: { ...headers, ...extra } });
    const preview = async () => await (await app.request(`/public/entity-member-invitations/preview?token=${token}`)).json() as Record<string, unknown>;
    const done = (extra = {}) => app.request('/internal/sign-in-server/accounts/member_inv_1/done', { method: 'POST', headers: { ...headers, ...extra } });
    return { app, repository, request, list, preview, done };
  }

  it('passes the request to the sign-in server once, without giving away more than that', async () => {
    const { request, list, preview, done } = await invited();
    expect(await (await list()).json()).toMatchObject({ requests: [] });
    expect(await preview()).toMatchObject({ canCreateAccount: true, accountRequest: 'none' });
    const answer = await request(); expect(answer.status).toBe(202); expect(await answer.json()).toEqual({ accountRequest: 'working' });
    expect(await (await list()).json()).toEqual({ returnUrl: expect.stringMatching(/\/membership$/), requests: [{ id: 'member_inv_1', email: 'new@acme.example', requestedAt: expect.any(String) }] });
    await done(); expect(await preview()).toMatchObject({ accountRequest: 'done' });
    expect(await (await list()).json()).toMatchObject({ requests: [] });
    // Pressing the button again right away does not send another email.
    await request(); expect(await (await list()).json()).toMatchObject({ requests: [] });
  });

  it('answers only the sign-in server, and only for invitations that are open', async () => {
    const { repository, request, list, done, preview } = await invited(); expect((await request('some-other-long-invitation-token')).status).toBe(410);
    await request();
    for (const extra of [{ authorization: 'Bearer wrong' }, { 'x-forwarded-for': '203.0.113.5' }]) { expect((await list(extra)).status).toBe(404); expect((await done(extra)).status).toBe(404); }
    expect(await preview()).toMatchObject({ accountRequest: 'working' });
    const invitation = (await repository.getEntityMemberInvitation('member_inv_1'))!;
    await repository.saveEntityMemberInvitation({ ...invitation, signInAccount: { status: 'requested', requestedAt: new Date(Date.now() - 4 * 60_000).toISOString() } });
    expect(await preview()).toMatchObject({ accountRequest: 'failed' }); expect(await (await list()).json()).toMatchObject({ requests: [] });
    await repository.saveEntityMemberInvitation({ ...invitation, status: 'revoked' });
    expect(await (await list()).json()).toMatchObject({ requests: [] }); expect((await request()).status).toBe(410);
  });

  it('leaves accounts to another identity provider', async () => {
    const { request, preview } = await invited(); config.OIDC_ISSUER_URL = 'https://login.microsoftonline.com/tenant/v2.0';
    expect(await preview()).toMatchObject({ canCreateAccount: false }); expect((await request()).status).toBe(409);
  });
});
