import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Send, UserPlus } from 'lucide-react';
import { DEFAULT_PRIMARY_COLOR, DEFAULT_PRODUCT_NAME, DEFAULT_SECONDARY_COLOR, effectiveBrand, type EntityRole, type InstallationView } from '@bytecrunch/contracts-domain';
import { api, type User } from './api';
import { BusyMark } from './components';
import { useInstallation } from './installation';

const steps = ['Company', 'Brand', 'Email', 'People'] as const;
const PLACEHOLDER_COMPANY = 'ByteCrunch ApS';
const roles: Array<[EntityRole, string]> = [['administrator', 'Administrator'], ['contract_manager', 'Contract manager'], ['signatory', 'Signatory'], ['template_manager', 'Template manager'], ['viewer', 'Viewer']];
const slugOf = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : 'Something went wrong.');

export function SetupWizard({ user, onDone, onSkip }: { user: User; onDone: (entityId: string) => void; onSkip: () => void }) {
  const { update } = useInstallation();
  // Setup changes the company the owner already administers, or creates their first one.
  const membership = user.entities.find((item) => item.entityId === user.activeEntityId && item.roles.includes('administrator'))
    ?? user.entities.find((item) => item.roles.includes('administrator'));
  const current = membership?.entity;
  const named = current && current.legalName !== PLACEHOLDER_COMPANY;

  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [entityId, setEntityId] = useState(current?.id);
  const [installation, setInstallation] = useState<InstallationView>();

  const [company, setCompany] = useState({
    legalName: named ? current.legalName : '', businessAddress: current?.businessAddress ?? '',
    registrationNumber: current?.registrationNumber ?? '', jurisdiction: current?.jurisdiction ?? '',
  });
  const [brand, setBrand] = useState({
    productName: '', primaryColor: current?.branding?.primaryColor ?? DEFAULT_PRIMARY_COLOR, secondaryColor: current?.branding?.secondaryColor ?? DEFAULT_SECONDARY_COLOR,
    logoDataUrl: current?.branding?.logoDataUrl ?? null, markDataUrl: current?.branding?.markDataUrl ?? null,
  });
  const [mail, setMail] = useState({ host: '', port: 587, security: 'starttls' as 'starttls' | 'tls' | 'none', username: '', password: '', from: '' });
  const [invite, setInvite] = useState<{ email: string; role: EntityRole }>({ email: '', role: 'administrator' });
  const [invited, setInvited] = useState<string[]>([]);

  useEffect(() => {
    if (entityId) api.selectEntity(entityId);
    void api.installation().then((value) => {
      setInstallation(value);
      if (value.settings.productName !== DEFAULT_PRODUCT_NAME) setBrand((form) => ({ ...form, productName: value.settings.productName }));
      // Start from the product's saved colours, so running setup again cannot reset them.
      const { accentColor, secondaryColor } = effectiveBrand(value.settings, current?.branding);
      setBrand((form) => ({ ...form, primaryColor: accentColor, secondaryColor }));
      if (value.email) setMail({ ...value.email, password: '' });
    }).catch((cause) => setError(messageOf(cause)));
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(undefined); setNotice(undefined);
    try { await action(); } catch (cause) { setError(messageOf(cause)); } finally { setBusy(false); }
  };
  const next = () => { setError(undefined); setNotice(undefined); setStep((value) => value + 1); };

  const saveCompany = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const details = {
        legalName: company.legalName.trim(), businessAddress: company.businessAddress.trim() || null,
        registrationNumber: company.registrationNumber.trim() || null, jurisdiction: company.jurisdiction.trim() || null,
      };
      if (entityId) {
        await api.updateEntityProfile(details);
      } else {
        const created = await api.createEntity({
          legalName: details.legalName, slug: slugOf(details.legalName),
          ...(details.businessAddress ? { businessAddress: details.businessAddress } : {}),
          ...(details.registrationNumber ? { registrationNumber: details.registrationNumber } : {}),
          ...(details.jurisdiction ? { jurisdiction: details.jurisdiction } : {}),
        });
        api.selectEntity(created.id); setEntityId(created.id);
      }
      if (!brand.productName) setBrand((value) => ({ ...value, productName: `${details.legalName} Contracts`.slice(0, 60) }));
      next();
    });
  };

  const readImage = (file: File | undefined, field: 'logoDataUrl' | 'markDataUrl') => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type) || file.size > 300_000) { setError('Use a PNG, JPEG, WebP, or SVG image smaller than 300 KB.'); return; }
    const reader = new FileReader(); reader.onload = () => setBrand((value) => ({ ...value, [field]: String(reader.result) })); reader.readAsDataURL(file);
  };
  const saveBrand = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { productName, ...colours } = brand;
      await api.updateEntityBranding({ displayName: company.legalName.trim(), ...colours });
      const saved = await api.updateInstallationSettings({ productName: productName.trim(), accentColor: brand.primaryColor, secondaryColor: brand.secondaryColor,
        // Leaves images set on the Installation page alone when none are chosen here.
        ...(brand.markDataUrl ?? brand.logoDataUrl ? { logoDataUrl: brand.markDataUrl ?? brand.logoDataUrl } : {}), ...(brand.logoDataUrl ? { iconDataUrl: brand.logoDataUrl } : {}) });
      setInstallation(saved); update(saved.settings);
      next();
    });
  };

  const saveMail = () => api.updateEmailSettings({ host: mail.host.trim(), port: mail.port, security: mail.security, username: mail.username.trim(), from: mail.from.trim(), ...(mail.password ? { password: mail.password } : {}) });
  const testMail = () => void run(async () => {
    setInstallation(await saveMail());
    const { sentTo } = await api.testEmail();
    setNotice(`Test message sent to ${sentTo}. Check that it arrived.`);
  });
  const submitMail = (event: FormEvent) => { event.preventDefault(); void run(async () => { setInstallation(await saveMail()); next(); }); };

  const sendInvite = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api.inviteEntityMember({ email: invite.email.trim(), roles: [invite.role] });
      setInvited((list) => [...list, `${invite.email.trim()} (${roles.find(([key]) => key === invite.role)![1]})`]);
      setInvite({ ...invite, email: '' });
    });
  };
  const finish = () => void run(async () => { await api.completeSetup(); onDone(entityId!); });

  const field = (text: string, value: string, set: (value: string) => void, extra: { required?: boolean; type?: string; placeholder?: string; autoComplete?: string } = {}) =>
    <label>{text}<input value={value} onChange={(event) => set(event.target.value)} {...extra} /></label>;
  const problem = <>{error && <div className="inline-error" role="alert">{error}</div>}{notice && <p role="status">{notice}</p>}</>;

  return (
    <main className="entity-onboarding">
      <section className="entity-onboarding-intro">
        <span className="bc-eyebrow bc-text-orange">// FIRST-RUN SETUP</span>
        <h1>Set this up for your company.</h1>
        <p>You can change all of this later under Settings and Installation.</p>
        <ol className="onboarding-steps">{steps.map((name, index) => <li key={name} className={step >= index ? 'active' : ''}>{name}</li>)}</ol>
        <button type="button" className="button button-secondary" onClick={onSkip}>Finish later</button>
      </section>

      {step === 0 && <form className="entity-onboarding-form" onSubmit={saveCompany}>
        <h2>Your company</h2>
        {field('Legal name', company.legalName, (legalName) => setCompany({ ...company, legalName }), { required: true })}
        <label>Business address<textarea rows={3} value={company.businessAddress} onChange={(event) => setCompany({ ...company, businessAddress: event.target.value })} /></label>
        <div className="form-split">
          {field('Registration number', company.registrationNumber, (registrationNumber) => setCompany({ ...company, registrationNumber }))}
          {field('Jurisdiction', company.jurisdiction, (jurisdiction) => setCompany({ ...company, jurisdiction }))}
        </div>
        <small>These appear on agreements you create from now on.</small>
        {problem}
        <button className="button button-accent" disabled={busy}>{busy ? <><BusyMark /> Saving…</> : <>Save and continue <ArrowRight /></>}</button>
      </form>}

      {step === 1 && <form className="entity-onboarding-form" onSubmit={saveBrand}>
        <h2>Your brand</h2>
        {field('Product name', brand.productName, (productName) => setBrand({ ...brand, productName }), { required: true })}
        <small>Used on the sign-in page, in emails and on signed PDFs.</small>
        <div className="form-split">
          <label>Primary colour<input type="color" value={brand.primaryColor} onChange={(event) => setBrand({ ...brand, primaryColor: event.target.value })} /></label>
          <label>Secondary colour<input type="color" value={brand.secondaryColor} onChange={(event) => setBrand({ ...brand, secondaryColor: event.target.value })} /></label>
        </div>
        <div className="form-split">
          <label>Square symbol<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => readImage(event.target.files?.[0], 'logoDataUrl')} /></label>
          <label>Horizontal logo<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(event) => readImage(event.target.files?.[0], 'markDataUrl')} /></label>
        </div>
        {problem}
        <footer><button type="button" className="button button-secondary" onClick={next}>Skip</button><button className="button button-accent" disabled={busy || !brand.productName.trim()}>{busy ? <><BusyMark /> Saving…</> : <>Save and continue <ArrowRight /></>}</button></footer>
      </form>}

      {step === 2 && <form className="entity-onboarding-form" onSubmit={submitMail}>
        <h2>Email sending</h2>
        <p>Invitations and sign-in codes go out through this server.{installation?.emailFromServer ? ' The server already has email settings; fill this in only to replace them.' : ''}</p>
        <div className="form-split">
          {field('SMTP host', mail.host, (host) => setMail({ ...mail, host }), { required: true, placeholder: 'smtp.example.com' })}
          <label>Port<input required type="number" min={1} max={65535} value={mail.port} onChange={(event) => setMail({ ...mail, port: Number(event.target.value) })} /></label>
        </div>
        <label>Security<select value={mail.security} onChange={(event) => setMail({ ...mail, security: event.target.value as typeof mail.security })}><option value="starttls">STARTTLS (usually port 587)</option><option value="tls">TLS (usually port 465)</option><option value="none">None</option></select></label>
        <div className="form-split">
          {field('Username', mail.username, (username) => setMail({ ...mail, username }), { autoComplete: 'off' })}
          {field(installation?.email?.passwordSet ? 'Password (saved; leave blank to keep)' : 'Password', mail.password, (password) => setMail({ ...mail, password }), { type: 'password', autoComplete: 'new-password' })}
        </div>
        {field('From', mail.from, (from) => setMail({ ...mail, from }), { required: true, placeholder: 'Contracts <contracts@example.com>' })}
        {problem}
        <footer>
          <button type="button" className="button button-secondary" onClick={next}>Skip</button>
          <button type="button" className="button button-secondary" disabled={busy || !mail.host || !mail.from} onClick={testMail}><Send /> Save and send a test</button>
          <button className="button button-accent" disabled={busy}>Save and continue <ArrowRight /></button>
        </footer>
      </form>}

      {step === 3 && <form className="entity-onboarding-form" onSubmit={sendInvite}>
        <h2>Your people</h2>
        <p>Each person gets an emailed invitation to join {company.legalName}. They also need a sign-in at your identity provider with the same email address.</p>
        <div className="form-split">
          {field('Email', invite.email, (email) => setInvite({ ...invite, email }), { required: true, type: 'email' })}
          <label>Role<select value={invite.role} onChange={(event) => setInvite({ ...invite, role: event.target.value as EntityRole })}>{roles.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        </div>
        <button className="button button-secondary" disabled={busy || !invite.email}><UserPlus /> Send invitation</button>
        {invited.length > 0 && <ul>{invited.map((item) => <li key={item}>Invited {item}</li>)}</ul>}
        {problem}
        <footer><button type="button" className="button button-accent" disabled={busy || !entityId} onClick={finish}>Finish setup <ArrowRight /></button></footer>
      </form>}
    </main>
  );
}
