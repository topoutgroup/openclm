import { ApiError, OpenClmClient, segment, type Fetch } from '../api.js';
import type { Config } from '../config.js';
import type { Agreement, Participant, Party } from '../types.js';

export interface InboxItem {
  accessId: string; entityName: string; agreementId: string; title: string; agreementStatus: string;
  participantName: string; participantRole: string; participantStatus: string; action: string; updatedAt: string;
}
export interface ExternalView {
  agreement: Agreement;
  participant: Participant & { capacity: string | null; authorityConfirmed: boolean; onboardingCompletedAt: string | null; permissions: string[] };
  party: (Party & { entity: Party['entity'] & { registrationNumber?: string | null; jurisdiction?: string | null } }) | null;
  requiredEntityFields: string[];
}

const RECIPIENT = 'bc_recipient_session';
const EXTERNAL = 'bc_external_session';

function cookieFrom(response: Response, name: string): string {
  const header = response.headers.getSetCookie().find((item) => item.startsWith(`${name}=`));
  const value = header?.slice(name.length + 1).split(';')[0];
  if (!value) throw new ApiError(502, 'OpenCLM did not return a session.');
  return value;
}

/** A client that sends one OpenCLM session cookie, the way the web app's browser does. */
function withCookie(config: Config, cookie: string | undefined, fetcher: Fetch, address?: string): OpenClmClient {
  return new OpenClmClient(config.apiUrl, undefined, undefined, (url, init) => {
    const headers = new Headers(init?.headers);
    if (cookie) headers.set('cookie', cookie);
    if (address) headers.set('x-real-ip', address);
    return fetcher(url, { ...init, headers });
  });
}

/** Email-code sign-in, exactly as the OpenCLM inbox does it. */
export function signIn(config: Config, fetcher: Fetch, address?: string) {
  const api = withCookie(config, undefined, fetcher, address);
  return {
    /** A first-time recipient has no access until their invitation link has been opened once. */
    async acceptInvitation(token: string): Promise<void> { await api.post('/public/invitations/exchange', { token }); },
    async requestCode(email: string): Promise<string> { return (await api.post<{ requestId: string }>('/public/recipient-auth/request', { email })).requestId; },
    async verifyCode(requestId: string, code: string): Promise<{ session: string; accountId: string; email: string; name: string }> {
      const response = await api.raw('POST', '/public/recipient-auth/verify', { requestId, code });
      const { account } = await response.json() as { account: { id: string; email: string; displayName: string } };
      return { session: cookieFrom(response, RECIPIENT), accountId: account.id, email: account.email, name: account.displayName };
    },
  };
}

export class Recipient {
  constructor(private readonly config: Config, private readonly session: string, private readonly fetcher: Fetch) {}

  inbox(): Promise<InboxItem[]> { return withCookie(this.config, `${RECIPIENT}=${this.session}`, this.fetcher).get('/public/recipient/inbox'); }

  /** Opens one agreement and returns a client scoped to it, as clicking it in the inbox does. */
  async open(agreementId: string): Promise<OpenClmClient> {
    segment(agreementId);
    const item = (await this.inbox()).find((entry) => entry.agreementId === agreementId);
    if (!item) throw new ApiError(404, 'You have no agreement with that id.');
    const response = await withCookie(this.config, `${RECIPIENT}=${this.session}`, this.fetcher).raw('POST', '/public/recipient/open', { accessId: item.accessId });
    return withCookie(this.config, `${EXTERNAL}=${cookieFrom(response, EXTERNAL)}`, this.fetcher);
  }
}
