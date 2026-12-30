import { useState, type FormEvent } from 'react';
import { Save, Trash2 } from 'lucide-react';
import type { InstallationView, SigningSettings } from '@bytecrunch/contracts-domain';
import { api } from './api';
import { BusyMark } from './components';

const draftOf = (installation: InstallationView) => { const value = installation.signing ?? installation.serverSigning; return { ...value, retentionDays: String(value.retentionDays) }; };

export function InstallationSigning({ installation, busy, run }: { installation: InstallationView; busy: string | undefined; run: (key: string, action: () => Promise<InstallationView>, done?: (value: InstallationView) => void) => Promise<void> }) {
  const [draft, setDraft] = useState(() => draftOf(installation));
  const [notice, setNotice] = useState<string>();
  const change = (values: Partial<typeof draft>) => { setNotice(undefined); setDraft((current) => ({ ...current, ...values })); };
  const done = (message: string) => (value: InstallationView) => { setDraft(draftOf(value)); setNotice(message); };
  const days = Number(draft.retentionDays); const years = days / 365;
  const save = (event: FormEvent) => {
    event.preventDefault(); setNotice(undefined);
    const settings: SigningSettings = { ...draft, retentionDays: days };
    void run('signing', () => api.updateSigningSettings(settings), done('Signing settings saved.'));
  };
  const reset = () => { if (window.confirm('Go back to the values set on the server?')) void run('signing-reset', api.removeSigningSettings, done('Using the server settings.')); };
  return <section className="installation-email">
    <div className="section-title"><div><span className="bc-eyebrow">// SIGNING</span><h2>PDF seal and retention</h2></div></div>
    <form onSubmit={save}>
      <p>{installation.signing ? 'These details are used for new documents.' : 'New documents use the values from the server. Save here to replace them.'} Documents that are already sealed do not change.</p>
      <label>Name on the seal<input required maxLength={120} value={draft.sealName} onChange={(event) => change({ sealName: event.target.value })} /><small>Shown in a PDF reader’s signature panel. The certificate is set on the server and keeps its own name.</small></label>
      <div className="form-split">
        <label>Location<input maxLength={120} value={draft.sealLocation} onChange={(event) => change({ sealLocation: event.target.value })} placeholder="Chicago, Illinois" /></label>
        <label>Contact<input maxLength={320} value={draft.sealContact} onChange={(event) => change({ sealContact: event.target.value })} placeholder="contracts@example.com" /></label>
      </div>
      <label>Keep signed files for (days)<input required type="number" min={1} max={36500} step={1} value={draft.retentionDays} onChange={(event) => change({ retentionDays: event.target.value })} /><small>{years >= 1 ? `About ${Number(years.toFixed(1))} years. ` : ''}Recorded on each new file as the earliest date it may be deleted. Nothing is deleted automatically.</small></label>
      {notice && <p role="status">{notice}</p>}
      <footer>
        <button className="button button-accent" disabled={Boolean(busy) || !draft.sealName.trim() || (Boolean(installation.signing) && JSON.stringify(draft) === JSON.stringify(draftOf(installation)))}>{busy === 'signing' ? <><BusyMark /> Saving…</> : <><Save /> Save signing settings</>}</button>
        {installation.signing && <button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={reset}><Trash2 /> Use server settings</button>}
      </footer>
    </form>
  </section>;
}
