import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { api } from './api';
import { ProductLogo, usePageBrand } from './installation';
import { BusyMark } from './components';

const TOKEN_KEY = 'bc-contracts-membership-invitation';
const messageOf = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export function MembershipInvitationPage() {
  usePageBrand();
  // Keycloak sends people back here without the token, once they have chosen a password.
  const [token] = useState(() => {
    const given = new URLSearchParams(window.location.search).get('token');
    if (given) localStorage.setItem(TOKEN_KEY, given);
    return given ?? localStorage.getItem(TOKEN_KEY);
  });
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.previewEntityMemberInvitation>>>();
  const [signedInAs, setSignedInAs] = useState<string | null>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<'accept' | 'account'>();
  useEffect(() => {
    if (!token) { setError('Open the link in your invitation email again to continue.'); return; }
    void api.previewEntityMemberInvitation(token).then(setPreview).catch((cause) => {
      localStorage.removeItem(TOKEN_KEY); setError(messageOf(cause, 'The invitation could not be opened.'));
    });
    void api.me().then((user) => setSignedInAs(user.email)).catch(() => setSignedInAs(null));
  }, [token]);
  const request = preview?.accountRequest;
  useEffect(() => {
    if (!token || request !== 'working') return;
    const timer = setInterval(() => void api.previewEntityMemberInvitation(token).then(setPreview).catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [token, request]);

  async function accept() {
    if (!token) return;
    try {
      setBusy('accept'); setError(undefined);
      const result = await api.acceptEntityMemberInvitation(token);
      localStorage.removeItem(TOKEN_KEY);
      api.selectEntity(result.entity.id);
      window.location.assign('/');
    } catch (cause) { setError(messageOf(cause, 'The invitation could not be accepted.')); }
    finally { setBusy(undefined); }
  }
  async function createAccount() {
    if (!token) return;
    try {
      setBusy('account'); setError(undefined);
      const { accountRequest } = await api.requestMemberAccount(token);
      setPreview((current) => current && { ...current, accountRequest });
    } catch (cause) { setError(messageOf(cause, 'Your account could not be requested.')); }
    finally { setBusy(undefined); }
  }

  const signIn = api.loginUrlFor(`/membership?token=${encodeURIComponent(token ?? '')}`);
  const ready = preview && signedInAs !== undefined;
  return <main className="membership-invitation"><section>
    <ProductLogo compact />
    <span className="bc-eyebrow bc-text-orange">// INVITATION</span>
    {ready ? <>
      <h1>Join {preview.entityName}</h1>
      <p>You are invited to work in this company as <strong>{preview.roles.map((role) => role.replace('_', ' ')).join(', ')}</strong>.</p>
      {signedInAs ? <>
        <p>You are signed in as <strong>{signedInAs}</strong>. The invitation is for <strong>{preview.emailHint}</strong>.</p>
        <div className="membership-invite-actions">
          <button disabled={Boolean(busy)} className="button button-accent" onClick={() => void accept()}>{busy === 'accept' ? <><BusyMark /> Accepting…</> : <>Accept invitation <ArrowRight /></>}</button>
          <a className="button button-secondary" href={signIn}>Sign in again</a>
        </div>
      </> : <>
        <p>{preview.canCreateAccount ? 'Sign in' : 'Sign in with the account'} for <strong>{preview.emailHint}</strong> to accept{preview.canCreateAccount ? ', or create your account first if you do not have one' : ''}.</p>
        <div className="membership-invite-actions">
          <a className="button button-accent" href={signIn}>Sign in <ArrowRight /></a>
          {preview.canCreateAccount && request !== 'working' && <button className="button button-secondary" disabled={Boolean(busy)} onClick={() => void createAccount()}>{busy === 'account' ? <><BusyMark /> One moment…</> : request === 'none' ? 'Create your account' : 'Send the link again'}</button>}
        </div>
        <div role="status">
          {request === 'working' && <p><BusyMark /> Setting up your account…</p>}
          {request === 'done' && <p>If you are new here, an email is on its way to <strong>{preview.emailHint}</strong> with a link to choose your password. If you already have an account, sign in with it. “Forgot password” on the sign-in page sets a new password.</p>}
          {request === 'failed' && <p>Your account could not be set up. Try again, or tell the person who invited you.</p>}
        </div>
      </>}
      <small>Expires {new Date(preview.expiresAt).toLocaleString()}</small>
    </> : !error && <div className="portal-loading"><BusyMark /></div>}
    {error && <div className="inline-error" role="alert">{error}</div>}
  </section></main>;
}
