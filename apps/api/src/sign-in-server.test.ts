import { InstallationSettingsSchema } from '@bytecrunch/contracts-domain';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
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
  return { app, ask: (headers: Record<string, string>) => app.request('/internal/sign-in-server', { headers }) };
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
