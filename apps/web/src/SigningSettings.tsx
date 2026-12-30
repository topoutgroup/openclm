import { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import type { CustomerEntity } from '@bytecrunch/contracts-domain';
import { api, type PasskeyOverview } from './api';
import { BusyMark, IconButton } from './components';
import { addPasskey, confirmItsMe } from './passkeys';

const RETURN_TO = '/?settings=signing';

export function SigningSettings({ entity, canManage, onSaved, onError }: { entity: CustomerEntity; canManage: boolean; onSaved: (entity: CustomerEntity) => void; onError: (message: string | undefined) => void }) {
  const [overview, setOverview] = useState<PasskeyOverview>();
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<{ key: string; text: string }>();
  const run = async (key: string, action: () => Promise<string | undefined>) => {
    setBusy(key); setNotice(undefined); onError(undefined);
    try { const text = await action(); if (text) setNotice({ key, text }); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not update the signing settings.'); }
    finally { setBusy(undefined); }
  };
  useEffect(() => { void run('load', async () => { setOverview(await api.passkeys()); return undefined; }); }, []);

  const required = entity.requireStrongSigning;
  const change = () => {
    if (required && !window.confirm('Let members sign without a passkey or two-factor sign-in?')) return;
    void run('rule', async () => { onSaved(await api.updateSigningRule(!required, await confirmItsMe())); setOverview(await api.passkeys()); return required ? 'Members can sign with an ordinary sign-in.' : 'Members now need a passkey or two-factor sign-in to sign.'; });
  };
  const add = () => void run('add', async () => { setOverview(await addPasskey()); return 'Passkey added.'; });
  const remove = (id: string, name: string) => {
    if (window.confirm(`Remove “${name}”?`)) void run(id, async () => { setOverview(await api.removePasskey(id, await confirmItsMe())); return 'Passkey removed.'; });
  };

  return <>
    <section className="settings-form">
      <span className="bc-eyebrow bc-text-orange">// COMPANY RULE</span>
      <h2>Require 2FA or a passkey to sign</h2>
      <p>When this is on, members of {entity.legalName} must confirm with a passkey, or be signed in with two factors, to sign one of its agreements. The other party is not affected.</p>
      <p className="signing-rule"><ShieldCheck /> <strong>{required ? 'On' : 'Off'}</strong></p>
      {canManage ? <footer>
        <button type="button" className={`button ${required ? 'button-secondary' : 'button-accent'}`} disabled={Boolean(busy) || !overview?.canConfirm} onClick={change}>{busy === 'rule' ? <><BusyMark /> Saving…</> : required ? 'Turn off' : 'Turn on'}</button>
        {overview && !overview.canConfirm && <small>Add your own passkey below first. That shows it works here before your colleagues need it.</small>}
      </footer> : <p>Only a company administrator can change this.</p>}
      {notice?.key === 'rule' && <p role="status" className="settings-notice">{notice.text}</p>}
    </section>
    <section className="settings-form">
      <span className="bc-eyebrow">// YOUR ACCOUNT</span>
      <h2>Your passkeys</h2>
      <p>A passkey confirms it is you with your fingerprint, face, device PIN or security key.</p>
      {!overview ? busy && <div className="member-loading"><BusyMark /> Loading passkeys…</div> : <>
        {overview.passkeys.map((item) => <div className="installation-row" key={item.id}>
          <span><strong>{item.name}</strong><small>{item.lastUsedAt ? `Last used ${new Date(item.lastUsedAt).toLocaleString()}` : 'Not used yet'}</small></span>
          <IconButton label={`Remove ${item.name}`} disabled={Boolean(busy)} onClick={() => remove(item.id, item.name)}><Trash2 /></IconButton>
        </div>)}
        <footer><button type="button" className="button button-secondary" disabled={Boolean(busy)} onClick={add}>{busy === 'add' ? <><BusyMark /> Adding…</> : <><KeyRound /> {overview.passkeys.length ? 'Add another passkey' : 'Add a passkey'}</>}</button></footer>
        {overview.strongSignIn ? <p>You are signed in with two factors, so you can sign without a passkey.</p>
          : overview.signInAgainPath && <p>{overview.canSetUpAuthenticator && <>Prefer an authenticator app? <a href={api.signInAgainUrl(overview.signInAgainPath, RETURN_TO, true)}>Set it up</a>. </>}Already use one? <a href={api.signInAgainUrl(overview.signInAgainPath, RETURN_TO)}>Sign in again with your code</a>.</p>}
      </>}
      {notice && notice.key !== 'rule' && <p role="status" className="settings-notice">{notice.text}</p>}
    </section>
  </>;
}
