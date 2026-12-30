import { createServer, type AddressInfo, type Server } from 'node:net';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
import { MemoryRepository } from './repository.js';

const original = { AUTH_MODE: config.AUTH_MODE, INSTALLATION_OWNER_EMAILS: config.INSTALLATION_OWNER_EMAILS, SMTP_HOST: config.SMTP_HOST, NODE_ENV: config.NODE_ENV };
let smtp: Server | undefined;
afterEach(() => { Object.assign(config, original); smtp?.close(); });

async function setup() { const repository = new MemoryRepository(); await repository.init(); return { repository, app: createApp(repository) }; }
const json = (method: string, body?: unknown, headers: Record<string, string> = {}) => ({ method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function session(email: string) {
  const token = await new SignJWT({ emailVerified: true, name: 'Someone', scopes: [], email, platformIdentity: true }).setProtectedHeader({ alg: 'HS256' }).setSubject(`sub-${email}`).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
  return { cookie: `bc_contracts_session=${token}` };
}

/** Just enough of an SMTP server to show that sign-in and delivery really happen. */
async function fakeSmtp() {
  const received: string[] = [];
  smtp = createServer((socket) => {
    let inData = false;
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      const text = chunk.toString();
      received.push(text);
      if (inData) { if (text.endsWith('\r\n.\r\n')) { inData = false; socket.write('250 ok\r\n'); } return; }
      if (/^EHLO/i.test(text)) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
      else if (/^AUTH PLAIN/i.test(text)) socket.write('235 ok\r\n');
      else if (/^DATA/i.test(text)) { inData = true; socket.write('354 go\r\n'); }
      else if (/^QUIT/i.test(text)) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  });
  await new Promise<void>((resolve) => smtp!.listen(0, '127.0.0.1', resolve));
  return { port: (smtp.address() as AddressInfo).port, received };
}

const email = (port: number, extra: object = {}) => ({ host: '127.0.0.1', port, security: 'none', username: 'mailer', password: 's3cret', from: 'Acme <contracts@acme.test>', ...extra });

describe('first-run setup', () => {
  it('walks a server-named owner from nothing to a company, and only an owner', async () => {
    const { app } = await setup();
    Object.assign(config, { AUTH_MODE: 'oidc', INSTALLATION_OWNER_EMAILS: 'owner@acme.test' });
    const owner = await session('owner@acme.test'); const stranger = await session('someone@else.test');
    expect(await (await app.request('/v1/me', { headers: owner })).json()).toMatchObject({ setupRequired: true, entities: [] });
    expect(await (await app.request('/v1/me', { headers: stranger })).json()).toMatchObject({ setupRequired: false });
    expect((await app.request('/v1/installation/setup/complete', json('POST', undefined, stranger))).status).toBe(403);

    const created = await (await app.request('/v1/entities', json('POST', { legalName: 'Acme LLC', slug: 'acme' }, owner))).json() as { id: string };
    const headers = { ...owner, 'x-bytecrunch-entity-id': created.id };
    const profile = await app.request('/v1/entity/profile', json('PUT', { legalName: 'Acme Holdings LLC', businessAddress: '1 Main St', registrationNumber: null, jurisdiction: 'Illinois' }, headers));
    expect(await profile.json()).toMatchObject({ id: created.id, slug: 'acme', legalName: 'Acme Holdings LLC', jurisdiction: 'Illinois' });

    expect((await app.request('/v1/installation/setup/complete', json('POST', undefined, owner))).status).toBe(200);
    expect(await (await app.request('/v1/me', { headers: owner })).json()).toMatchObject({ setupRequired: false });
  });

  it('sends through the saved mail server without ever returning the password', async () => {
    const { app, repository } = await setup();
    const server = await fakeSmtp();
    const saved = await app.request('/v1/installation/email', json('PUT', email(server.port)));
    const body = await saved.text();
    expect(saved.status, body).toBe(200);
    expect(body).not.toContain('s3cret');
    expect(JSON.parse(body)).toMatchObject({ email: { username: 'mailer', passwordSet: true }, history: [{ type: 'email.updated' }] });
    expect((await repository.getInstallation()).email!.passwordCiphertext).not.toContain('s3cret');

    const test = await app.request('/v1/installation/email/test', json('POST'));
    expect(test.status, await test.clone().text()).toBe(200);
    const wire = server.received.join('');
    expect(wire).toContain(Buffer.from('\0mailer\0s3cret').toString('base64'));
    expect(wire).toContain(`RCPT TO:<${config.DEV_USER_EMAIL}>`);
    expect(await (await app.request('/public/installation')).text()).not.toContain('mailer');
  });

  it('will not reuse a saved password for a different server', async () => {
    const { app } = await setup();
    await app.request('/v1/installation/email', json('PUT', email(2525)));
    const { password, ...without } = email(2525);
    expect((await app.request('/v1/installation/email', json('PUT', without))).status).toBe(200);
    expect((await app.request('/v1/installation/email', json('PUT', { ...without, host: 'mail.attacker.test' }))).status).toBe(409);
  });

  it('will not carry a saved password over to an unprotected connection', async () => {
    const { app } = await setup();
    await app.request('/v1/installation/email', json('PUT', email(587, { security: 'starttls' })));
    const { password, ...without } = email(587);
    expect((await app.request('/v1/installation/email', json('PUT', without))).status).toBe(409);
    expect((await app.request('/v1/installation/email', json('PUT', { ...without, port: 465, security: 'tls' }))).status).toBe(200);
  });

  it('keeps using the server settings until others are saved, and goes back to them on removal', async () => {
    const { app } = await setup();
    const server = await fakeSmtp();
    Object.assign(config, { SMTP_HOST: '127.0.0.1', SMTP_PORT: server.port, SMTP_FROM: 'Server <server@acme.test>' });
    const serverEmail = { host: '127.0.0.1', port: server.port, from: 'Server <server@acme.test>' };
    expect(await (await app.request('/v1/installation')).json()).toMatchObject({ email: null, emailFromServer: true, serverEmail });
    expect((await app.request('/v1/installation/email/test', json('POST'))).status).toBe(200);
    expect(server.received.join('')).toContain('MAIL FROM:<server@acme.test>');

    await app.request('/v1/installation/email', json('PUT', email(server.port)));
    expect((await app.request('/v1/installation/email/test', json('POST'))).status).toBe(200);
    expect(server.received.join('')).toContain('MAIL FROM:<contracts@acme.test>');

    expect(await (await app.request('/v1/installation/email', { method: 'DELETE' })).json()).toMatchObject({ email: null, emailFromServer: true, serverEmail });
    server.received.length = 0;
    expect((await app.request('/v1/installation/email/test', json('POST'))).status).toBe(200);
    expect(server.received.join('')).toContain('MAIL FROM:<server@acme.test>');
  });

  it('records what changed about email, never the password', async () => {
    const { app } = await setup();
    const put = async (body: unknown) => (await (await app.request('/v1/installation/email', json('PUT', body))).json() as { history: Array<{ changes: unknown[] }> }).history;
    await put(email(2525));
    const { password, ...without } = email(2525);
    expect(await put(without)).toHaveLength(1);
    expect((await put({ ...without, from: 'New <new@acme.test>' }))[0]!.changes).toEqual([{ field: 'email.from', before: 'Acme <contracts@acme.test>', after: 'New <new@acme.test>' }]);
    const history = await put({ ...without, from: 'New <new@acme.test>', password: 'other-s3cret' });
    expect(history[0]!.changes).toEqual([{ field: 'email.password', before: null, after: 'set' }]);
    expect(JSON.stringify(history)).not.toContain('s3cret');
  });

  it('refuses to log invitation links on a deployed server with no email', async () => {
    const { app } = await setup();
    Object.assign(config, { NODE_ENV: 'production', SMTP_HOST: undefined });
    const test = await app.request('/v1/installation/email/test', json('POST'));
    expect(test.status).toBe(409);
    expect(await test.text()).toContain('Email is not set up yet');
  });
});
