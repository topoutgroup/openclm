import { createHash, hkdfSync, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { decodeJwt, EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
import { z } from 'zod';
import { ApiError, type Fetch } from '../api.js';
import type { Config } from '../config.js';
import { ClientMetadataSchema, fetchMetadata, metadataTarget, type MetadataFetcher } from './cimd.js';
import { signIn } from './recipient.js';
import { redirectAllowed, redirectMatches } from './redirects.js';

/**
 * A small OAuth 2.1 server for counterparties. They have no account at the sender's identity
 * provider; OpenCLM knows them by email. So "signing in" here is the emailed code, and the access
 * token is the resulting OpenCLM recipient session, encrypted so that only this server can read it.
 */
export interface ClientIdentity { session: string; accountId: string; email: string; name: string }

export interface OAuthOptions { fetcher?: Fetch | undefined; fetchMetadata?: MetadataFetcher | undefined }

const PendingSchema = z.object({
  clientId: z.string(), clientName: z.string(), redirectUri: z.string(), state: z.string().nullable(), challenge: z.string(),
  requestId: z.string().nullable(),
});
type Pending = z.infer<typeof PendingSchema>;

const MAX_FORM = 20_000;

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  response.end(JSON.stringify(body));
}

function page(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    // No form-action rule: browsers apply it to the redirect back to the assistant, too.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'x-frame-options': 'DENY',
  });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in to your agreements</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:10vh auto;padding:0 1rem}input{font:inherit;width:100%;box-sizing:border-box;padding:.5rem;margin:.25rem 0 1rem}button{font:inherit;padding:.5rem 1rem}.muted{color:#666;font-size:.9rem}.error{color:#b00020}</style>
${body}</html>`);
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_FORM) throw new RangeError('Request body too large.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createClientOAuth(config: Config, options: OAuthOptions = {}) {
  const issuer = `${config.publicUrl}/client`;
  const resource = `${issuer}/mcp`;
  const key = new Uint8Array(hkdfSync('sha256', config.confirmSecret, '', 'openclm-mcp client sign-in', 32));
  const fetcher = options.fetcher ?? fetch;
  const usedCodes = new Map<string, number>();

  /** Each kind of sealed value has its own audience, so one can never be passed off as another. */
  const seal = (kind: string, value: JWTPayload, expires: number | string) =>
    new EncryptJWT(value).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setIssuer(issuer).setAudience(kind).setIssuedAt().setExpirationTime(expires).encrypt(key);
  const unseal = async (kind: string, value: string) => (await jwtDecrypt(value, key, { issuer, audience: kind })).payload;

  async function clientInfo(clientId: string): Promise<{ name: string; redirectUris: string[] }> {
    const target = metadataTarget(clientId, config.clientMetadataHosts);
    if (target) {
      const document = ClientMetadataSchema.parse(await (options.fetchMetadata ?? fetchMetadata)(target));
      if (document.client_id !== clientId) throw new Error('The client metadata names a different client.');
      return { name: document.client_name ?? target.host, redirectUris: document.redirect_uris };
    }
    const registered = await unseal('client', clientId);
    return { name: String(registered.name), redirectUris: registered.redirect_uris as string[] };
  }

  async function register(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const parsed = z.object({ redirect_uris: z.array(z.string().max(500)).min(1).max(10), client_name: z.string().max(200).optional() })
      .safeParse(JSON.parse(await readText(request) || 'null'));
    if (!parsed.success) return json(response, 400, { error: 'invalid_client_metadata' });
    const { redirect_uris, client_name = 'An assistant' } = parsed.data;
    if (!redirect_uris.every((item) => redirectAllowed(item, config.clientRedirectUris))) {
      return json(response, 400, { error: 'invalid_redirect_uri', error_description: 'That callback is not on this server\'s list. Its operator can add it with MCP_CLIENT_REDIRECT_URIS.' });
    }
    // Stateless registration: the client id carries its own record.
    const clientId = await seal('client', { redirect_uris, name: client_name }, '365d');
    json(response, 201, { client_id: clientId, client_name, redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] });
  }

  async function form(response: ServerResponse, pending: Pending, error?: string): Promise<void> {
    const host = new URL(pending.redirectUri);
    const destination = host.protocol === 'http:' ? `an app on this computer (${host.host})` : host.host || host.protocol;
    const fields = pending.requestId
      ? `<p>If that address has agreements, a 6-digit code is on its way.</p>
<label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus></label><button>Sign in</button>`
      : `<label>Email address your agreement was sent to<input name="email" type="email" autocomplete="email" required autofocus></label>
<label>First time? Paste the link from your invitation email<input name="invitation" type="text" autocomplete="off"></label><button>Email me a code</button>`;
    page(response, error ? 400 : 200, `<h1>Your agreements</h1>
<p class="muted">${escape(pending.clientName)} is asking to read and draft changes on your agreements. You will return to <strong>${escape(destination)}</strong>. Continue only if you started this.</p>
${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}
<form method="post" action="${escape(new URL(`${issuer}/oauth/authorize`).pathname)}"><input type="hidden" name="pending" value="${await seal('pending', pending, '15m')}">${fields}</form>`);
  }

  async function authorize(request: IncomingMessage, response: ServerResponse, query: URLSearchParams): Promise<void> {
    const clientId = query.get('client_id') ?? '';
    const redirectUri = query.get('redirect_uri') ?? '';
    let client;
    try { client = await clientInfo(clientId); } catch { return page(response, 400, '<p>This assistant could not be identified. Start the connection again.</p>'); }
    // Nothing is sent to a callback until it has passed both checks.
    if (!redirectAllowed(redirectUri, config.clientRedirectUris) || !redirectMatches(client.redirectUris, redirectUri)) {
      return page(response, 400, '<p>This assistant asked to return somewhere this server does not allow.</p>');
    }
    const challenge = query.get('code_challenge') ?? '';
    const wanted = query.get('resource');
    if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || (wanted && wanted !== resource)) {
      return page(response, 400, '<p>This sign-in request is not supported.</p>');
    }
    await form(response, { clientId, clientName: client.name.slice(0, 100), redirectUri, state: query.get('state'), challenge, requestId: null });
  }

  async function submit(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = new URLSearchParams(await readText(request));
    let pending: Pending;
    try { pending = PendingSchema.parse(await unseal('pending', body.get('pending') ?? '')); } catch {
      return page(response, 400, '<p>This page has expired. Start the connection again.</p>');
    }
    const forwarded = String(request.headers['x-real-ip'] ?? request.headers['x-forwarded-for'] ?? '').split(',')[0]!.trim();
    const api = signIn(config, fetcher, config.trustProxy ? forwarded || undefined : undefined);
    try {
      if (!pending.requestId) {
        const email = z.string().email().safeParse(body.get('email')?.trim());
        if (!email.success) return await form(response, pending, 'Enter a valid email address.');
        const link = body.get('invitation')?.trim();
        if (link) {
          const token = URL.canParse(link) ? new URL(link).searchParams.get('token') : link;
          if (!token) return await form(response, pending, 'That is not an invitation link.');
          await api.acceptInvitation(token);
        }
        return await form(response, { ...pending, requestId: await api.requestCode(email.data) });
      }
      const identity = await api.verifyCode(pending.requestId, body.get('code')?.trim() ?? '');
      const expires = decodeJwt(identity.session).exp!;
      const code = await seal('code', { ...identity, clientId: pending.clientId, redirectUri: pending.redirectUri, challenge: pending.challenge, sessionExpires: expires, id: randomUUID() }, '60s');
      const target = new URL(pending.redirectUri);
      target.searchParams.set('code', code);
      if (pending.state !== null) target.searchParams.set('state', pending.state);
      target.searchParams.set('iss', issuer);
      response.writeHead(302, { location: target.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      response.end();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      await form(response, pending, error.message);
    }
  }

  async function token(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = new URLSearchParams(await readText(request));
    if (body.get('grant_type') !== 'authorization_code') return json(response, 400, { error: 'unsupported_grant_type' });
    const invalid = () => json(response, 400, { error: 'invalid_grant' });
    let code;
    try { code = await unseal('code', body.get('code') ?? ''); } catch { return invalid(); }
    const verifier = body.get('code_verifier') ?? '';
    const wanted = body.get('resource');
    if (code.clientId !== body.get('client_id') || code.redirectUri !== body.get('redirect_uri') || (wanted && wanted !== resource)
      || createHash('sha256').update(verifier).digest('base64url') !== code.challenge) return invalid();
    const now = Math.floor(Date.now() / 1000);
    for (const [id, expiry] of usedCodes) if (expiry < now) usedCodes.delete(id);
    if (usedCodes.has(String(code.id))) return invalid();
    usedCodes.set(String(code.id), code.exp!);
    // No refresh token: the OpenCLM session it wraps cannot be renewed without a new emailed code.
    const expires = Number(code.sessionExpires);
    const access = await seal('access', { session: code.session, accountId: code.accountId, email: code.email, name: code.name }, expires);
    json(response, 200, { access_token: access, token_type: 'Bearer', expires_in: Math.max(0, expires - now) });
  }

  return {
    resource,
    metadataUrl: `${config.publicUrl}/.well-known/oauth-protected-resource/client/mcp`,

    async identify(header: string | undefined): Promise<ClientIdentity | undefined> {
      if (!header?.startsWith('Bearer ')) return undefined;
      try {
        const value = await unseal('access', header.slice(7));
        return { session: String(value.session), accountId: String(value.accountId), email: String(value.email), name: String(value.name) };
      } catch {
        return undefined;
      }
    },

    /** Handles the discovery and sign-in routes; false when the path is not one of them. */
    async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
      const path = url.pathname;
      const method = request.method;
      if (path === '/.well-known/oauth-protected-resource/client/mcp') {
        json(response, 200, { resource, authorization_servers: [issuer], bearer_methods_supported: ['header'] });
      } else if (['/.well-known/oauth-authorization-server/client', '/.well-known/openid-configuration/client', '/client/.well-known/openid-configuration'].includes(path)) {
        json(response, 200, {
          issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, registration_endpoint: `${issuer}/oauth/register`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
        });
      } else if (path === '/client/oauth/register' && method === 'POST') await register(request, response);
      else if (path === '/client/oauth/authorize' && method === 'GET') await authorize(request, response, url.searchParams);
      else if (path === '/client/oauth/authorize' && method === 'POST') await submit(request, response);
      else if (path === '/client/oauth/token' && method === 'POST') await token(request, response);
      else return false;
      return true;
    },
  };
}
