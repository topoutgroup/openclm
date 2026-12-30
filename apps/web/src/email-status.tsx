import { useCallback, useEffect, useState } from 'react';
import type { EmailStatus } from '@bytecrunch/contracts-domain';
import { api } from './api';

const notes: Partial<Record<EmailStatus, string>> = {
  retrying: 'The email has not gone out yet. It is being tried again.',
  refused: 'The email address was refused. Check that it is right.',
  failed: 'The email could not be sent. Send the invitation again.',
};
/** Says so when an invitation email did not go out. Nothing is shown when all is well. */
export const emailNote = (status?: EmailStatus) => status && notes[status] ? <small className={status === 'retrying' ? 'email-note' : 'email-note failed'} role="status">{notes[status]}</small> : null;

/** What happened to the latest invitation email of each participant. */
export function useEmailStatuses(agreementId: string, enabled: boolean) {
  const [statuses, setStatuses] = useState<Record<string, EmailStatus | undefined>>({});
  const set = useCallback((participantId: string, status?: EmailStatus) => setStatuses((current) => ({ ...current, [participantId]: status })), []);
  const waiting = Object.values(statuses).some((status) => status === 'retrying' || status === 'sending');
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    // This is only extra information, so the agreement stays usable when it cannot be read.
    const load = () => void api.invitations(agreementId).then((invitations) => {
      const pending = invitations.filter((item) => item.status === 'pending');
      if (active) setStatuses(Object.fromEntries(pending.map((item) => [item.participantId, item.emailStatus])));
    }).catch(() => undefined);
    load();
    const timer = waiting ? setInterval(load, 10_000) : undefined;
    return () => { active = false; clearInterval(timer); };
  }, [agreementId, enabled, waiting]);
  return [statuses, set] as const;
}
