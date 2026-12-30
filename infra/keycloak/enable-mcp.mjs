/**
 * Lets MCP clients (AI assistants) sign staff in: Client ID Metadata Documents and Dynamic Client
 * Registration. Also makes the realm report how a person signed in, for companies that require two
 * factors to sign, and puts the installation's brand on the sign-in page. Safe to run again, and on a
 * realm that already exists (realm import would skip it).
 *
 *   KEYCLOAK_URL=http://localhost:8080 KEYCLOAK_ADMIN_PASSWORD=admin node infra/keycloak/enable-mcp.mjs
 *
 * CIMD needs Keycloak started with --features=cimd.
 */
const env = process.env;
const base = (env.KEYCLOAK_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const realm = env.KEYCLOAK_REALM ?? 'bytecrunch';
const tenant = env.TENANT_ID ?? 'bytecrunch';
const audience = env.OIDC_AUDIENCE ?? 'bytecrunch-contracts';
const list = (value) => value.split(',').map((item) => item.trim()).filter(Boolean);
/** Hosts whose assistants may register or present a metadata document. */
const hosts = list(env.MCP_CLIENT_HOSTS ?? 'claude.ai,claude.com,chatgpt.com,vscode.dev,cursor.com,www.cursor.com,callback.mistral.ai,oauth-redirect.googleusercontent.com');
/** Desktop assistants return to the person's own machine. */
const loopback = ['localhost', '127.0.0.1'];
const allowHttp = env.MCP_CIMD_ALLOW_HTTP === 'true'; // local testing only

if (!env.KEYCLOAK_ADMIN_PASSWORD) throw new Error('Set KEYCLOAK_ADMIN_PASSWORD.');

async function token() {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: env.KEYCLOAK_ADMIN ?? 'admin', password: env.KEYCLOAK_ADMIN_PASSWORD }),
      });
      if (response.ok && (await fetch(`${base}/realms/${realm}`)).ok) return (await response.json()).access_token;
      if (response.status === 401) throw Object.assign(new Error('Keycloak refused the admin sign-in.'), { final: true });
      throw new Error(`Keycloak answered ${response.status}.`);
    } catch (error) {
      if (error.final || attempt >= 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

const bearer = await token();
async function admin(method, path, body) {
  const response = await fetch(`${base}/admin/realms/${realm}${path}`, {
    method,
    headers: { authorization: `Bearer ${bearer}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  const text = await response.text();
  return text ? JSON.parse(text) : undefined;
}

// 1. A default scope, so that a self-registered client gets the API's audience and tenant claim.
const SCOPE = 'openclm-api';
const claims = { 'id.token.claim': 'false', 'access.token.claim': 'true' };
const findScope = async () => (await admin('GET', '/client-scopes')).find((item) => item.name === SCOPE);
if (!(await findScope())) {
  await admin('POST', '/client-scopes', {
    name: SCOPE, protocol: 'openid-connect',
    attributes: { 'include.in.token.scope': 'false', 'display.on.consent.screen': 'true', 'consent.screen.text': 'Act for you in Contracts' },
    protocolMappers: [
      { name: 'contracts audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', config: { 'included.client.audience': audience, ...claims } },
      { name: 'tenant', protocol: 'openid-connect', protocolMapper: 'oidc-hardcoded-claim-mapper', config: { 'claim.name': 'tenant_id', 'claim.value': tenant, 'jsonType.label': 'String', ...claims } },
    ],
  });
}
const scopeId = (await findScope()).id;
if (!(await admin('GET', '/default-default-client-scopes')).some((item) => item.id === scopeId)) {
  await admin('PUT', `/default-default-client-scopes/${scopeId}`);
}

// 2. Dynamic Client Registration. Hosted assistants register from addresses that cannot be listed,
//    so the check is on where the client sends people back to, not on who is calling.
const policies = await admin('GET', '/components?type=org.keycloak.services.clientregistration.policy.ClientRegistrationPolicy');
const trusted = policies.find((item) => item.providerId === 'trusted-hosts' && item.subType === 'anonymous');
if (trusted) {
  await admin('PUT', `/components/${trusted.id}`, { ...trusted, config: {
    'host-sending-registration-request-must-match': ['false'],
    'client-uris-must-match': ['true'],
    'trusted-hosts': [...new Set([...(trusted.config['trusted-hosts'] ?? []), ...hosts, ...loopback])],
  } });
}

// 3. Client ID Metadata Documents. Other profiles and policies in the realm are kept.
//    Clients without a secret must also use PKCE, so that a stolen sign-in code is useless.
const NAME = 'openclm-mcp-cimd';
const PKCE = 'openclm-public-client-pkce';
const others = (items) => (items ?? []).filter((item) => item.name !== NAME && item.name !== PKCE);
const profiles = await admin('GET', '/client-policies/profiles');
await admin('PUT', '/client-policies/profiles', { profiles: [...others(profiles.profiles), {
  name: NAME, description: 'MCP clients identified by a metadata document',
  executors: [{ executor: 'client-id-metadata-document', configuration: {
    'cimd-allow-http-scheme': allowHttp, 'cimd-allow-permitted-domains': [...hosts, ...loopback], 'cimd-restrict-same-domain': false,
    // Claude lists a grant that only clients with a secret may use. Drop that grant instead of refusing the client.
    'accept-public-client-with-confidential-client-only-grant': true,
  } }],
}, {
  name: PKCE, description: 'PKCE with S256 is required',
  executors: [{ executor: 'pkce-enforcer', configuration: { 'auto-configure': true } }],
}] });
const current = await admin('GET', '/client-policies/policies');
await admin('PUT', '/client-policies/policies', { policies: [...others(current.policies), {
  name: NAME, description: 'Client ids that are URLs on trusted hosts', enabled: true,
  conditions: [{ condition: 'client-id-uri', configuration: {
    'client-id-uri-scheme': allowHttp ? ['https', 'http'] : ['https'], 'client-id-uri-allow-permitted-domains': allowHttp ? [...hosts, ...loopback] : hosts,
  } }],
  profiles: [NAME],
}, {
  name: PKCE, description: 'Clients without a secret', enabled: true,
  conditions: [{ condition: 'client-access-type', configuration: { type: ['public'] } }],
  profiles: [PKCE],
}] });

// 4. How each person signed in, as the standard `amr` claim. The app reads it when a company requires
//    two factors to sign. Anything an administrator has already configured on a step is left alone,
//    and a failure here only means that members confirm with a passkey instead.
const METHODS = { 'auth-username-password-form': 'pwd', 'auth-password-form': 'pwd', 'auth-otp-form': 'otp', 'auth-recovery-authn-code-form': 'otp', 'webauthn-authenticator': 'hwk', 'webauthn-authenticator-passwordless': 'hwk' };
try {
  const { browserFlow } = await admin('GET', '');
  for (const step of await admin('GET', `/authentication/flows/${encodeURIComponent(browserFlow)}/executions`)) {
    const method = METHODS[step.providerId];
    if (!method || step.authenticationConfig) continue;
    await admin('POST', `/authentication/executions/${step.id}/config`, { alias: `openclm-amr-${step.providerId}`, config: { 'default.reference.value': method, 'default.reference.maxAge': '28800' } });
  }
  const [client] = await admin('GET', `/clients?clientId=${encodeURIComponent(audience)}`);
  if (client && !(client.protocolMappers ?? []).some((item) => item.protocolMapper === 'oidc-amr-mapper')) {
    await admin('POST', `/clients/${client.id}/protocol-mappers/models`, { name: 'sign-in methods', protocol: 'openid-connect', protocolMapper: 'oidc-amr-mapper', config: { 'id.token.claim': 'true', 'access.token.claim': 'false' } });
  }
} catch (error) {
  console.warn(`Could not make the realm report two-factor sign-in: ${error.message}`);
}

// 5. The sign-in page with the installation's brand. A theme that an administrator chose is left alone,
//    and so is a Keycloak that does not have this one installed.
try {
  const { loginTheme } = await admin('GET', '');
  const response = await fetch(`${base}/admin/serverinfo`, { headers: { authorization: `Bearer ${bearer}` } });
  const installed = response.ok && (await response.json()).themes?.login?.some((theme) => theme.name === 'openclm');
  if (!loginTheme && installed) await admin('PUT', '', { loginTheme: 'openclm' });
  else if (!loginTheme) console.warn('The "openclm" sign-in theme is not installed in Keycloak, so the stock page stays.');
} catch (error) {
  console.warn(`Could not switch on the branded sign-in page: ${error.message}`);
}

// 6. Keycloak gives every new account the realm's default role, except accounts from a realm file.
//    Without it an assistant's request to stay connected (offline access) is refused after sign-in.
const { id, name } = (await admin('GET', '')).defaultRole;
const PAGE = 100;
for (let first = 0; ; first += PAGE) {
  const users = await admin('GET', `/users?briefRepresentation=true&first=${first}&max=${PAGE}`);
  for (const user of users) {
    const roles = await admin('GET', `/users/${user.id}/role-mappings/realm`);
    if (!roles.some((role) => role.id === id)) await admin('POST', `/users/${user.id}/role-mappings/realm`, [{ id, name }]);
  }
  if (users.length < PAGE) break;
}

console.log(`Realm "${realm}" accepts MCP clients (CIMD and DCR) from: ${hosts.join(', ')}, and local apps.`);
