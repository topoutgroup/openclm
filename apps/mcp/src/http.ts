import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, type McpServer } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { OpenClmClient, type Fetch } from './api.js';
import type { MetadataFetcher } from './client/cimd.js';
import { createClientOAuth } from './client/oauth.js';
import { Recipient } from './client/recipient.js';
import { createClientServer } from './client/server.js';
import type { Config } from './config.js';
import { createMcpServer } from './server.js';
import { Tickets } from './tickets.js';

const MAX_BODY = 1_000_000;

export interface HttpOptions { fetcher?: Fetch; verifyKey?: JWTVerifyGetKey | undefined; fetchMetadata?: MetadataFetcher }

const isLoopback = (host: string) => ['127.0.0.1', '::1', 'localhost'].includes(host);

export function createHttpServer(config: Config, options: HttpOptions = {}): Server {
  if (config.staffEnabled && config.auth === 'none' && !isLoopback(config.host) && !config.allowUnauthenticated) {
    throw new Error('Refusing to serve contracts without sign-in on a public address. Set MCP_AUTH=oidc, or MCP_ALLOW_UNAUTHENTICATED=true for a throwaway test with demo data.');
  }
  const tickets = new Tickets(config.confirmSecret);
  const clientAuth = config.clientEnabled ? createClientOAuth(config, options) : undefined;
  const resource = `${config.publicUrl}/mcp`;
  const metadataUrl = `${config.publicUrl}/.well-known/oauth-protected-resource/mcp`;
  let jwks: Promise<JWTVerifyGetKey> | undefined;

  function keys(): Promise<JWTVerifyGetKey> {
    if (options.verifyKey) return Promise.resolve(options.verifyKey);
    jwks ??= (async () => {
      let uri = config.jwksUri;
      if (!uri) {
        const discovery = await fetch(`${config.issuer!.replace(/\/$/, '')}/.well-known/openid-configuration`);
        if (!discovery.ok) throw new Error(`OIDC discovery failed with ${discovery.status}`);
        uri = (await discovery.json() as { jwks_uri: string }).jwks_uri;
      }
      return createRemoteJWKSet(new URL(uri));
    })().catch((error: unknown) => { jwks = undefined; throw error; });
    return jwks;
  }

  async function authenticate(request: IncomingMessage): Promise<{ token: string | undefined; subject: string } | undefined> {
    if (config.auth === 'none') return { token: config.apiToken, subject: 'local' };
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) return undefined;
    const token = header.slice(7);
    try {
      const { payload } = await jwtVerify(token, await keys(), { issuer: config.issuer!, audience: config.audience });
      return payload.sub ? { token, subject: payload.sub } : undefined;
    } catch {
      return undefined;
    }
  }

  function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    response.end(JSON.stringify(body));
  }

  async function readBody(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) throw new RangeError('Request body too large.');
      chunks.push(chunk as Buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  /** Answers one request, in the protocol version the assistant speaks. Skills need 2026-07-28; older assistants still get the rest. */
  async function serve(createServer: () => McpServer, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST') return send(response, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
    let body: unknown;
    try { body = await readBody(request); } catch (error) { return send(response, error instanceof RangeError ? 413 : 400, { error: 'invalid_request' }); }
    const handler = createMcpHandler(createServer, { onerror: (error) => console.error(error) });
    response.on('close', () => { void handler.close(); });
    await toNodeHandler(handler)(request as Parameters<ReturnType<typeof toNodeHandler>>[0], response, body);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path === '/health') return send(response, 200, { status: 'ok' });
    if (clientAuth) {
      if (await clientAuth.handle(request, response, url)) return;
      if (path === '/client/mcp') {
        const identity = await clientAuth.identify(request.headers.authorization);
        if (!identity) return send(response, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${clientAuth.metadataUrl}"` });
        const recipient = new Recipient(config, identity.session, options.fetcher ?? fetch);
        return serve(() => createClientServer({ recipient, accountId: identity.accountId, email: identity.email, name: identity.name, config, tickets }), request, response);
      }
    }
    if (!config.staffEnabled) return send(response, 404, { error: 'not_found' });
    if (config.auth === 'oidc' && path.startsWith('/.well-known/oauth-protected-resource')) {
      return send(response, 200, { resource, authorization_servers: [config.issuer], scopes_supported: ['openid', 'profile', 'email'], bearer_methods_supported: ['header'] }, { 'access-control-allow-origin': '*' });
    }
    if (path !== '/mcp') return send(response, 404, { error: 'not_found' });

    // A browser page on another site must not reach a local server (DNS rebinding).
    if (config.auth === 'none') {
      const allowed = [new URL(config.publicUrl).host, `127.0.0.1:${config.port}`, `localhost:${config.port}`, `[::1]:${config.port}`];
      const origin = request.headers.origin;
      if ((!config.allowUnauthenticated && !allowed.includes(request.headers.host ?? '')) || (origin && !allowed.includes(new URL(origin).host))) {
        return send(response, 403, { error: 'forbidden' });
      }
    }

    const identity = await authenticate(request);
    if (!identity) {
      return send(response, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${metadataUrl}"` });
    }
    // Stateless: each request gets its own server bound to the caller's token.
    const client = new OpenClmClient(config.apiUrl, identity.token, undefined, options.fetcher);
    await serve(() => createMcpServer({ client, subject: identity.subject, config, tickets }), request, response);
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error(error);
      if (!response.headersSent) send(response, 500, { error: 'internal_error' });
    });
  });
}
