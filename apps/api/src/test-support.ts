import { vi } from 'vitest';
import type { createApp } from './app.js';

/** Sends an invitation and reads the link from the email, which goes to the log when SMTP is not configured. */
export async function inviteByEmail(app: ReturnType<typeof createApp>, agreementId: string, participantId: string) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const response = await app.request(`/v1/agreements/${agreementId}/participants/${participantId}/invite`, { method: 'POST' });
    const sent = log.mock.calls.map(([line]) => /^Invitation for (\S+): (\S+)$/.exec(String(line))).find(Boolean);
    if (!sent) throw new Error(`No invitation email was sent (${response.status}).`);
    return { response, email: sent[1]!, token: new URL(sent[2]!).searchParams.get('token')! };
  } finally { log.mockRestore(); }
}
