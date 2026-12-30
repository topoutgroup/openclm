import { auth, Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import { clientSkills } from './skills.js';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../api/src/app.js';
import { MemoryRepository } from '../../api/src/repository.js';
import type { Fetch } from './api.js';
import { isPublicAddress, metadataTarget } from './client/cimd.js';
import { redirectAllowed, redirectMatches } from './client/redirects.js';
import { loadConfig } from './config.js';
import { createHttpServer } from './http.js';

const PUBLIC = 'https://mcp.test';
const CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CIMD_ID = 'https://assistant.test/oauth/client.json';
const config = loadConfig({ MCP_PUBLIC_URL: PUBLIC, MCP_CLIENT_ENABLED: 'true', MCP_STAFF_ENABLED: 'false', MCP_CLIENT_METADATA_HOSTS: 'assistant.test', OPENCLM_API_URL: 'http://api.test', OPENCLM_WEB_URL: 'http://web.test' });

let api: ReturnType<typeof createApp>;
let repository: MemoryRepository;
let server: Server;
let base: string;
let emailedCode = '';

beforeEach(async () => {
  repository = new MemoryRepository();
  await repository.init();
  api = createApp(repository);
  const fetcher: Fetch = async (url, init) => {
    const response = await api.request(url, init);
    // Development sign-in returns the code that would have been emailed.
    if (url.endsWith('/recipient-auth/request')) emailedCode = ((await response.clone().json()) as { developmentCode?: string }).developmentCode ?? '';
    return response;
  };
  server = createHttpServer(config, { fetcher, fetchMetadata: async ({ host, path }) => ({ client_id: `https://${host}${path}`, client_name: 'Some Assistant', redirect_uris: [CALLBACK] }) });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(() => { server.close(); });

/** The server believes it is at its public address; send those requests to the test port. */
const web = (input: string | URL, init?: RequestInit) => fetch(String(input).replace(PUBLIC, base), { redirect: 'manual', ...init });

async function staff(method: string, path: string, body?: unknown): Promise<any> {
  const response = await api.request(`http://api.test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return response.json();
}

/** The sender drafts an agreement, sends it for review and invites the recipient. */
async function sent() {
  await staff('POST', '/v1/templates', { key: 'services', name: 'Services', description: '', content: 'Services Agreement\n\nThe Customer shall pay within 30 days.' });
  const agreement = await staff('POST', '/v1/agreements', { title: 'Acme services', templateKey: 'services', parties: [{ role: 'counterparty', entity: { legalName: 'Acme Ltd' }, minimumSignatures: 1, participants: [{ email: 'sam@acme.test', name: 'Sam Lee', role: 'signatory', required: true }] }] });
  await staff('POST', `/v1/agreements/${agreement.id}/review`);
  const recipient = agreement.participants.find((item: any) => item.email === 'sam@acme.test');
  // The link only ever goes by email, which is logged when no mail server is configured.
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  await staff('POST', `/v1/agreements/${agreement.id}/participants/${recipient.id}/invite`);
  const link = log.mock.calls.map(([line]) => /^Invitation for \S+: (\S+)$/.exec(String(line))).find(Boolean)![1]!;
  log.mockRestore();
  return { id: agreement.id as string, link };
}

function assistant(metadataDocument?: string) {
  const state: { client?: any; tokens?: any; verifier?: string; authorizeUrl?: URL } = {};
  const provider: OAuthClientProvider = {
    redirectUrl: CALLBACK,
    clientMetadata: { redirect_uris: [CALLBACK], client_name: 'ChatGPT', token_endpoint_auth_method: 'none' },
    ...(metadataDocument ? { clientMetadataUrl: metadataDocument } : {}),
    state: () => 'xyz',
    clientInformation: () => state.client,
    saveClientInformation: (value) => { state.client = value; },
    tokens: () => state.tokens,
    saveTokens: (value) => { state.tokens = value; },
    saveCodeVerifier: (value) => { state.verifier = value; },
    codeVerifier: () => state.verifier!,
    redirectToAuthorization: (url) => { state.authorizeUrl = url; },
  };
  return { state, provider };
}

const pendingIn = (html: string) => /name="pending" value="([^"]+)"/.exec(html)![1]!;
const submit = (fields: Record<string, string>) => web(`${PUBLIC}/client/oauth/authorize`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

async function signInAs(email: string, invitation: string, metadataDocument?: string) {
  const { state, provider } = assistant(metadataDocument);
  const options = { serverUrl: `${PUBLIC}/client/mcp`, fetchFn: web as typeof fetch };
  expect(await auth(provider, options)).toBe('REDIRECT');
  const first = await (await web(state.authorizeUrl!)).text();
  const second = await (await submit({ pending: pendingIn(first), email, invitation })).text();
  const done = await submit({ pending: pendingIn(second), code: emailedCode });
  expect(done.status).toBe(302);
  const callback = new URL(done.headers.get('location')!);
  expect(callback.searchParams.get('state')).toBe('xyz');
  const code = callback.searchParams.get('code')!;
  expect(await auth(provider, { ...options, authorizationCode: code, iss: callback.searchParams.get('iss')! })).toBe('AUTHORIZED');
  return { state, code };
}

async function connect(token: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/client/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }) as never);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }) as any;
    const text = result.content[0]?.text ?? '';
    return { ...result, text, data: result.structuredContent ?? (result.isError || !/^[[{]/.test(text) ? undefined : JSON.parse(text)) };
  };
  return { client, call };
}

describe('counterparty sign-in', () => {
  it('asks for sign-in and describes where to get it', async () => {
    const response = await web(`${PUBLIC}/client/mcp`, { method: 'POST' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource/client/mcp');
    expect((await web(`${PUBLIC}/mcp`, { method: 'POST' })).status).toBe(404);
  });

  it('works with dynamic registration', async () => {
    const { link } = await sent();
    const { state, code } = await signInAs('sam@acme.test', link);
    expect(state.client.client_id).not.toContain('https://');
    const again = await web(`${PUBLIC}/client/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: state.client.client_id, redirect_uri: CALLBACK, code_verifier: state.verifier! }).toString() });
    expect(again.status).toBe(400);
  });

  it('works with a client ID metadata document', async () => {
    const { link } = await sent();
    const { state } = await signInAs('sam@acme.test', link, CIMD_ID);
    expect(state.client.client_id).toBe(CIMD_ID);
  });

  it('will not register a callback it does not know', async () => {
    const response = await web(`${PUBLIC}/client/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://evil.test/cb'] }) });
    expect(response.status).toBe(400);
  });

  it('keeps callback and address checks tight', () => {
    expect(redirectAllowed('https://claude.ai.evil.test/api/mcp/auth_callback', [])).toBe(false);
    expect(redirectAllowed('http://localhost.evil.test/cb', [])).toBe(false);
    for (const uri of ['https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector/oauth/abc123', 'https://oauth-redirect.googleusercontent.com/r/my-project', 'https://callback.mistral.ai/v1/integrations_auth/oauth2_callback', 'https://vscode.dev/redirect']) expect(redirectAllowed(uri, []), uri).toBe(true);
    expect(redirectMatches(['http://localhost/callback'], 'http://localhost:5123/callback')).toBe(true);
    expect(redirectMatches(['http://localhost/callback'], 'http://localhost:5123/other')).toBe(false);
    for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1', '2002:7f00:1::']) expect(isPublicAddress(address), address).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(metadataTarget('https://chatgpt.com/oauth/client.json')).toEqual({ host: 'chatgpt.com', path: '/oauth/client.json' });
    // A path that looks like another site stays a path on the listed one.
    expect(metadataTarget('https://claude.ai//evil.test/c.json')).toEqual({ host: 'claude.ai', path: '//evil.test/c.json' });
    for (const id of ['https://evil.test/c.json', 'https://chatgpt.com.evil.test/c.json', 'https://claude.ai:8443/c.json']) expect(metadataTarget(id), id).toBeUndefined();
    for (const id of ['http://a.test/c.json', 'https://127.0.0.1/c.json', 'https://a.test/', 'https://u:p@a.test/c.json']) expect(metadataTarget(id), id).toBeUndefined();
  });
});

describe('counterparty tools', () => {
  it('delivers only the skills meant for the recipient', async () => {
    const { link } = await sent();
    const { state } = await signInAs('sam@acme.test', link);
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/client/mcp`), { requestInit: { headers: { authorization: `Bearer ${state.tokens.access_token}` } } }));
    const { skills } = await new SkillsClient(client).list();
    expect(skills.map((item) => item.frontmatter.name)).toEqual(['review-received-agreement', 'sign-received-agreement']);
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain('get_positions');
    for (const skill of clientSkills.skills) for (const [, text] of skill.files) expect(text).not.toContain('get_positions');
    const agreement = (await client.callTool({ name: 'my_agreements', arguments: {} })) as any;
    const detail = (await client.callTool({ name: 'get_agreement', arguments: { agreementId: JSON.parse(agreement.content[0].text)[0].id } })) as any;
    const shown = JSON.parse(detail.content[0].text);
    expect(shown.format).toBe('text');
    // The sender's values and unsent changes are theirs alone.
    for (const key of ['fields', 'missingFields', 'unsentDocumentChanges']) expect(shown).not.toHaveProperty(key);
    await client.close();
  });

  it('redlines, answers, confirms details and signs', async () => {
    const agreement = await sent();
    const { state } = await signInAs('sam@acme.test', agreement.link);
    const { client, call } = await connect(state.tokens.access_token);

    const tools = (await client.listTools()).tools;
    const appOnly = tools.filter((tool) => (tool._meta as any)?.ui?.visibility?.join() === 'app').map((tool) => tool.name).sort();
    expect(appOnly).toEqual(['approve_for_signature', 'confirm_details', 'nominate_signatory', 'reopen_review', 'resolve_redline', 'reply_to_redline', 'send_back', 'sign_agreement'].sort());

    expect((await call('my_agreements')).data).toMatchObject([{ id: agreement.id, waitingOnYou: 'review' }]);
    const ticket = async () => (await call('review_agreement', { agreementId: agreement.id }))._meta['openclm/ticket'] as string;
    expect((await call('send_back', { agreementId: agreement.id, ticket: 'made-up' })).text).toContain('agreement view');

    const drafted = await call('add_redline', { agreementId: agreement.id, originalText: '30 days', replacementText: '45 days' });
    expect(drafted.data.redlines, drafted.text).toHaveLength(1);
    // Private until sent.
    expect((await staff('GET', `/v1/agreements/${agreement.id}`)).suggestions).toHaveLength(0);
    const back = await call('send_back', { agreementId: agreement.id, ticket: await ticket() });
    expect(back.isError, back.text).toBeFalsy();
    const theirs = await staff('GET', `/v1/agreements/${agreement.id}`);
    expect(theirs.suggestions).toHaveLength(1);
    expect((await call('add_comment', { agreementId: agreement.id, body: 'late' })).text).toContain('not your turn');

    await staff('POST', `/v1/agreements/${agreement.id}/suggestions/${theirs.suggestions[0].id}/resolve`, { resolution: 'accepted' });
    await staff('POST', `/v1/agreements/${agreement.id}/send-review`, {});

    const details = await call('confirm_details', { agreementId: agreement.id, ticket: await ticket(), name: 'Sam Lee', title: 'Director', capacity: 'director', authorityConfirmed: true, legalName: 'Acme Ltd', businessAddress: '1 Main St' });
    expect(details.isError, details.text).toBeFalsy();
    // A changed company detail waits for the sender to accept it.
    const pending = await call('approve_for_signature', { agreementId: agreement.id, ticket: await ticket() });
    expect(pending.text).toContain('confirm its legal details');
    const party = (await staff('GET', `/v1/agreements/${agreement.id}`)).parties.find((item: any) => item.role === 'counterparty');
    await staff('POST', `/v1/agreements/${agreement.id}/parties/${party.id}/accept-entity`);
    const approved = await call('approve_for_signature', { agreementId: agreement.id, ticket: await ticket() });
    expect(approved.isError, approved.text).toBeFalsy();
    const signed = await call('sign_agreement', { agreementId: agreement.id, ticket: await ticket(), typedName: 'Sam Lee', intentConfirmed: true });
    expect(signed.isError, signed.text).toBeFalsy();
    expect(signed.data.agreement.participants.find((item: any) => item.isYou).status).toBe('signed');
    for (const key of ['youAreOwner', 'visibleTo', 'approval']) expect(signed.data.agreement).not.toHaveProperty(key);
    expect(signed.data.agreement.content).toContain('45 days');
    await client.close();
  });

  it('shows a person only their own agreements', async () => {
    const first = await sent();
    const { state } = await signInAs('sam@acme.test', first.link);
    const other = await staff('POST', '/v1/agreements', { title: 'Someone else', templateKey: 'services', parties: [{ role: 'counterparty', entity: { legalName: 'Other' }, minimumSignatures: 1, participants: [{ email: 'kim@other.test', name: 'Kim', role: 'signatory', required: true }] }] });
    const { client, call } = await connect(state.tokens.access_token);
    expect((await call('get_agreement', { agreementId: other.id })).isError).toBe(true);
    await client.close();
  });
});
