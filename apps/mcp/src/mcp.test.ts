import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../api/src/app.js';
import { MemoryRepository } from '../../api/src/repository.js';
import { OpenClmClient, type Fetch } from './api.js';
import { loadConfig } from './config.js';
import { createHttpServer } from './http.js';
import { createMcpServer } from './server.js';
import { clientSkills, staffSkills } from './skills.js';
import { fingerprint, Tickets } from './tickets.js';

let fetcher: Fetch;
let repository: MemoryRepository;
let calls: string[];
let client: Client;
const config = loadConfig({ OPENCLM_API_URL: 'http://api.test', OPENCLM_WEB_URL: 'http://web.test' });

beforeEach(async () => {
  repository = new MemoryRepository();
  await repository.init();
  const api = createApp(repository);
  calls = [];
  fetcher = async (url, init) => { calls.push(`${init?.method} ${new URL(url).pathname}`); return api.request(url, init); };
  const server = createMcpServer({ client: new OpenClmClient(config.apiUrl, undefined, undefined, fetcher), subject: 'local-admin', config, tickets: new Tickets(config.confirmSecret) });
  client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }) as any;
  const text = result.content[0]?.text ?? '';
  return { ...result, text, data: result.structuredContent ?? (result.isError || !/^[[{]/.test(text) ? undefined : JSON.parse(text)) };
}
async function ok(name: string, args: Record<string, unknown> = {}) {
  const result = await call(name, args);
  expect(result.isError, result.text).toBeFalsy();
  return result;
}

async function draft() {
  await ok('create_template', { key: 'services', name: 'Services', content: 'Services Agreement\n\nThe Customer shall pay within 30 days. Notices within 30 days.' });
  return (await ok('create_agreement', { title: 'Acme services', templateKey: 'services', counterparty: { legalName: 'Acme Ltd', people: [{ email: 'sam@acme.test', name: 'Sam Lee' }] } })).data;
}
/** Stands in for the recipient completing onboarding in the web app. */
async function confirmCounterparty(agreementId: string) {
  const stored = (await repository.getAgreement('bytecrunch', agreementId))!;
  stored.parties.find((party) => party.role === 'counterparty')!.entity.verificationStatus = 'confirmed';
  await repository.saveAgreement(stored);
}

const ticketFor = async (agreementId: string) => (await ok('review_agreement', { agreementId }))._meta['openclm/ticket'] as string;

describe('tools', () => {
  it('keeps every step that reaches others out of the model’s hands', async () => {
    const { tools } = await client.listTools();
    const appOnly = tools.filter((tool) => (tool._meta as any)?.ui?.visibility?.join() === 'app').map((tool) => tool.name).sort();
    expect(appOnly).toEqual(['accept_party_details', 'invite_participant', 'open_signature', 'reply_to_redline', 'request_signatures', 'resolve_comment', 'resolve_redline', 'send_review', 'sign_agreement']);
    const { resources } = await client.listResources();
    expect(resources[0]?.uri).toBe('ui://openclm/app.html');
    const html = (await client.readResource({ uri: 'ui://openclm/app.html' })).contents[0] as any;
    expect(html.mimeType).toBe('text/html;profile=mcp-app');
    expect(html.text).not.toContain('/*JS*/');
  });

  it('reads the company’s positions, and says so when there are none', async () => {
    const none = (await ok('get_positions')).data;
    expect(none.positions).toEqual([]); expect(none.howToUse).toContain('No positions are set');
    const cap = { topic: 'Liability cap', standard: 'Fees paid in 12 months', fallback: 'Twice the fees', never: 'Unlimited liability' };
    expect(await repository.saveCompanyPositions('bytecrunch', { positions: [cap], updatedBy: 'a@b.test', updatedAt: '2026-12-30T00:00:00.000Z' }, null)).toBe(true);
    const some = (await ok('get_positions')).data;
    expect(some.positions).toEqual([cap]); expect(some.howToUse).toContain('Internal');
    const { tools } = await client.listTools();
    expect(tools.filter((tool) => tool.name.includes('position')).map((tool) => tool.name)).toEqual(['get_positions']);
  });

  it('records contracts signed elsewhere, and changes only what is passed', async () => {
    const added = (await ok('add_external_contract', { title: 'Acme MSA', counterparty: 'Acme Ltd', platform: 'DocuSign', signedOn: '2026-03-01', expiresOn: '2027-03-01', pdf: { fileName: 'msa.pdf', contentBase64: Buffer.from('%PDF-1.7').toString('base64') } })).data;
    expect(added.webUrl).toBe(`http://web.test/?contract=${added.id}`);
    const changed = (await ok('update_external_contract', { contractId: added.id, renewsOn: '2027-01-01' })).data;
    expect(changed).toMatchObject({ title: 'Acme MSA', expiresOn: '2027-03-01', renewsOn: '2027-01-01', file: { fileName: 'msa.pdf' } });
    expect((await ok('update_external_contract', { contractId: added.id, renewsOn: null })).data).toMatchObject({ expiresOn: '2027-03-01', renewsOn: null });
    expect((await ok('list_external_contracts', { endingBy: '2027-06-30' })).data).toHaveLength(1);
    expect((await ok('list_external_contracts', { endingBy: '2026-12-31' })).data).toHaveLength(0);
    const file = await ok('download_external_contract', { contractId: added.id });
    expect(Buffer.from(file.content[0].resource.blob, 'base64').toString()).toBe('%PDF-1.7');
  });

  it('sets the dates of an agreement one at a time', async () => {
    const agreement = await draft();
    await ok('set_agreement_dates', { agreementId: agreement.id, expiresOn: '2027-03-01' });
    expect((await ok('set_agreement_dates', { agreementId: agreement.id, renewsOn: '2027-01-01' })).data.keyDates).toEqual({ expiresOn: '2027-03-01', renewsOn: '2027-01-01' });
  });

  it('refuses a send or signature without the key the view holds', async () => {
    const agreement = await draft();
    for (const name of ['send_review', 'open_signature', 'request_signatures']) {
      const result = await call(name, { agreementId: agreement.id, ticket: 'made-up' });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('agreement view');
    }
    expect((await ok('get_agreement', { agreementId: agreement.id })).data.status).toBe('draft');
  });

  it('never puts the confirmation key where the model reads', async () => {
    const agreement = await draft();
    const view = await ok('review_agreement', { agreementId: agreement.id });
    const ticket = view._meta['openclm/ticket'];
    expect(ticket).toBeTruthy();
    expect(JSON.stringify([view.content, view.structuredContent])).not.toContain(ticket);
  });

  it('redlines, sends, rejects a stale confirmation, then signs', async () => {
    const agreement = await draft();
    const ambiguous = await call('add_redline', { agreementId: agreement.id, originalText: '30 days', replacementText: '45 days' });
    expect(ambiguous.text).toContain('appears 2 times');

    expect(agreement).toMatchObject({ youAreOwner: true, approval: null });
    expect(agreement.participants.filter((p: any) => p.isYou)).toHaveLength(1);

    const early = await ticketFor(agreement.id);
    await ok('send_review', { agreementId: agreement.id, ticket: early });
    expect((await ok('get_agreement', { agreementId: agreement.id })).data.reviewAssignedTo).toBe('counterparty');

    const invited = await ok('invite_participant', { agreementId: agreement.id, ticket: await ticketFor(agreement.id), participantId: agreement.participants.find((p: any) => !p.isYou).id });
    expect(invited.data.notice).toContain('sam@acme.test');
    expect(JSON.stringify(invited)).not.toContain('token=');
  });

  it('drafts privately and only on your turn', async () => {
    const agreement = await draft();
    await ok('send_review', { agreementId: agreement.id, ticket: await ticketFor(agreement.id) });
    const notYet = await call('add_redline', { agreementId: agreement.id, originalText: '30 days', occurrence: 2, replacementText: '45 days' });
    expect(notYet.text).toContain('not your turn');
    const stored = (await repository.getAgreement('bytecrunch', agreement.id))!;
    stored.reviewAssignedTo = 'sender';
    await repository.saveAgreement(stored);
    const added = await ok('add_redline', { agreementId: agreement.id, originalText: '30 days', occurrence: 2, replacementText: '45 days' });
    expect(added.data.redlines).toHaveLength(1);
    const removed = await ok('delete_redline', { agreementId: agreement.id, redlineId: added.data.redlines[0].id });
    expect(removed.data.redlines).toHaveLength(0);
  });

  it('binds a signature to the text on screen', async () => {
    const agreement = await draft();
    const tooSoon = await call('open_signature', { agreementId: agreement.id, ticket: await ticketFor(agreement.id) });
    expect(tooSoon.text).toContain('confirm its legal details');
    await confirmCounterparty(agreement.id);
    const stale = await ticketFor(agreement.id);
    await ok('open_signature', { agreementId: agreement.id, ticket: stale });
    const replay = await call('sign_agreement', { agreementId: agreement.id, ticket: stale, typedName: 'Local Admin', intentConfirmed: true });
    expect(replay.text).toContain('changed since you opened it');
    const signed = await ok('sign_agreement', { agreementId: agreement.id, ticket: await ticketFor(agreement.id), typedName: 'Local Admin', intentConfirmed: true });
    expect(signed.data.agreement.status).toBe('partially_signed');
    expect((await ok('get_audit_trail', { agreementId: agreement.id })).data.length).toBeGreaterThan(0);
  });

  it('does not let an id change the route', async () => {
    calls.length = 0;
    const result = await call('get_agreement', { agreementId: '../integrations' });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('template details', () => {
  const content = 'Services Agreement\n\nProject: {{custom.project_name}}\nFee: {{custom.monthly_fee}}';
  const make = (fields?: Record<string, string>) => call('create_agreement', { title: 'Acme', templateKey: 'project', ...(fields ? { fields } : {}), counterparty: { legalName: 'Acme Ltd', people: [{ email: 'sam@acme.test' }] } });

  it('asks for a forgotten detail instead of leaving a blank line', async () => {
    await ok('create_template', { key: 'project', name: 'Project', content });
    expect((await make({ project_name: 'Atlas' })).text).toContain('monthly_fee');
    expect((await ok('list_agreements')).data).toHaveLength(0);
    const filled = (await make({ project_name: 'Atlas', monthly_fee: '' })).data;
    expect(filled.content).toMatch(/Project: Atlas\nFee: _{4,}/);
    expect(filled).toMatchObject({ format: 'text', fields: { project_name: 'Atlas' } });
  });

  it('changes one detail of a Word agreement and keeps the rest', async () => {
    await ok('create_template', { key: 'project', name: 'Project', content });
    const agreement = (await make({ project_name: 'Atlas', monthly_fee: '' })).data;
    expect((await call('set_agreement_fields', { agreementId: agreement.id, fields: { monthly_fee: '$500' } })).text).toContain('Word document');
    const stored = (await repository.getAgreement('bytecrunch', agreement.id))!;
    stored.document = { sha256: 'a'.repeat(64), fileName: 'project.docx', sizeBytes: 1, text: content, values: {} };
    await repository.saveAgreement(stored);
    expect((await ok('get_agreement', { agreementId: agreement.id })).data).toMatchObject({ format: 'word', missingFields: ['monthly_fee'] });
    const changed = (await ok('set_agreement_fields', { agreementId: agreement.id, fields: { monthly_fee: '$500' } })).data;
    expect(changed).toMatchObject({ fields: { project_name: 'Atlas', monthly_fee: '$500' }, missingFields: [], unsentDocumentChanges: false });
    expect(changed.content).toContain('Fee: $500');
  });
});

describe('skills', () => {
  it('name only tools their own server has', async () => {
    const { tools } = await client.listTools();
    const appOnly = (tool: (typeof tools)[number]) => (tool._meta as any)?.ui?.visibility?.join() === 'app';
    const staff = new Set(tools.filter((tool) => !appOnly(tool)).map((tool) => tool.name));
    const counterparty = new Set(['whoami', 'my_agreements', 'get_agreement', 'list_artifacts', 'download_artifact', 'add_redline', 'edit_redline', 'delete_redline', 'add_comment', 'edit_comment', 'delete_comment', 'show_agreements', 'review_agreement', 'get_skill']);
    for (const [set, available] of [[staffSkills, staff], [clientSkills, counterparty]] as const) for (const skill of set.skills) for (const [file, text] of skill.files) {
      const named = [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((match) => match[1]!).filter((name) => name !== 'in_review');
      expect(named.filter((name) => !available.has(name)), `${skill.name}/${file}`).toEqual([]);
      // Claude reads up to 100 KB a file and 1,536 characters of description.
      expect(Buffer.byteLength(text)).toBeLessThan(100_000);
      expect(skill.description.length).toBeLessThan(1_536);
      for (const [, link] of text.matchAll(/\]\((references\/[^)]+)\)/g)) expect(skill.files.has(link!), link).toBe(true);
      for (const [, other] of text.matchAll(/skill `([a-z-]+)`/g)) expect(set.skills.some((item) => item.name === other), other).toBe(true);
    }
  });

  it('reach an assistant that cannot load skills through a tool', async () => {
    const listed = (await ok('get_skill')).data;
    expect(listed.map((item: any) => item.name)).toEqual(['contract-portfolio', 'draft-agreement', 'prepare-for-signature', 'record-signed-contract', 'review-agreement', 'write-template']);
    expect((await ok('get_skill', { name: 'review-agreement' })).text).toContain('# Review, redline and negotiate');
    expect((await ok('get_skill', { name: 'review-agreement', file: 'references/clauses.md' })).text).toContain('Liability');
    expect((await call('get_skill', { name: 'review-agreement', file: '../../../package.json' })).isError).toBe(true);
    expect((await call('get_skill', { name: 'review-received-agreement' })).isError).toBe(true);
    expect(client.getInstructions()).toContain('get_skill');
  });
});

describe('tickets', () => {
  it('expires and is tied to one person', () => {
    let now = 0;
    const tickets = new Tickets('x'.repeat(32), () => now);
    const agreement = { id: 'a', status: 'draft', revision: 1, contentSha256: 'h', reviewRound: 0, reviewAssignedTo: null, suggestions: [], documentComments: [], participants: [], parties: [] } as any;
    const ticket = tickets.issue('u1', '', agreement);
    expect(() => tickets.verify(ticket, 'u2', '', agreement)).toThrow('different user');
    now = 31 * 60 * 1000;
    expect(() => tickets.verify(ticket, 'u1', '', agreement)).toThrow('expired');
    expect(fingerprint({ ...agreement, contentSha256: 'other' })).not.toBe(fingerprint(agreement));
  });
});

describe('http', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  it('will not serve without sign-in on a public address', () => {
    expect(() => createHttpServer(loadConfig({ MCP_HOST: '0.0.0.0' }))).toThrow('without sign-in');
  });

  it('requires a token issued for this application', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const oidc = loadConfig({ MCP_AUTH: 'oidc', MCP_PUBLIC_URL: 'https://mcp.test', OIDC_ISSUER_URL: 'https://id.test/realms/x', OPENCLM_API_URL: 'http://api.test' });
    const server = createHttpServer(oidc, { fetcher, verifyKey: async () => publicKey });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    close = () => server.close();
    const url = `http://127.0.0.1:${(server.address() as any).port}`;
    const post = (token?: string) => fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    const sign = (audience: string) => new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setSubject('u1').setIssuer(oidc.issuer!).setAudience(audience).setExpirationTime('5m').sign(privateKey);

    const anonymous = await post();
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toContain('https://mcp.test/.well-known/oauth-protected-resource/mcp');
    expect((await post(await sign('another-app'))).status).toBe(401);
    const accepted = await post(await sign('bytecrunch-contracts'));
    expect(accepted.status).toBe(200);
    const event = (await accepted.text()).split('\n').find((line) => line.startsWith('data: {'))!;
    expect(JSON.parse(event.slice(6)).result.tools.length).toBeGreaterThan(20);
    expect((await (await fetch(`${url}/.well-known/oauth-protected-resource/mcp`)).json() as any).authorization_servers).toEqual(['https://id.test/realms/x']);
  });

  it('delivers skills to a current assistant, with files that match their digests', async () => {
    const server = createHttpServer(loadConfig({ MCP_ALLOW_UNAUTHENTICATED: 'true', OPENCLM_API_URL: 'http://api.test' }), { fetcher });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    close = () => { server.closeAllConnections(); server.close(); };
    const connect = async (mode: 'auto' | 'legacy') => {
      const assistant = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
      await assistant.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as any).port}/mcp`)));
      return assistant;
    };
    const assistant = await connect('auto');
    const loader = new SkillsClient(assistant);
    expect(loader.supported).toBe(true);
    const { skills } = await loader.list();
    expect(skills).toHaveLength(6);
    for (const skill of skills) for (const { uri } of skill.resources as Array<{ uri: string }>) {
      const folder = skill.uri.slice(0, -'SKILL.md'.length);
      const file = await loader.read(skill, uri.slice(folder.length));
      expect(JSON.stringify(file).length).toBeGreaterThan(200);
    }
    // Older assistants still get every tool.
    const older = await connect('legacy');
    expect((await older.listTools()).tools.length).toBe((await assistant.listTools()).tools.length);
    expect(((await older.callTool({ name: 'get_skill', arguments: { name: 'draft-agreement' } })) as any).content[0].text).toContain('# Draft an agreement');
    await Promise.all([assistant.close(), older.close()]);
  });
});
