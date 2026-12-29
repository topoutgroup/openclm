import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const EnvironmentSchema = z.object({
  OPENCLM_API_URL: z.string().url().default('http://localhost:3001'),
  OPENCLM_WEB_URL: z.string().url().default('http://localhost:3000'),
  OPENCLM_API_TOKEN: z.string().optional(),
  MCP_HOST: z.string().default('127.0.0.1'),
  MCP_PORT: z.coerce.number().int().positive().default(3005),
  MCP_AUTH: z.enum(['none', 'oidc']).default('none'),
  MCP_PUBLIC_URL: z.string().url().optional(),
  OIDC_ISSUER_URL: z.string().url().optional(),
  OIDC_JWKS_URI: z.string().url().optional(),
  OIDC_AUDIENCE: z.string().default('bytecrunch-contracts'),
  MCP_CONFIRM_SECRET: z.string().min(32).optional(),
  MCP_ALLOW_UNAUTHENTICATED: z.enum(['true', 'false']).default('false'),
  MCP_STAFF_ENABLED: z.enum(['true', 'false']).default('true'),
  MCP_CLIENT_ENABLED: z.enum(['true', 'false']).default('false'),
  MCP_CLIENT_REDIRECT_URIS: z.string().default(''),
  MCP_CLIENT_METADATA_HOSTS: z.string().default(''),
  MCP_VIEW_ACTIONS: z.enum(['true', 'false']).default('true'),
  MCP_TRUST_PROXY: z.enum(['true', 'false']).default('false'),
});

export interface Config {
  apiUrl: string;
  webUrl: string;
  apiToken: string | undefined;
  host: string;
  port: number;
  auth: 'none' | 'oidc';
  publicUrl: string;
  issuer: string | undefined;
  jwksUri: string | undefined;
  audience: string;
  confirmSecret: string;
  allowUnauthenticated: boolean;
  staffEnabled: boolean;
  clientEnabled: boolean;
  clientRedirectUris: string[];
  clientMetadataHosts: string[];
  viewActions: boolean;
  trustProxy: boolean;
}

const trimSlash = (value: string) => value.replace(/\/+$/, '');

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): Config {
  // Blank values (as written by many deployment tools) mean "not set".
  const env = EnvironmentSchema.parse(Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== '')));
  if (env.MCP_AUTH === 'oidc' && !env.OIDC_ISSUER_URL) throw new Error('MCP_AUTH=oidc requires OIDC_ISSUER_URL.');
  if (env.MCP_AUTH === 'oidc' && !env.MCP_PUBLIC_URL) throw new Error('MCP_AUTH=oidc requires MCP_PUBLIC_URL.');
  if (env.MCP_CLIENT_ENABLED === 'true' && !['127.0.0.1', '::1', 'localhost'].includes(env.MCP_HOST) && !env.MCP_PUBLIC_URL) throw new Error('The client endpoint needs MCP_PUBLIC_URL.');
  return {
    apiUrl: trimSlash(env.OPENCLM_API_URL),
    webUrl: trimSlash(env.OPENCLM_WEB_URL),
    apiToken: env.OPENCLM_API_TOKEN,
    host: env.MCP_HOST,
    port: env.MCP_PORT,
    auth: env.MCP_AUTH,
    publicUrl: trimSlash(env.MCP_PUBLIC_URL ?? `http://localhost:${env.MCP_PORT}`),
    issuer: env.OIDC_ISSUER_URL,
    jwksUri: env.OIDC_JWKS_URI,
    audience: env.OIDC_AUDIENCE,
    confirmSecret: env.MCP_CONFIRM_SECRET ?? randomBytes(32).toString('base64url'),
    allowUnauthenticated: env.MCP_ALLOW_UNAUTHENTICATED === 'true',
    staffEnabled: env.MCP_STAFF_ENABLED === 'true',
    clientEnabled: env.MCP_CLIENT_ENABLED === 'true',
    clientRedirectUris: env.MCP_CLIENT_REDIRECT_URIS.split(',').map((item) => item.trim()).filter(Boolean),
    clientMetadataHosts: env.MCP_CLIENT_METADATA_HOSTS.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean),
    viewActions: env.MCP_VIEW_ACTIONS === 'true',
    trustProxy: env.MCP_TRUST_PROXY === 'true',
  };
}
