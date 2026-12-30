import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Save, Send, Trash2, UserPlus } from 'lucide-react';
import type { InstallationAuditEvent, InstallationSettings as Settings, InstallationView } from '@bytecrunch/contracts-domain';
import { readBrandImage } from './brand-image';
import { api } from './api';
import { BusyMark, IconButton } from './components';
import { EmailFields, emailDraft, emailUpdate, emptyEmail } from './EmailFields';
import { InstallationSigning } from './InstallationSigning';
import { useInstallation } from './installation';

const fieldLabels: Record<string, string> = { productName: 'Product name', logoDataUrl: 'Horizontal logo', iconDataUrl: 'Square symbol', accentColor: 'Primary colour', secondaryColor: 'Secondary colour', supportEmail: 'Support email', footerText: 'Footer text', sourceUrl: 'Source code link', email: 'Email server', 'email.host': 'Email server', 'email.port': 'Email port', 'email.security': 'Email security', 'email.username': 'Email username', 'email.from': 'Email sender', signing: 'Signing settings', 'signing.sealName': 'Name on the PDF seal', 'signing.sealLocation': 'Seal location', 'signing.sealContact': 'Seal contact', 'signing.retentionDays': 'Days to keep signed files' };

function describe(event: InstallationAuditEvent): string {
  return event.changes.map((change) => event.type === 'owner.added' ? `Added ${change.after} as an owner`
    : event.type === 'owner.removed' ? `Removed ${change.before} as an owner`
    : event.type === 'setup.completed' ? 'Finished first-run setup'
    : change.field === 'email.password' ? (change.after ? 'Email password changed' : 'Email password removed')
    : `${fieldLabels[change.field] ?? change.field} changed from “${change.before ?? 'empty'}” to “${change.after ?? 'empty'}”`).join('. ');
}

export function InstallationSettings({ currentEmail, onOwnershipLost, onError }: { currentEmail: string; onOwnershipLost: () => void; onError: (message: string | undefined) => void }) {
  const { update } = useInstallation();
  const [installation, setInstallation] = useState<InstallationView>();
  const [draft, setDraft] = useState<Settings>();
  const [mail, setMail] = useState(emptyEmail);
  const [mailNotice, setMailNotice] = useState<string>();
  const [ownerEmail, setOwnerEmail] = useState('');
  const [busy, setBusy] = useState<string>();

  const run = async (key: string, action: () => Promise<InstallationView>, done?: (value: InstallationView) => void) => {
    setBusy(key); onError(undefined);
    try { const value = await action(); setInstallation(value); done?.(value); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not update the installation.'); }
    finally { setBusy(undefined); }
  };
  useEffect(() => { void run('load', api.installation, (value) => { setDraft(value.settings); setMail(emailDraft(value)); }); }, []);

  const change = (values: Partial<Settings>) => setDraft((current) => current && { ...current, ...values });
  const saveSettings = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const settings = { ...draft, supportEmail: draft.supportEmail?.trim() || null, footerText: draft.footerText?.trim() || null };
    void run('settings', () => api.updateInstallationSettings(settings), (value) => { setDraft(value.settings); update(value.settings); });
  };
  const readImage = (file: File | undefined, field: 'logoDataUrl' | 'iconDataUrl') => {
    if (!file) return;
    onError(undefined);
    readBrandImage(file).then((image) => change({ [field]: image }), (cause: unknown) => onError(cause instanceof Error ? cause.message : 'This image could not be read.'));
  };
  const mailChanged = installation && JSON.stringify(mail) !== JSON.stringify(emailDraft(installation));
  const editMail = (value: typeof mail) => { setMail(value); setMailNotice(undefined); };
  const saveMail = (event: FormEvent) => {
    event.preventDefault(); setMailNotice(undefined);
    void run('mail', () => api.updateEmailSettings(emailUpdate(mail)), (value) => { setMail(emailDraft(value)); setMailNotice('Email settings saved.'); });
  };
  const testMail = async () => {
    setBusy('mail-test'); onError(undefined); setMailNotice(undefined);
    try { const { sentTo } = await api.testEmail(); setMailNotice(`Test message sent to ${sentTo}. Check that it arrived.`); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not send a test message.'); }
    finally { setBusy(undefined); }
  };
  const removeMail = () => {
    if (!window.confirm(installation?.serverEmail ? `Remove these settings and send through ${installation.serverEmail.host} again?` : 'Remove these settings? Invitations and sign-in codes cannot be sent until email is set up again.')) return;
    setMailNotice(undefined);
    void run('mail-remove', api.removeEmailSettings, (value) => { setMail(emailDraft(value)); setMailNotice('Email settings removed.'); });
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
            <h2>Product brand</h2>
            {draft && <>
              <label>Name<input required maxLength={60} value={draft.productName} onChange={(event) => change({ productName: event.target.value })} /><small>Shown on the sign-in page, in the browser tab, and wherever a company has not set its own name.</small></label>
              {([['logoDataUrl', 'Horizontal logo', 'The full logo with the name. Shown on the sign-in page, in emails and on signed PDFs.'], ['iconDataUrl', 'Square symbol', 'The symbol alone. Used as the browser tab icon and in small spaces.']] as const).map(([field, label, hint]) => <div className="installation-image" key={field}>
                <label>{label}<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => { readImage(event.target.files?.[0], field); event.target.value = ''; }} /><small>{hint} PNG, JPEG, WebP or SVG, up to 300 KB.</small></label>
                {draft[field] && <div><img src={draft[field]} alt={`${label} preview`} /><button type="button" className="button button-secondary button-small" onClick={() => change({ [field]: null })}>Remove {label.toLowerCase()}</button></div>}
              </div>)}
              <div className="form-split">
                <label>Primary colour<input type="color" value={draft.accentColor} onChange={(event) => change({ accentColor: event.target.value })} /></label>
                <label>Secondary colour<input type="color" value={draft.secondaryColor} onChange={(event) => change({ secondaryColor: event.target.value })} /></label>
              </div>
              <label>Support email<input type="email" maxLength={320} value={draft.supportEmail ?? ''} onChange={(event) => change({ supportEmail: event.target.value })} placeholder="help@example.com" /><small>Optional. Shown in the footer and at the end of every email.</small></label>
              <label>Footer text<input maxLength={160} value={draft.footerText ?? ''} onChange={(event) => change({ footerText: event.target.value })} placeholder={`© ${new Date().getFullYear()} ${draft.productName}`} /><small>Optional. Replaces the copyright line.</small></label>
              <label>Source code link<input required type="url" maxLength={500} value={draft.sourceUrl} onChange={(event) => change({ sourceUrl: event.target.value })} /><small>The licence requires offering users the source code of the version you run. Change this if you run your own modified copy.</small></label>
              <button className="button button-accent" disabled={Boolean(busy) || !draft.productName.trim() || JSON.stringify(draft) === JSON.stringify(installation.settings)}>{busy === 'settings' ? <><BusyMark /> Saving…</> : <><Save /> Save brand</>}</button>
            </>}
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
        <section className="installation-email">
          <div className="section-title"><div><span className="bc-eyebrow">// EMAIL</span><h2>Email sending</h2></div></div>
          <form onSubmit={saveMail}>
            <p>{installation.email ? 'Invitations, notifications and sign-in codes go out through this server, and so do password resets from the bundled sign-in server, which keeps its own copy of these settings.'
              : installation.serverEmail ? 'Email uses the settings from the server. Save here to replace them.'
              : 'Email is not set up. Invitations and sign-in codes cannot be sent until you add a server.'}</p>
            <EmailFields value={mail} onChange={editMail} passwordSet={Boolean(installation.email?.passwordSet)} />
            {mailNotice && <p role="status">{mailNotice}</p>}
            <footer>
              <button className="button button-accent" disabled={Boolean(busy) || !mailChanged}>{busy === 'mail' ? <><BusyMark /> Saving…</> : <><Save /> Save email settings</>}</button>
              <button type="button" className="button button-secondary" disabled={Boolean(busy) || mailChanged || !(installation.email || installation.serverEmail)} onClick={() => void testMail()}>{busy === 'mail-test' ? <><BusyMark /> Sending…</> : <><Send /> Send me a test</>}</button>
              {installation.email && <button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={removeMail}><Trash2 /> {installation.serverEmail ? 'Use server settings' : 'Remove'}</button>}
            </footer>
            <small>{mailChanged ? 'Save your changes before sending a test.' : `The test goes to ${currentEmail}.`}</small>
          </form>
        </section>
        <InstallationSigning installation={installation} busy={busy} run={run} />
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
