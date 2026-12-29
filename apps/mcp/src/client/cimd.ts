import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { z } from 'zod';

/** Client ID Metadata Documents: the client id is an https URL that describes the client. */
export const ClientMetadataSchema = z.object({
  client_id: z.string(),
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(20),
});
export type ClientMetadata = z.infer<typeof ClientMetadataSchema>;
/** The host is always one from our own list; only the path comes from the caller. */
export interface MetadataTarget { host: string; path: string }
export type MetadataFetcher = (target: MetadataTarget) => Promise<unknown>;

const MAX_BYTES = 16_000;
/** Assistants that publish a metadata document. Others register dynamically, or the operator adds them. */
const KNOWN_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com', 'vscode.dev', 'cursor.com', 'www.cursor.com'];

// The URL comes from whoever starts a sign-in, so it must never reach anything internal.
const internal = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) internal.addSubnet(net, prefix, 'ipv4');
// Only global unicast IPv6 is accepted; these are the ranges inside it that tunnel to IPv4.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const tunnels = new BlockList();
for (const [net, prefix] of [['2001::', 32], ['2002::', 16]] as const) tunnels.addSubnet(net, prefix, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !internal.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !tunnels.check(address, 'ipv6');
  return false;
}

export function metadataTarget(clientId: string, extraHosts: string[] = []): MetadataTarget | undefined {
  if (!clientId.startsWith('https://') || clientId.length > 500) return undefined;
  try {
    const url = new URL(clientId);
    if (url.username || url.password || url.hash || url.pathname === '/' || url.href !== clientId || url.port || isIP(url.hostname.replace(/^\[|\]$/g, ''))) return undefined;
    // The request is built on a host from our own list, never on the one the caller typed.
    const host = [...KNOWN_HOSTS, ...extraHosts].find((item) => item === url.hostname);
    if (!host) return undefined;
    return { host, path: `${url.pathname}${url.search}` };
  } catch {
    return undefined;
  }
}

/** Checks the address at connect time, so a name cannot change its answer between check and use. */
const publicOnly: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    if (!addresses.length || addresses.some((item) => !isPublicAddress(item.address))) return callback(new Error('That address is not public.'), '', 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export const fetchMetadata: MetadataFetcher = ({ host, path }) => new Promise((resolve, reject) => {
  const call = request({ hostname: host, port: 443, path, lookup: publicOnly, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5_000) }, (response) => {
    // Redirects are not followed: the document must live at the client id itself.
    if (response.statusCode !== 200) { response.resume(); return reject(new Error('The client metadata could not be fetched.')); }
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) call.destroy(new Error('The client metadata is too large.'));
      else chunks.push(chunk);
    });
    response.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); } });
    response.on('error', reject);
  });
  call.on('error', reject);
  call.end();
});
