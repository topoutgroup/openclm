import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { config } from './config.js';
import { MemoryRepository } from './repository.js';

const original = { ...config };
afterEach(() => { Object.assign(config, original); vi.unstubAllGlobals(); });

const sessionFor = (claims: Record<string, unknown>) => new SignJWT({ email: 'a@example.com', emailVerified: true, name: 'A', scopes: [], ...claims }).setProtectedHeader({ alg: 'HS256' }).setSubject('a').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(config.SESSION_SECRET));
const endpoint = 'https://id.example.com/logout';
async function signOut(cookie: string, discovery: () => Promise<Response> = async () => Response.json({ end_session_endpoint: endpoint })) {
  Object.assign(config, { AUTH_MODE: 'oidc' }); vi.stubGlobal('fetch', vi.fn(discovery));
  const repository = new MemoryRepository(); await repository.init();
  const response = await createApp(repository).request('/auth/logout', { method: 'POST', headers: { cookie } });
  expect(response.status).toBe(200);
  const cleared = response.headers.getSetCookie();
  expect(cleared.some((item) => item.startsWith('bc_contracts_session=;') && item.includes('Max-Age=0'))).toBe(true);
  expect(cleared.some((item) => item.startsWith('bc_contracts_id_token=;') && item.includes('Path=/auth'))).toBe(true);
  return (await response.json() as { continueUrl: string | null }).continueUrl;
}

// The provider's details are remembered once read, so the outage comes first.
describe('signing out', () => {
  it('still ends the workspace session when the identity provider cannot be reached', async () => {
    expect(await signOut(`bc_contracts_session=${await sessionFor({ platformIdentity: true })}`, async () => { throw new Error('down'); })).toBeNull();
  });
  it('leaves a company SSO session at the company alone', async () => {
    expect(await signOut(`bc_contracts_session=${await sessionFor({ issuer: 'https://sso.company.example', tenantId: 'company' })}`)).toBeNull();
  });
  it('goes on to end the session at the deployment’s own identity provider', async () => {
    const url = new URL((await signOut(`bc_contracts_session=${await sessionFor({ platformIdentity: true })}; bc_contracts_id_token=the-token`))!);
    expect(url.origin + url.pathname).toBe(endpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: config.OIDC_CLIENT_ID, post_logout_redirect_uri: new URL('/', config.WEB_URL).toString(), id_token_hint: 'the-token' });
  });
});
