import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { PDFDocument } from 'pdf-lib';
import { config } from './config.js';
import { serverSigningSettings, signingSettings } from './installation.js';
import { sealPdf, validateSealedPdf } from './pdf-seal.js';
import { MemoryRepository } from './repository.js';

const original = { AUTH_MODE: config.AUTH_MODE, INSTALLATION_OWNER_EMAILS: config.INSTALLATION_OWNER_EMAILS };
afterEach(() => { Object.assign(config, original); });

async function setup() { const repository = new MemoryRepository(); await repository.init(); return { repository, app: createApp(repository) }; }
const json = (method: string, body?: unknown, headers: Record<string, string> = {}) => ({ method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function session(claims: Record<string, unknown>) {
  const token = await new SignJWT({ emailVerified: true, name: 'Someone', scopes: [], ...claims }).setProtectedHeader({ alg: 'HS256' }).setSubject(`sub-${String(claims.email)}`).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
  return { cookie: `bc_contracts_session=${token}` };
}

describe('installation settings', () => {
  it('serves the product name publicly and records who changed it', async () => {
    const { app } = await setup();
    expect(await (await app.request('/public/installation')).json()).toMatchObject({ productName: 'ByteCrunch Contracts' });
    const updated = await app.request('/v1/installation/settings', json('PUT', { productName: '  Acme Agreements ' }));
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ settings: { productName: 'Acme Agreements' }, history: [{ type: 'settings.updated', actorEmail: config.DEV_USER_EMAIL, changes: [{ field: 'productName', before: 'ByteCrunch Contracts', after: 'Acme Agreements' }] }] });
    expect(await (await app.request('/public/installation')).json()).toMatchObject({ productName: 'Acme Agreements' });
    const unchanged = await app.request('/v1/installation/settings', json('PUT', { productName: 'Acme Agreements' }));
    expect((await unchanged.json() as { history: unknown[] }).history).toHaveLength(1);
    expect((await app.request('/v1/installation/settings', json('PUT', { productName: ' ' }))).status).toBe(400);
  });

  it('replaces the seal and retention values from the server until they are removed again', async () => {
    const { app, repository } = await setup(); const server = serverSigningSettings();
    expect(await (await app.request('/v1/installation')).json()).toMatchObject({ signing: null, serverSigning: server });
    expect(signingSettings(await repository.getInstallation())).toEqual(server);
    const saved = { sealName: 'Müller (Legal) \\ Co', sealLocation: 'Zürich', sealContact: 'Legal (EU)', retentionDays: 30 };
    expect(await (await app.request('/v1/installation/signing', json('PUT', saved))).json()).toMatchObject({ signing: saved, history: [{ type: 'signing.updated' }] });
    const settings = signingSettings(await repository.getInstallation()); expect(settings).toEqual(saved);
    const pdf = await PDFDocument.create(); pdf.addPage();
    const sealed = await sealPdf(await pdf.save(), new Date().toISOString(), 'Product', settings);
    expect(await validateSealedPdf(sealed.bytes)).toMatchObject({ documentIntegrityValid: true });
    expect(Buffer.from(sealed.bytes).toString('latin1')).toContain('(Legal \\050EU\\051)');
    expect((await app.request('/v1/installation/signing', json('PUT', { ...saved, retentionDays: 0 }))).status).toBe(400);
    expect(await (await app.request('/v1/installation/signing', json('DELETE'))).json()).toMatchObject({ signing: null });
    expect(signingSettings(await repository.getInstallation())).toEqual(server);
    Object.assign(config, { AUTH_MODE: 'oidc', INSTALLATION_OWNER_EMAILS: 'owner@example.com' });
    expect((await app.request('/v1/installation/signing', json('PUT', saved, await session({ email: 'admin@example.com', platformIdentity: true })))).status).toBe(403);
  });

  it('keeps company administrators out and gives owners access without a company', async () => {
    const { app, repository } = await setup();
    Object.assign(config, { AUTH_MODE: 'oidc', INSTALLATION_OWNER_EMAILS: 'Owner@Example.com' });
    const owner = await session({ email: 'owner@example.com', platformIdentity: true });
    const admin = await session({ email: 'admin@example.com', platformIdentity: true });
    const account = await repository.findOrCreateAccountByEmail('admin@example.com', 'Admin');
    await repository.grantEntityMembership(account.id, 'bytecrunch', ['administrator'], ['entity.manage']);
    expect((await app.request('/v1/installation')).status).toBe(401);
    expect((await app.request('/v1/installation', { headers: owner })).status).toBe(200);
    for (const request of [app.request('/v1/installation', { headers: admin }), app.request('/v1/installation/settings', json('PUT', { productName: 'X' }, admin)), app.request('/v1/installation/owners', json('POST', { email: 'admin@example.com' }, admin)), app.request('/v1/installation/owners/owner@example.com', json('DELETE', undefined, admin))]) expect((await request).status).toBe(403);
    expect(await (await app.request('/v1/me', { headers: admin })).json()).toMatchObject({ installationOwner: false });
    expect(await (await app.request('/v1/me', { headers: owner })).json()).toMatchObject({ installationOwner: true });
  });

  it('refuses an owner email asserted by company SSO, even when it claims the platform issuer', async () => {
    const { app } = await setup();
    Object.assign(config, { AUTH_MODE: 'oidc', INSTALLATION_OWNER_EMAILS: 'owner@example.com' });
    const spoofed = await session({ email: 'owner@example.com', issuer: config.OIDC_ISSUER_URL, tenantId: 'bytecrunch' });
    expect((await app.request('/v1/installation', { headers: spoofed })).status).toBe(403);
    const unverified = await session({ email: 'owner@example.com', platformIdentity: true, emailVerified: false });
    expect((await app.request('/v1/installation', { headers: unverified })).status).toBe(403);
  });

  it('adds and removes owners but protects server owners and the last owner', async () => {
    const { app } = await setup();
    Object.assign(config, { AUTH_MODE: 'oidc', INSTALLATION_OWNER_EMAILS: 'owner@example.com' });
    const owner = await session({ email: 'owner@example.com', platformIdentity: true }); const second = await session({ email: 'second@example.com', platformIdentity: true });
    const added = await app.request('/v1/installation/owners', json('POST', { email: 'Second@Example.com' }, owner));
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ owners: [{ email: 'owner@example.com', source: 'server' }, { email: 'second@example.com', source: 'app', addedBy: 'owner@example.com' }] });
    expect((await app.request('/v1/installation', { headers: second })).status).toBe(200);
    expect((await app.request('/v1/installation/owners/owner%40example.com', json('DELETE', undefined, second))).status).toBe(409);
    config.INSTALLATION_OWNER_EMAILS = '';
    expect((await app.request('/v1/installation/owners/second%40example.com', json('DELETE', undefined, second))).status).toBe(409);
    config.INSTALLATION_OWNER_EMAILS = 'owner@example.com';
    expect((await app.request('/v1/installation/owners/second%40example.com', json('DELETE', undefined, owner))).status).toBe(200);
    expect((await app.request('/v1/installation', { headers: second })).status).toBe(403);
  });
});
