import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Save, Trash2, UserPlus } from 'lucide-react';
import type { InstallationAuditEvent, InstallationView } from '@bytecrunch/contracts-domain';
import { api } from './api';
import { BusyMark, IconButton } from './components';
import { useInstallation } from './installation';

const fieldLabels: Record<string, string> = { productName: 'Product name', logoDataUrl: 'Logo', accentColor: 'Accent colour', email: 'Email server' };

function describe(event: InstallationAuditEvent): string {
  return event.changes.map((change) => event.type === 'owner.added' ? `Added ${change.after} as an owner`
    : event.type === 'owner.removed' ? `Removed ${change.before} as an owner`
    : event.type === 'setup.completed' ? 'Finished first-run setup'
    : `${fieldLabels[change.field] ?? change.field} changed from “${change.before ?? 'empty'}” to “${change.after ?? 'empty'}”`).join('. ');
}

export function InstallationSettings({ currentEmail, onOwnershipLost, onError }: { currentEmail: string; onOwnershipLost: () => void; onError: (message: string | undefined) => void }) {
  const { setProductName } = useInstallation();
  const [installation, setInstallation] = useState<InstallationView>();
  const [name, setName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [busy, setBusy] = useState<string>();

  const run = async (key: string, action: () => Promise<InstallationView>, done?: (value: InstallationView) => void) => {
    setBusy(key); onError(undefined);
    try { const value = await action(); setInstallation(value); done?.(value); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not update the installation.'); }
    finally { setBusy(undefined); }
  };
  useEffect(() => { void run('load', api.installation, (value) => setName(value.settings.productName)); }, []);

  const saveSettings = (event: FormEvent) => {
    event.preventDefault();
    void run('settings', () => api.updateInstallationSettings({ productName: name }), (value) => { setName(value.settings.productName); setProductName(value.settings.productName); });
  };
  const addOwner = (event: FormEvent) => { event.preventDefault(); void run('owner', () => api.addInstallationOwner(ownerEmail), () => setOwnerEmail('')); };
  const removeOwner = async (email: string) => {
    const self = email === currentEmail.toLowerCase();
    if (!window.confirm(self ? 'Remove yourself as an installation owner? You will lose access to this page.' : `Remove ${email} as an installation owner?`)) return;
    if (!self) return run(`remove-${email}`, () => api.removeInstallationOwner(email));
    setBusy(`remove-${email}`); onError(undefined);
    try { await api.removeInstallationOwner(email); onOwnershipLost(); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not remove this owner.'); setBusy(undefined); }
  };

  return (
    <div className="page">
      <div className="page-heading"><div>
        <span className="bc-eyebrow bc-text-blue">// INSTALLATION</span>
        <h1>Installation settings</h1>
        <p>These settings apply to every company on this installation. Each company keeps its own logo and colours under Settings.</p>
        <p><a href="/?setup=1">Run the setup steps again</a> to change company details, brand, email or invitations.</p>
      </div></div>
      {!installation ? busy && <div className="member-loading"><BusyMark /> Loading installation settings…</div> : <>
        <section className="member-admin-grid installation-grid">
          <form className="member-invite-card" onSubmit={saveSettings}>
            <span className="bc-eyebrow bc-text-orange">// PRODUCT</span>
            <h2>Product name</h2>
            <label>Name<input required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /><small>Shown on the sign-in page, in the browser tab, and wherever a company has not set its own name.</small></label>
            <button className="button button-accent" disabled={Boolean(busy) || !name.trim() || name.trim() === installation.settings.productName}>{busy === 'settings' ? <><BusyMark /> Saving…</> : <><Save /> Save name</>}</button>
          </form>
          <div className="member-list-card">
            <div className="section-title"><div><span className="bc-eyebrow">// OWNERS</span><h2>Who can change these settings</h2></div></div>
            {installation.owners.map((owner) => <div className="installation-row" key={owner.email}>
              <span><strong>{owner.email}</strong><small>{owner.source === 'server' ? 'Set on the server' : `Added by ${owner.addedBy} on ${new Date(owner.addedAt!).toLocaleDateString()}`}</small></span>
              {owner.source === 'app' && <IconButton label={`Remove ${owner.email}`} disabled={Boolean(busy)} onClick={() => void removeOwner(owner.email)}><Trash2 /></IconButton>}
            </div>)}
            <form className="installation-owner-form" onSubmit={addOwner}>
              <label>Add an owner<input required type="email" value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} placeholder="colleague@example.com" /><small>They must sign in with this address through the main sign-in button, not company SSO. No email is sent.</small></label>
              <button className="button button-secondary" disabled={Boolean(busy)}>{busy === 'owner' ? <><BusyMark /> Adding…</> : <><UserPlus /> Add owner <ArrowRight /></>}</button>
            </form>
          </div>
        </section>
        <section className="installation-history">
          <div className="section-title"><div><span className="bc-eyebrow">// HISTORY</span><h2>Recent changes</h2></div></div>
          {installation.history.length === 0 ? <p>No changes yet.</p> : installation.history.map((event) => <div className="installation-row" key={event.id}>
            <span><strong>{describe(event)}</strong><small>{event.actorEmail}</small></span><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time>
          </div>)}
        </section>
      </>}
    </div>
  );
}
