import type { InstallationView, UpdateEmailSettings } from '@bytecrunch/contracts-domain';

export type EmailDraft = Required<UpdateEmailSettings>;
export const emptyEmail: EmailDraft = { host: '', port: 587, security: 'starttls', username: '', password: '', from: '' };

/** What is saved in the app, otherwise the server's own settings as a starting point. */
export function emailDraft(installation: InstallationView): EmailDraft {
  if (installation.email) { const { passwordSet: _, ...saved } = installation.email; return { ...saved, password: '' }; }
  return { ...emptyEmail, ...installation.serverEmail };
}

export const emailUpdate = ({ password, ...draft }: EmailDraft): UpdateEmailSettings => ({
  ...draft, host: draft.host.trim(), username: draft.username.trim(), from: draft.from.trim(), ...(password ? { password } : {}),
});

const usualPort = { starttls: 587, tls: 465, none: 25 } as const;

export function EmailFields({ value, onChange, passwordSet }: { value: EmailDraft; onChange: (value: EmailDraft) => void; passwordSet: boolean }) {
  const set = (changes: Partial<EmailDraft>) => onChange({ ...value, ...changes });
  // Follows the usual port for each kind of security, unless a different port was typed.
  const setSecurity = (security: EmailDraft['security']) => set({ security, ...(value.port === usualPort[value.security] ? { port: usualPort[security] } : {}) });
  return <>
    <div className="form-split">
      <label>SMTP host<input required maxLength={255} value={value.host} onChange={(event) => set({ host: event.target.value })} placeholder="smtp.example.com" /></label>
      <label>Port<input required type="number" min={1} max={65535} value={value.port || ''} onChange={(event) => set({ port: Number(event.target.value) })} /></label>
    </div>
    <label>Security<select value={value.security} onChange={(event) => setSecurity(event.target.value as EmailDraft['security'])}><option value="starttls">STARTTLS (usually port 587)</option><option value="tls">TLS (usually port 465)</option><option value="none">None</option></select></label>
    {value.security === 'none' && value.username && <small role="alert">Without security, this username and password cross the network unprotected.</small>}
    <div className="form-split">
      <label>Username<input value={value.username} onChange={(event) => set({ username: event.target.value })} autoComplete="off" /></label>
      <label>Password<input type="password" value={value.password} onChange={(event) => set({ password: event.target.value })} autoComplete="new-password" placeholder={passwordSet ? 'Saved. Leave blank to keep it' : ''} /></label>
    </div>
    <label>From<input required value={value.from} onChange={(event) => set({ from: event.target.value })} placeholder="Contracts <contracts@example.com>" /></label>
  </>;
}
