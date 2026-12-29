/**
 * Where the client sign-in may send an authorization code. A counterparty types an emailed code on
 * that page, so an open list would let anyone send them a link that hands their session to a
 * stranger's callback. The defaults are the published callbacks of common assistants.
 */
const KNOWN = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
  'https://www.cursor.com/agents/mcp/oauth/callback',
  'cursor://anysphere.cursor-mcp/oauth/callback',
  'https://callback.mistral.ai/v1/integrations_auth/oauth2_callback',
]);
/** ChatGPT gives each connector its own callback under this path. */
const CHATGPT = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/;
/** Gemini gives each connector a path under Google's redirect host. */
const GEMINI = /^https:\/\/oauth-redirect\.googleusercontent\.com\/(r|a)\/[A-Za-z0-9_.-]+$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLoopbackRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && LOOPBACK.has(url.hostname) && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

export function redirectAllowed(value: string, extra: string[]): boolean {
  return KNOWN.has(value) || CHATGPT.test(value) || GEMINI.test(value) || extra.includes(value) || isLoopbackRedirect(value);
}

/** Exact match, except that native apps pick a new loopback port each time (RFC 8252). */
export function redirectMatches(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  if (!isLoopbackRedirect(requested)) return false;
  const withoutPort = (value: string) => { const url = new URL(value); url.port = ''; return url.href; };
  return registered.some((item) => isLoopbackRedirect(item) && withoutPort(item) === withoutPort(requested));
}
